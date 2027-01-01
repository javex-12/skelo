import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { describe, expect, it } from "vitest";
import { PoseFitter } from "./fit";
import { L } from "./landmarks";
import { dir, standingPose, type Joints } from "./pose";

/**
 * Project a 3D pose (scene axes: x right, y up, z toward camera) with a
 * pinhole camera standing at z = Z0, and return both the 2D landmarks and the
 * hip-centred world landmarks the fitter expects.
 */
function project(pose: Joints, aspect: number) {
  const F = 1.2;
  const Z0 = 3.0;
  const lm: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  const world: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 1 }));
  const hips = [pose.hipLeft, pose.hipRight];
  const hip = { x: (hips[0].x + hips[1].x) / 2, y: (hips[0].y + hips[1].y) / 2, z: (hips[0].z + hips[1].z) / 2 };
  const put = (index: number, p: { x: number; y: number; z: number }) => {
    const depth = Z0 - p.z;
    const u = (F * p.x) / depth;
    const v = (F * p.y) / depth;
    lm[index] = { x: 0.5 + u / aspect, y: 0.5 - v, z: 0, visibility: 1 };
    world[index] = { x: p.x - hip.x, y: -(p.y - hip.y), z: -(p.z - hip.z), visibility: 1 };
  };
  put(L.LEFT_HIP, pose.hipLeft);
  put(L.RIGHT_HIP, pose.hipRight);
  put(L.LEFT_SHOULDER, pose.shoulderLeft);
  put(L.RIGHT_SHOULDER, pose.shoulderRight);
  put(L.LEFT_ELBOW, pose.elbowLeft);
  put(L.RIGHT_ELBOW, pose.elbowRight);
  put(L.LEFT_WRIST, pose.wristLeft);
  put(L.RIGHT_WRIST, pose.wristRight);
  put(L.LEFT_INDEX, pose.handLeft);
  put(L.LEFT_PINKY, pose.handLeft);
  put(L.RIGHT_INDEX, pose.handRight);
  put(L.RIGHT_PINKY, pose.handRight);
  put(L.LEFT_EAR, pose.head);
  put(L.RIGHT_EAR, pose.head);
  put(L.LEFT_KNEE, pose.kneeLeft);
  put(L.RIGHT_KNEE, pose.kneeRight);
  put(L.LEFT_ANKLE, pose.ankleLeft);
  put(L.RIGHT_ANKLE, pose.ankleRight);
  put(L.LEFT_FOOT_INDEX, pose.footLeft);
  put(L.RIGHT_FOOT_INDEX, pose.footRight);
  return { lm, world };
}

const PAIRS: Array<[keyof Joints, keyof Joints]> = [
  ["hips", "chest"],
  ["shoulderLeft", "elbowLeft"],
  ["elbowLeft", "wristLeft"],
  ["shoulderRight", "elbowRight"],
  ["elbowRight", "wristRight"],
  ["hipLeft", "kneeLeft"],
  ["kneeLeft", "ankleLeft"],
  ["hipRight", "kneeRight"],
  ["kneeRight", "ankleRight"],
];

describe("PoseFitter", () => {
  it("recovers the 3D directions of a bent pose from 2D joints", () => {
    // A squat-like pose: chest leans forward, thighs go forward and down,
    // shins come back, both arms reach forward. Written in scene axes.
    const pose = standingPose();
    pose.chest = { x: 0, y: 0.44, z: 0.16 };
    pose.head = { x: 0, y: 0.76, z: 0.2 };
    pose.shoulderLeft = { x: 0.18, y: 0.42, z: 0.15 };
    pose.shoulderRight = { x: -0.18, y: 0.42, z: 0.15 };
    pose.elbowLeft = { x: 0.22, y: 0.26, z: 0.34 };
    pose.elbowRight = { x: -0.22, y: 0.26, z: 0.34 };
    pose.wristLeft = { x: 0.2, y: 0.36, z: 0.55 };
    pose.wristRight = { x: -0.2, y: 0.36, z: 0.55 };
    pose.kneeLeft = { x: 0.12, y: -0.22, z: 0.3 };
    pose.kneeRight = { x: -0.12, y: -0.22, z: 0.3 };
    pose.ankleLeft = { x: 0.1, y: -0.66, z: 0.05 };
    pose.ankleRight = { x: -0.1, y: -0.66, z: 0.05 };
    pose.footLeft = { x: 0.1, y: -0.7, z: 0.17 };
    pose.footRight = { x: -0.1, y: -0.7, z: 0.17 };

    const { lm, world } = project(pose, 0.5625);
    const fitter = new PoseFitter();
    let fitted = pose;
    for (let i = 0; i < 6; i++) fitted = fitter.fit(lm, world, 0.5625);

    for (const [from, to] of PAIRS) {
      const want = dir(pose[from], pose[to]);
      const got = dir(fitted[from], fitted[to]);
      const dot = want.x * got.x + want.y * got.y + want.z * got.z;
      const angle = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      expect(angle, `${from}->${to}`).toBeLessThan(10);
    }
  });
});
