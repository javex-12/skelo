import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import * as THREE from "three";
import { L } from "./landmarks";
import type { Joints } from "./pose";

export function set(lm: NormalizedLandmark[], i: number, x: number, y: number, v = 1): void {
  lm[i] = { x, y, z: 0, visibility: v };
}

/**
 * A synthetic, front-facing standing person.
 * Person's left is on image-right (larger x), as in a normal camera frame.
 */
export function standingPerson(): NormalizedLandmark[] {
  const lm: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 1,
  }));

  set(lm, L.NOSE, 0.5, 0.15);
  for (const i of [L.LEFT_EYE_INNER, L.LEFT_EYE, L.LEFT_EYE_OUTER, L.LEFT_EAR, L.MOUTH_LEFT]) {
    set(lm, i, 0.53, 0.17);
  }
  for (const i of [L.RIGHT_EYE_INNER, L.RIGHT_EYE, L.RIGHT_EYE_OUTER, L.RIGHT_EAR, L.MOUTH_RIGHT]) {
    set(lm, i, 0.47, 0.17);
  }

  set(lm, L.LEFT_SHOULDER, 0.56, 0.3);
  set(lm, L.LEFT_ELBOW, 0.58, 0.42);
  set(lm, L.LEFT_WRIST, 0.59, 0.54);
  set(lm, L.LEFT_HIP, 0.545, 0.56);
  set(lm, L.LEFT_KNEE, 0.545, 0.75);
  set(lm, L.LEFT_ANKLE, 0.545, 0.93);
  set(lm, L.LEFT_HEEL, 0.545, 0.95);
  set(lm, L.LEFT_FOOT_INDEX, 0.545, 0.97);

  set(lm, L.RIGHT_SHOULDER, 0.44, 0.3);
  set(lm, L.RIGHT_ELBOW, 0.42, 0.42);
  set(lm, L.RIGHT_WRIST, 0.41, 0.54);
  set(lm, L.RIGHT_HIP, 0.455, 0.56);
  set(lm, L.RIGHT_KNEE, 0.455, 0.75);
  set(lm, L.RIGHT_ANKLE, 0.455, 0.93);
  set(lm, L.RIGHT_HEEL, 0.455, 0.95);
  set(lm, L.RIGHT_FOOT_INDEX, 0.455, 0.97);

  for (const [i, x, y] of [
    [L.LEFT_PINKY, 0.59, 0.56],
    [L.LEFT_INDEX, 0.6, 0.55],
    [L.LEFT_THUMB, 0.57, 0.54],
    [L.RIGHT_PINKY, 0.41, 0.56],
    [L.RIGHT_INDEX, 0.4, 0.55],
    [L.RIGHT_THUMB, 0.43, 0.54],
  ] as const) {
    set(lm, i, x, y);
  }

  return lm;
}

/* ------------------------- synthetic 3D rigs ---------------------- */

/**
 * A person standing still, already in scene coordinates: +X to their left,
 * +Y up, +Z toward the camera. It mirrors the mannequin's rest skeleton, so
 * posing the mannequin with these joints should leave every bone where it was.
 */
export function standingJoints(): Joints {
  const v = (x: number, y: number, z: number) => ({ x, y, z });
  return {
    hips: v(0, 0, 0),
    chest: v(0, 0.45, 0),
    head: v(0, 0.95, 0),

    shoulderLeft: v(0.18, 0.5, 0),
    elbowLeft: v(0.18, 0.22, 0),
    wristLeft: v(0.18, -0.04, 0),
    handLeft: v(0.18, -0.18, 0),
    hipLeft: v(0.09, -0.06, 0),
    kneeLeft: v(0.09, -0.5, 0),
    ankleLeft: v(0.09, -0.92, 0),
    footLeft: v(0.09, -0.96, 0.12),

    shoulderRight: v(-0.18, 0.5, 0),
    elbowRight: v(-0.18, 0.22, 0),
    wristRight: v(-0.18, -0.04, 0),
    handRight: v(-0.18, -0.18, 0),
    hipRight: v(-0.09, -0.06, 0),
    kneeRight: v(-0.09, -0.5, 0),
    ankleRight: v(-0.09, -0.92, 0),
    footRight: v(-0.09, -0.96, 0.12),
  };
}

export interface SyntheticBone {
  name: string;
  parent: string | null;
  /** Position relative to the parent. */
  offset: [number, number, number];
  /** Local bind rotation, defaulting to identity. */
  quat?: [number, number, number, number];
}

/** Build a named Object3D hierarchy, standing in for a loaded skeleton. */
export function buildSkeleton(specs: SyntheticBone[]): {
  root: THREE.Group;
  bones: Record<string, THREE.Object3D>;
} {
  const root = new THREE.Group();
  const bones: Record<string, THREE.Object3D> = {};
  for (const spec of specs) {
    const bone = new THREE.Object3D();
    bone.name = spec.name;
    bone.position.set(...spec.offset);
    if (spec.quat) bone.quaternion.fromArray(spec.quat);
    if (spec.parent) bones[spec.parent].add(bone);
    else root.add(bone);
    bones[spec.name] = bone;
  }
  root.updateMatrixWorld(true);
  return { root, bones };
}

/** Where a bone sits in the scene, after the last pose was applied. */
export function worldPosition(root: THREE.Object3D, bone: THREE.Object3D): THREE.Vector3 {
  root.updateMatrixWorld(true);
  return bone.getWorldPosition(new THREE.Vector3());
}

/** Unit direction of a bone: from itself toward another bone. */
export function boneDirection(root: THREE.Object3D, from: THREE.Object3D, to: THREE.Object3D): THREE.Vector3 {
  return worldPosition(root, to).sub(worldPosition(root, from)).normalize();
}
