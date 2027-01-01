import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { Vec3 } from "./filter";
import { L } from "./landmarks";
import type { JointName, Joints } from "./pose";

/**
 * 2D-first 3D pose fitting, in the spirit of sequence mocap fitting:
 *
 *   1. a 2D detector gives reliable joint positions in the picture;
 *   2. the body has fixed bone lengths, taken from MediaPipe's metric body
 *      model (shared across frames, like a fitted body shape);
 *   3. every joint is placed on the camera ray through its 2D point, at the
 *      distance that keeps its bone length right. The 2D picture is matched
 *      exactly; the unknown depth is chosen by continuity with the previous
 *      frame (starting from the metric body model's depth hint).
 *
 * That way depth never comes from one noisy frame. A turned body gets a
 * truthful 3D rotation, because a fixed shoulder or hip width that looks
 * narrow in the picture can only come from depth.
 *
 * Coordinates while solving: X right, Y up, Z away from the camera.
 */

/** Focal length in units of image height (about a 45° vertical view). */
const FOCAL = 1.2;

/** Exponential smoothing of a joint's depth along its own camera ray. */
const DEPTH_SMOOTH = 0.35;

/** Authropometric fallback lengths in metres, used before the first world frame. */
const FALLBACK_LENGTHS: Partial<Record<JointName, number>> = {
  chest: 0.5,
  head: 0.3,
  shoulderLeft: 0.18,
  shoulderRight: 0.18,
  elbowLeft: 0.29,
  elbowRight: 0.29,
  wristLeft: 0.25,
  wristRight: 0.25,
  handLeft: 0.1,
  handRight: 0.1,
  hipLeft: 0.09,
  hipRight: 0.09,
  kneeLeft: 0.42,
  kneeRight: 0.42,
  ankleLeft: 0.42,
  ankleRight: 0.42,
  footLeft: 0.15,
  footRight: 0.15,
};

const TREE: Array<{ name: JointName; parent: JointName | null; landmarks: number[] }> = [
  { name: "hips", parent: null, landmarks: [L.LEFT_HIP, L.RIGHT_HIP] },
  { name: "chest", parent: "hips", landmarks: [L.LEFT_SHOULDER, L.RIGHT_SHOULDER] },
  { name: "head", parent: "chest", landmarks: [L.LEFT_EAR, L.RIGHT_EAR] },
  { name: "shoulderLeft", parent: "chest", landmarks: [L.LEFT_SHOULDER] },
  { name: "elbowLeft", parent: "shoulderLeft", landmarks: [L.LEFT_ELBOW] },
  { name: "wristLeft", parent: "elbowLeft", landmarks: [L.LEFT_WRIST] },
  { name: "handLeft", parent: "wristLeft", landmarks: [L.LEFT_INDEX, L.LEFT_PINKY] },
  { name: "shoulderRight", parent: "chest", landmarks: [L.RIGHT_SHOULDER] },
  { name: "elbowRight", parent: "shoulderRight", landmarks: [L.RIGHT_ELBOW] },
  { name: "wristRight", parent: "elbowRight", landmarks: [L.RIGHT_WRIST] },
  { name: "handRight", parent: "wristRight", landmarks: [L.RIGHT_INDEX, L.RIGHT_PINKY] },
  { name: "hipLeft", parent: "hips", landmarks: [L.LEFT_HIP] },
  { name: "kneeLeft", parent: "hipLeft", landmarks: [L.LEFT_KNEE] },
  { name: "ankleLeft", parent: "kneeLeft", landmarks: [L.LEFT_ANKLE] },
  { name: "footLeft", parent: "ankleLeft", landmarks: [L.LEFT_FOOT_INDEX] },
  { name: "hipRight", parent: "hips", landmarks: [L.RIGHT_HIP] },
  { name: "kneeRight", parent: "hipRight", landmarks: [L.RIGHT_KNEE] },
  { name: "ankleRight", parent: "kneeRight", landmarks: [L.RIGHT_ANKLE] },
  { name: "footRight", parent: "ankleRight", landmarks: [L.RIGHT_FOOT_INDEX] },
];

type P3 = { x: number; y: number; z: number };

const ZERO: P3 = { x: 0, y: 0, z: 0 };

export class PoseFitter {
  /** Shared metric bone lengths, smoothed over frames. */
  private lengths: Partial<Record<JointName, number>> = {};
  /** Last solved camera-depth of each joint (distance along its ray). */
  private lastDepth: Partial<Record<JointName, number>> = {};

  reset(): void {
    this.lastDepth = {};
  }

  /**
   * Solve one frame.
   * @param lm     filtered 2D landmarks (normalized)
   * @param world  MediaPipe metric world landmarks (optional depth hint only)
   * @param aspect videoWidth / videoHeight
   */
  fit(lm: NormalizedLandmark[], world: NormalizedLandmark[] | undefined, aspect: number): Joints {
    const ray = (indices: number[]): { u: number; v: number } => {
      let x = 0;
      let y = 0;
      for (const i of indices) {
        x += lm[i].x;
        y += lm[i].y;
      }
      x /= indices.length;
      y /= indices.length;
      return { u: (x - 0.5) * aspect, v: 0.5 - y };
    };

    // World helper: metric positions in camera-depth coordinates (Y up, Z away).
    const measure = (indices: number[]): P3 | null => {
      if (!world) return null;
      let x = 0;
      let y = 0;
      let z = 0;
      for (const i of indices) {
        const w = world[i];
        if (!w || (w.visibility ?? 1) < 0.2) return null;
        x += w.x;
        y += -w.y;
        z += w.z;
      }
      return { x: x / indices.length, y: y / indices.length, z: z / indices.length };
    };

    // 1. Update the shared bone lengths from the metric body model.
    const worldMid: Partial<Record<JointName, P3>> = {};
    for (const node of TREE) {
      const w = measure(node.landmarks);
      if (!w) continue;
      worldMid[node.name] = w;
      if (!node.parent || !worldMid[node.parent]) continue;
      const p = worldMid[node.parent]!;
      const len = Math.hypot(w.x - p.x, w.y - p.y, w.z - p.z);
      const prev = this.lengths[node.name];
      if (len > 0.02 && len < 0.8) {
        this.lengths[node.name] = prev ? prev + (len - prev) * 0.05 : len;
      }
    }
    const boneLength = (name: JointName): number =>
      this.lengths[name] ?? FALLBACK_LENGTHS[name] ?? 0.2;

    // 2. Root depth: match the apparent size of the metric body to the picture.
    const hipRay = ray(TREE[0].landmarks);
    let rootDepth = this.lastDepth.hips ?? 2.6;
    if (world) {
      // Find the camera distance where the metric body, put in front of the
      // camera, projects onto the 2D joints best (golden-section on log depth).
      const samples: Array<{ u: number; v: number; w: P3 }> = [];
      for (const node of TREE) {
        if (node.parent === null) continue;
        const w = worldMid[node.name];
        if (!w) continue;
        const r = ray(node.landmarks);
        samples.push({ u: r.u, v: r.v, w });
      }
      if (samples.length >= 4) {
        const errAt = (z0: number): number => {
          const hx = (hipRay.u / FOCAL) * z0;
          const hy = (hipRay.v / FOCAL) * z0;
          let e = 0;
          for (const s of samples) {
            const depth = z0 + s.w.z;
            if (depth < 0.2) return Number.POSITIVE_INFINITY;
            const du = (FOCAL * (hx + s.w.x)) / depth - s.u;
            const dv = (FOCAL * (hy + s.w.y)) / depth - s.v;
            e += du * du + dv * dv;
          }
          return e;
        };
        const ratio = (Math.sqrt(5) - 1) / 2;
        let a = Math.log(0.7);
        let b = Math.log(12);
        let c = b - ratio * (b - a);
        let d = a + ratio * (b - a);
        let fc = errAt(Math.exp(c));
        let fd = errAt(Math.exp(d));
        for (let i = 0; i < 36; i++) {
          if (fc < fd) {
            b = d;
            d = c;
            fd = fc;
            c = b - ratio * (b - a);
            fc = errAt(Math.exp(c));
          } else {
            a = c;
            c = d;
            fc = fd;
            d = a + ratio * (b - a);
            fd = errAt(Math.exp(d));
          }
        }
        const z0 = Math.exp((a + b) / 2);
        if (Number.isFinite(z0) && z0 > 0.7 && z0 < 12) rootDepth = z0;
      }
    }
    // Smooth the camera distance so the depth scale does not breathe frame to frame.
    if (this.lastDepth.hips !== undefined) {
      rootDepth = this.lastDepth.hips + (rootDepth - this.lastDepth.hips) * 0.25;
    }

    const P: Partial<Record<JointName, P3>> = {};
    const depth: Partial<Record<JointName, number>> = {};
    const hipP: P3 = { x: (hipRay.u / FOCAL) * rootDepth, y: (hipRay.v / FOCAL) * rootDepth, z: rootDepth };
    P.hips = hipP;
    depth.hips = rootDepth;

    // 3. Walk the tree: every joint on its own camera ray at its bone length.
    for (const node of TREE) {
      if (node.parent === null) continue;
      const parent = P[node.parent];
      if (!parent) continue;
      const r = ray(node.landmarks);
      const d: P3 = { x: r.u / FOCAL, y: r.v / FOCAL, z: 1 };
      const len = boneLength(node.name);

      // Expected depth change: previous frame first, body model as the hint.
      let expectedDelta = 0;
      const prevChild = this.lastDepth[node.name];
      const prevParent = this.lastDepth[node.parent];
      // Expected depth change: previous frame, steered by the metric body
      // model (which keeps bent limbs bending the same way, even after a
      // straight pose where both depth branches coincide).
      const wc = worldMid[node.name];
      const wp = worldMid[node.parent];
      const worldDelta = wc && wp ? wc.z - wp.z : undefined;
      if (prevChild !== undefined && prevParent !== undefined) {
        expectedDelta = prevChild - prevParent;
        if (worldDelta !== undefined) expectedDelta = expectedDelta * 0.65 + worldDelta * 0.35;
      } else if (worldDelta !== undefined) {
        expectedDelta = worldDelta;
      }

      const dd = d.x * d.x + d.y * d.y + 1;
      const dp = d.x * parent.x + d.y * parent.y + parent.z;
      const pp = parent.x * parent.x + parent.y * parent.y + parent.z * parent.z;
      const disc = dp * dp - dd * (pp - len * len);
      let t: number;
      if (disc >= 0) {
        const root = Math.sqrt(disc);
        const t1 = (dp + root) / dd;
        const t2 = (dp - root) / dd;
        const want = parent.z + expectedDelta;
        // Pick the branch nearer the expected depth; ignore roots behind the camera.
        const c1 = t1 > 0.2 ? Math.abs(t1 - want) : Infinity;
        const c2 = t2 > 0.2 ? Math.abs(t2 - want) : Infinity;
        t = c1 <= c2 ? t1 : t2;
        if (!Number.isFinite(t)) t = Math.max(0.2, dp / dd);
      } else {
        // The 2D ray passes outside the bone's sphere (noise / occlusion): take
        // the nearest point on the ray, then pull the joint back to bone length.
        t = Math.max(0.2, dp / dd);
        const near: P3 = { x: t * d.x - parent.x, y: t * d.y - parent.y, z: t - parent.z };
        const nl = Math.hypot(near.x, near.y, near.z) || 1;
        t = Math.max(0.2, parent.z + (len * near.z) / nl);
      }

      // Smooth depth along the ray: projection stays exact, only depth steadies.
      const prev = prevChild;
      if (prev !== undefined) t = prev + (t - prev) * (1 - DEPTH_SMOOTH);
      this.lastDepth[node.name] = t;
      depth[node.name] = t;
      P[node.name] = { x: t * d.x, y: t * d.y, z: t };
    }
    this.lastDepth.hips = rootDepth;

    // 4. Convert to the scene convention used by the retargeter:
    //    +X right, +Y up, +Z toward the camera, hips at the origin.
    const out = {} as Joints;
    for (const node of TREE) {
      const p = P[node.name] ?? ZERO;
      const v: Vec3 = { x: p.x - hipP.x, y: p.y - hipP.y, z: -(p.z - hipP.z) };
      out[node.name] = v;
    }
    out.hips = { x: 0, y: 0, z: 0 };
    return out;
  }
}
