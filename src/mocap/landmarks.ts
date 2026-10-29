/**
 * MediaPipe Pose landmark indices (33 per pose).
 *
 * `LEFT_*` / `RIGHT_*` are the *person's* left and right, which appear
 * mirrored in the camera image.
 */
export const L = {
  NOSE: 0,
  LEFT_EYE_INNER: 1,
  LEFT_EYE: 2,
  LEFT_EYE_OUTER: 3,
  RIGHT_EYE_INNER: 4,
  RIGHT_EYE: 5,
  RIGHT_EYE_OUTER: 6,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  MOUTH_LEFT: 9,
  MOUTH_RIGHT: 10,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_PINKY: 17,
  RIGHT_PINKY: 18,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_THUMB: 21,
  RIGHT_THUMB: 22,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_HEEL: 29,
  RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const;

export type Side = "left" | "right";

export function shoulder(side: Side): number {
  return side === "left" ? L.LEFT_SHOULDER : L.RIGHT_SHOULDER;
}
export function elbow(side: Side): number {
  return side === "left" ? L.LEFT_ELBOW : L.RIGHT_ELBOW;
}
export function wrist(side: Side): number {
  return side === "left" ? L.LEFT_WRIST : L.RIGHT_WRIST;
}
export function hip(side: Side): number {
  return side === "left" ? L.LEFT_HIP : L.RIGHT_HIP;
}
export function knee(side: Side): number {
  return side === "left" ? L.LEFT_KNEE : L.RIGHT_KNEE;
}
export function ankle(side: Side): number {
  return side === "left" ? L.LEFT_ANKLE : L.RIGHT_ANKLE;
}
export function foot(side: Side): number {
  return side === "left" ? L.LEFT_FOOT_INDEX : L.RIGHT_FOOT_INDEX;
}
