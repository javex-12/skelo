import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { Vec3 } from "./filter";
import { L, type Side } from "./landmarks";

/**
 * Keep 65% of MediaPipe's estimated depth for natural 3D reaching, strides, and perspective
 * while filtering out monocular noise.
 */
const DEPTH_DAMPING = 0.65;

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
      // MediaPipe's z is a monocular guess, and it is the axis that produces
      // the "arms fold through the chest" look on a distant or back-facing
      // subject. Only directions are retargeted, so pulling depth in toward the
      // frontal plane costs a little sway and buys a lot of stability.
      z: -p.z * scale * DEPTH_DAMPING,
    };
  };

  const joints: Joints = {
    hips: toScene(L.LEFT_HIP),
    chest: mid3(toScene(L.LEFT_SHOULDER), toScene(L.RIGHT_SHOULDER)),
    head: toScene(L.NOSE),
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

  // Monocular depth noise can push the toe landmark behind the ankle,
  // flipping the foot bone 180° backward into the shin. Anatomically,
  // a human toe is always in front (+Z) of the ankle. Ensure a forward floor stance.
  if (joints.footLeft.z < joints.ankleLeft.z + 0.03) {
    joints.footLeft.z = joints.ankleLeft.z + 0.03;
  }
  if (joints.footRight.z < joints.ankleRight.z + 0.03) {
    joints.footRight.z = joints.ankleRight.z + 0.03;
  }

  const v = (i: number): number => lm[i].visibility ?? 1;
  const vis: JointVisibility = {
    hips: Math.min(v(L.LEFT_HIP), v(L.RIGHT_HIP)),
    chest: Math.min(v(L.LEFT_SHOULDER), v(L.RIGHT_SHOULDER)),
    head: v(L.NOSE),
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

  return { joints, visibility: vis };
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

function mid(a: NormalizedLandmark, b: NormalizedLandmark): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function mid3(a: Vec3, b: Vec3): Vec3 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
}
