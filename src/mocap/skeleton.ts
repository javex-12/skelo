import type { JointName } from "./pose";

/**
 * The humanoid slots Skelo knows how to drive.
 *
 * A "slot" is a role, not a bone name. The built-in mannequin fills every slot
 * with a procedural bone; a loaded `.glb` fills them with whatever its own
 * skeleton calls `LeftUpLeg`, `LeftArm`, `J_Bip_L_UpperArm`, and so on (see
 * `humanoid.ts`). Everything downstream — retargeting, recording, export —
 * only ever talks about slots, which is what makes the character swappable.
 *
 * Naming: `L` / `R` are the *person's* left and right.
 */
export const BONE_SLOTS = [
  "hips",
  "chest",
  "neck",
  "head",
  "shoulderL",
  "forearmL",
  "handL",
  "shoulderR",
  "forearmR",
  "handR",
  "thighL",
  "shinL",
  "footL",
  "thighR",
  "shinR",
  "footR",
] as const;

export type BoneSlot = (typeof BONE_SLOTS)[number];

export interface SlotSpec {
  /** Parent slot, or null for the root. */
  parent: BoneSlot | null;
  /** Rest position of the bone, hip-centred (hips at the origin). */
  rest: readonly [number, number, number];
  /** Rest position of the far end of the bone: gives length and rest direction. */
  tip: readonly [number, number, number];
  /**
   * Which pair of joints this bone points between. `null` means "inherit the
   * parent's rotation" — used for the root (driven by the torso instead) and
   * for the hands and head, which the 33-point model cannot orient anyway.
   */
  aim: readonly [JointName, JointName] | null;
}

/**
 * Rest skeleton of the built-in mannequin, hips at the origin, Y up, facing
 * +Z, the person's left on +X. A bloke standing in a neutral pose: arms down,
 * legs straight, feet forward.
 */
export const SLOTS: Record<BoneSlot, SlotSpec> = {
  hips: { parent: null, rest: [0, 0, 0], tip: [0, 0.2, 0], aim: null },
  // The torso box hangs off `chest`, which runs hips → chest.
  chest: { parent: "hips", rest: [0, 0, 0], tip: [0, 0.55, 0], aim: ["hips", "chest"] },
  neck: { parent: "chest", rest: [0, 0.55, 0], tip: [0, 0.78, 0], aim: ["chest", "head"] },
  head: { parent: "neck", rest: [0, 0.78, 0], tip: [0, 0.95, 0], aim: null },

  shoulderL: { parent: "chest", rest: [0.18, 0.5, 0], tip: [0.18, 0.22, 0], aim: ["shoulderLeft", "elbowLeft"] },
  forearmL: { parent: "shoulderL", rest: [0.18, 0.22, 0], tip: [0.18, -0.04, 0], aim: ["elbowLeft", "wristLeft"] },
  handL: { parent: "forearmL", rest: [0.18, -0.04, 0], tip: [0.18, -0.18, 0], aim: null },

  shoulderR: { parent: "chest", rest: [-0.18, 0.5, 0], tip: [-0.18, 0.22, 0], aim: ["shoulderRight", "elbowRight"] },
  forearmR: { parent: "shoulderR", rest: [-0.18, 0.22, 0], tip: [-0.18, -0.04, 0], aim: ["elbowRight", "wristRight"] },
  handR: { parent: "forearmR", rest: [-0.18, -0.04, 0], tip: [-0.18, -0.18, 0], aim: null },

  thighL: { parent: "hips", rest: [0.09, -0.06, 0], tip: [0.09, -0.5, 0], aim: ["hipLeft", "kneeLeft"] },
  shinL: { parent: "thighL", rest: [0.09, -0.5, 0], tip: [0.09, -0.92, 0], aim: ["kneeLeft", "ankleLeft"] },
  footL: { parent: "shinL", rest: [0.09, -0.92, 0], tip: [0.09, -0.96, 0.12], aim: ["ankleLeft", "footLeft"] },

  thighR: { parent: "hips", rest: [-0.09, -0.06, 0], tip: [-0.09, -0.5, 0], aim: ["hipRight", "kneeRight"] },
  shinR: { parent: "thighR", rest: [-0.09, -0.5, 0], tip: [-0.09, -0.92, 0], aim: ["kneeRight", "ankleRight"] },
  footR: { parent: "shinR", rest: [-0.09, -0.92, 0], tip: [-0.09, -0.96, 0.12], aim: ["ankleRight", "footRight"] },
};

/** Parent-before-child, so a bone's aim can use its already-solved parent. */
export const SLOT_ORDER: readonly BoneSlot[] = [
  "hips",
  "chest",
  "neck",
  "head",
  "shoulderL",
  "forearmL",
  "handL",
  "shoulderR",
  "forearmR",
  "handR",
  "thighL",
  "shinL",
  "footL",
  "thighR",
  "shinR",
  "footR",
];

/** Hip height above the floor, so the mannequin's rest feet sit on y = 0. */
export const HIP_HEIGHT = 0.96;

/** Resolved after the table, so the order above is the single source of truth. */
const ORDER_INDEX: Record<BoneSlot, number> = SLOT_ORDER.reduce(
  (acc, slot, i) => {
    acc[slot] = i;
    return acc;
  },
  {} as Record<BoneSlot, number>,
);

/** Direct children of a slot, in rest order. */
export function slotChildren(slot: BoneSlot): BoneSlot[] {
  return SLOT_ORDER.filter((s) => SLOTS[s].parent === slot);
}

/** Unit rest direction of a slot, from its own rest position toward its tip. */
export function slotRestDir(slot: BoneSlot): { x: number; y: number; z: number } {
  const { rest, tip } = SLOTS[slot];
  const d = { x: tip[0] - rest[0], y: tip[1] - rest[1], z: tip[2] - rest[2] };
  const len = Math.hypot(d.x, d.y, d.z);
  if (len < 1e-9) return { x: 0, y: 1, z: 0 };
  return { x: d.x / len, y: d.y / len, z: d.z / len };
}

/** Rest length of a slot's bone. */
export function slotLength(slot: BoneSlot): number {
  const { rest, tip } = SLOTS[slot];
  return Math.hypot(tip[0] - rest[0], tip[1] - rest[1], tip[2] - rest[2]);
}

/** Parent slot in the same order array, or null. */
export function slotParent(slot: BoneSlot): BoneSlot | null {
  return SLOTS[slot].parent;
}

/** True when `a` comes before `b` in parent-before-child order. */
export function isAncestor(a: BoneSlot, b: BoneSlot): boolean {
  return ORDER_INDEX[a] < ORDER_INDEX[b];
}

export function isBoneSlot(value: string): value is BoneSlot {
  return value in SLOTS;
}
