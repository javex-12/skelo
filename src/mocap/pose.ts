import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { Vec3 } from "./filter";
import { L, type Side } from "./landmarks";

/**
 * How much of MediaPipe's estimated depth to keep, after aspect correction.
 * MediaPipe's monocular z is badly over-estimated on turned bodies (a squat
 * in 3/4 view came out with knees ~1.4 m in front of the hips). Kept small,
 * z only adds subtle 3D sway; the visible x/y motion carries the pose, which
 * is what the viewer actually sees in the video.
 */
const DEPTH_DAMPING = 0.35;

export type JointName =
  | "hips"
  | "chest"
  | "head"
  | "shoulderLeft"
  | "elbowLeft"
  | "wristLeft"
  | "handLeft"
  | "shoulderRight"
  | "elbowRight"
  | "wristRight"
  | "handRight"
  | "hipLeft"
  | "kneeLeft"
  | "ankleLeft"
  | "footLeft"
  | "hipRight"
  | "kneeRight"
  | "ankleRight"
  | "footRight";

export type Joints = Record<JointName, Vec3>;
export type JointVisibility = Record<JointName, number>;

export interface PoseFrame {
  joints: Joints;
  visibility: JointVisibility;
}

/**
 * Build a person-centric 3D skeleton from one pose.
 *
 * Coordinate model (documented deliberately, because the brief warns that the
 * depth axis is only guessed):
 *   +X = the person's right, +Y = up, +Z = toward the camera.
 * `x` is aspect-corrected, `y` is flipped (image y grows downward), and `z`
 * comes from MediaPipe's hip-relative depth — the weak axis. Only *directions*
 * between joints are used to drive the rig, so the absolute depth scale never
 * needs to be right; it just adds a little 3D sway.
 *
 * @param aspect videoWidth / videoHeight
 * @param scale  normalized units → scene metres
 */
export function buildPose(
  lm: NormalizedLandmark[],
  aspect: number,
  scale: number,
): PoseFrame {
  const hipMid = mid(lm[L.LEFT_HIP], lm[L.RIGHT_HIP]);
  const toScene = (i: number): Vec3 => {
    const p = lm[i];
    return {
      x: (p.x - hipMid.x) * aspect * scale,
      y: (hipMid.y - p.y) * scale,
      // MediaPipe's x/y are normalised by width/height, and its z uses the same
      // width-relative scale as x — so it needs the same aspect factor, or a
      // portrait clip stretches every depth value by 1/aspect. It stays a
      // monocular guess, so it is also damped (see DEPTH_DAMPING).
      z: -p.z * aspect * scale * DEPTH_DAMPING,
    };
  };

  const joints: Joints = {
    hips: toScene(L.LEFT_HIP),
    chest: mid3(toScene(L.LEFT_SHOULDER), toScene(L.RIGHT_SHOULDER)),
    // Head centre (ear midpoint), not the nose: the nose sits well in front of
    // the neck, which would always tip the character's head forward.
    head: mid3(toScene(L.LEFT_EAR), toScene(L.RIGHT_EAR)),
    shoulderLeft: toScene(L.LEFT_SHOULDER),
    elbowLeft: toScene(L.LEFT_ELBOW),
    wristLeft: toScene(L.LEFT_WRIST),
    handLeft: mid3(toScene(L.LEFT_INDEX), toScene(L.LEFT_PINKY)),
    shoulderRight: toScene(L.RIGHT_SHOULDER),
    elbowRight: toScene(L.RIGHT_ELBOW),
    wristRight: toScene(L.RIGHT_WRIST),
    handRight: mid3(toScene(L.RIGHT_INDEX), toScene(L.RIGHT_PINKY)),
    hipLeft: toScene(L.LEFT_HIP),
    kneeLeft: toScene(L.LEFT_KNEE),
    ankleLeft: toScene(L.LEFT_ANKLE),
    footLeft: toScene(L.LEFT_FOOT_INDEX),
    hipRight: toScene(L.RIGHT_HIP),
    kneeRight: toScene(L.RIGHT_KNEE),
    ankleRight: toScene(L.RIGHT_ANKLE),
    footRight: toScene(L.RIGHT_FOOT_INDEX),
  };
  // The root sits at the hip midpoint, not on one hip.
  joints.hips = { x: 0, y: 0, z: 0 };

  // A collapsed toe (or one flipped behind the ankle by depth noise) spins the
  // foot bone into the shin. A real foot angle, including one that points
  // sideways, is left exactly as tracked.
  stabilizeFoot(joints.ankleLeft, joints.footLeft);
  stabilizeFoot(joints.ankleRight, joints.footRight);

  return { joints, visibility: visibilities(lm) };
}

/**
 * A relaxed standing pose, arms down at the sides. Used for the idle
 * animation so every character waits in a natural pose instead of its bind
 * pose (which for many rigs is a T-pose).
 */
export function standingPose(): Joints {
  return {
    hips: { x: 0, y: 0, z: 0 },
    chest: { x: 0, y: 0.5, z: 0 },
    head: { x: 0, y: 0.8, z: 0.02 },
    shoulderLeft: { x: 0.18, y: 0.48, z: 0 },
    elbowLeft: { x: 0.21, y: 0.2, z: 0 },
    wristLeft: { x: 0.22, y: -0.04, z: 0.03 },
    handLeft: { x: 0.22, y: -0.15, z: 0.04 },
    shoulderRight: { x: -0.18, y: 0.48, z: 0 },
    elbowRight: { x: -0.21, y: 0.2, z: 0 },
    wristRight: { x: -0.22, y: -0.04, z: 0.03 },
    handRight: { x: -0.22, y: -0.15, z: 0.04 },
    hipLeft: { x: 0.09, y: 0, z: 0 },
    kneeLeft: { x: 0.09, y: -0.42, z: 0 },
    ankleLeft: { x: 0.09, y: -0.82, z: 0 },
    footLeft: { x: 0.09, y: -0.86, z: 0.12 },
    hipRight: { x: -0.09, y: 0, z: 0 },
    kneeRight: { x: -0.09, y: -0.42, z: 0 },
    ankleRight: { x: -0.09, y: -0.82, z: 0 },
    footRight: { x: -0.09, y: -0.86, z: 0.12 },
  };
}

/** Map a side + joint kind to its name, for building rig aims. */
export function jointName(kind: "shoulder" | "elbow" | "wrist" | "hand" | "hip" | "knee" | "ankle" | "foot", side: Side): JointName {
  const cap = side === "left" ? "Left" : "Right";
  return `${kind}${cap}` as JointName;
}

/* ------------------------------- vec utils ------------------------ */

export function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function length(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

/** Normalized direction from `from` to `to`; zero-length input returns +Y. */
export function dir(from: Vec3, to: Vec3): Vec3 {
  const d = sub(to, from);
  const len = length(d);
  if (len < 1e-6) return { x: 0, y: 1, z: 0 };
  return { x: d.x / len, y: d.y / len, z: d.z / len };
}

function visibilities(lm: NormalizedLandmark[]): JointVisibility {
  const v = (i: number): number => lm[i].visibility ?? 1;
  return {
    hips: Math.min(v(L.LEFT_HIP), v(L.RIGHT_HIP)),
    chest: Math.min(v(L.LEFT_SHOULDER), v(L.RIGHT_SHOULDER)),
    head: Math.min(v(L.LEFT_EAR), v(L.RIGHT_EAR)),
    shoulderLeft: v(L.LEFT_SHOULDER),
    elbowLeft: v(L.LEFT_ELBOW),
    wristLeft: v(L.LEFT_WRIST),
    handLeft: v(L.LEFT_INDEX),
    shoulderRight: v(L.RIGHT_SHOULDER),
    elbowRight: v(L.RIGHT_ELBOW),
    wristRight: v(L.RIGHT_WRIST),
    handRight: v(L.RIGHT_INDEX),
    hipLeft: v(L.LEFT_HIP),
    kneeLeft: v(L.LEFT_KNEE),
    ankleLeft: v(L.LEFT_ANKLE),
    footLeft: v(L.LEFT_FOOT_INDEX),
    hipRight: v(L.RIGHT_HIP),
    kneeRight: v(L.RIGHT_KNEE),
    ankleRight: v(L.RIGHT_ANKLE),
    footRight: v(L.RIGHT_FOOT_INDEX),
  };
}

function mid(a: NormalizedLandmark, b: NormalizedLandmark): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function mid3(a: Vec3, b: Vec3): Vec3 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
}

function stabilizeFoot(ankle: Vec3, foot: Vec3): void {
  const dx = foot.x - ankle.x;
  const dy = foot.y - ankle.y;
  const dz = foot.z - ankle.z;
  const len = Math.hypot(dx, dy, dz);
  const collapsed = len < 0.02;
  const flippedIntoShin = dz < -0.01 && Math.hypot(dx, dy) < 0.035;
  if (collapsed || flippedIntoShin) {
    foot.z = ankle.z + 0.06;
    foot.y = Math.min(foot.y, ankle.y - 0.015);
  }
}
