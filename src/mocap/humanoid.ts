import { SLOT_ORDER, type BoneSlot } from "./skeleton";

/**
 * Works out which bone in someone's model plays which role.
 *
 * Skelo has to accept whatever a user drags in — a Mixamo download, a Ready
 * Player Me avatar, a VRM, a UE mannequin, something hand-rigged in Blender —
 * and there is no standard. So bones are classified by *name*, with three
 * confidence tiers:
 *
 *   1. canonical         `LeftUpLeg`, `LeftArm`, `Hips`, `calf_l`
 *   2. good proxy        `Spine` for the torso, `Ankle` for the foot
 *   3. last resort       `LeftClavicle` for an upper arm, `Root` for the hips
 *
 * Tiers matter because a mis-mapped bone looks broken: aiming a clavicle at the
 * elbow is worse than leaving the arm alone, so tier 3 only fills a slot no
 * better bone claimed. Every mapping is reported so the UI can be honest about
 * how sure it is.
 */

export interface DetectionResult {
  /** Slot → the bone name chosen for it. */
  map: Partial<Record<BoneSlot, string>>;
  /** Slots that got a bone. */
  matched: BoneSlot[];
  /** Slots with no bone — the role simply does not exist in this model. */
  missing: BoneSlot[];
  /** Bone names that matched nothing (fingers, hair, twist bones…). */
  unmatched: string[];
  /** Highest confidence tier used, for the UI. */
  worstTier: number;
  /** True when the skeleton has enough bones to be driven at all. */
  usable: boolean;
  /** Guessed convention of the name scheme, for the UI. */
  convention: string;
}

/** Without these there is nothing to drive: a body needs a pelvis and two legs. */
export const REQUIRED_SLOTS: readonly BoneSlot[] = [
  "hips",
  "thighL",
  "shinL",
  "thighR",
  "shinR",
];

/** Tokens that are scaffolding rather than anatomy. */
const NOISE = new Set([
  "j",
  "bip",
  "biped",
  "mixamorig",
  "mixamo",
  "armature",
  "rig",
  "skeleton",
  "skl",
  "def",
  "org",
  "sec",
  "deform",
  "ctrl",
  "offset",
  "bone",
  "bones",
  "c",
  "m",
  "l",
  "r",
]);

/** Anything whose name contains one of these is never a body slot. */
const NEVER = [
  "ik",
  "helper",
  "nub",
  "locator",
  "target",
  "site",
  "end",
  "tip",
  "top",
  "tail",
  "toe",
  "ball",
  "index",
  "thumb",
  "pinky",
  "middle",
  "ring",
  "eye",
  "ear",
  "nose",
  "jaw",
  "tongue",
  "hair",
  "breast",
  "cloth",
  "cape",
  "weapon",
  "prop",
  "twist",
  "roll",
];

// A bare `l`/`r` token counts: `J_Bip_L_UpperArm`, `hand_l`, `UpperLeg.R`.
const LEFT_TOKENS = new Set(["left", "l", "lf", "lt", "lhs", "lft"]);
const RIGHT_TOKENS = new Set(["right", "r", "rt", "rf", "rhs", "rgt"]);

/**
 * A role before a side is chosen: `shoulder` becomes `shoulderL`/`shoulderR`,
 * while `hips` and `neck` are the same either way.
 */
type SlotFamily = Exclude<BoneSlot, `${string}L` | `${string}R`> | "shoulder" | "forearm" | "hand" | "thigh" | "shin" | "foot";

/** Roles that only make sense as a left/right pair. */
const SIDED = new Set<string>(["shoulder", "forearm", "hand", "thigh", "shin", "foot"]);

interface Rule {
  slot: SlotFamily;
  tier: number;
  test: (s: string, tokens: string[]) => boolean;
  /** Bigger wins when two bones of the same tier claim a slot. */
  rank?: (tokens: string[]) => number;
}

/** Evaluated in order; the first match classifies the bone. */
const RULES: Rule[] = [
  { slot: "hips", tier: 1, test: (s) => s === "hips" || s === "hip" || s.includes("pelvis") },
  { slot: "chest", tier: 1, test: (s) => s.includes("chest") || s === "torso" },
  {
    slot: "chest",
    tier: 1,
    test: (s) => /^spine[23]$/.test(s) || /^spine0[23]$/.test(s),
    rank: (t) => digit(t),
  },
  {
    slot: "chest",
    tier: 2,
    test: (s) => s.includes("spine") || s.includes("torso"),
    rank: (t) => digit(t),
  },
  { slot: "chest", tier: 3, test: (s) => s.includes("abdomen") || s.includes("waist") },
  { slot: "neck", tier: 1, test: (s) => s.includes("neck") },
  { slot: "head", tier: 1, test: (s) => /^head\d*$/.test(s) },

  {
    slot: "shoulder",
    tier: 1,
    test: (s) => s.includes("upperarm") || s.includes("uparm") || s === "arm",
    rank: (t) => t.length,
  },
  {
    slot: "forearm",
    tier: 1,
    test: (s) => s.includes("forearm") || s.includes("lowerarm") || s.includes("lowarm"),
    rank: (t) => t.length,
  },
  { slot: "hand", tier: 1, test: (s) => /^hand\d*$/.test(s) },
  { slot: "hand", tier: 2, test: (s) => s.includes("wrist") || s.includes("palm") },

  { slot: "thigh", tier: 1, test: (s) => s.includes("upleg") || s.includes("upperleg") || s.includes("thigh") },
  { slot: "thigh", tier: 3, test: (s) => s === "hip" || s === "hipjoint" || s === "thighjoint" },
  {
    slot: "shin",
    tier: 1,
    test: (s) =>
      s.includes("lowerleg") || s.includes("lowleg") || s.includes("shin") || s.includes("calf") || /^leg\d*$/.test(s),
  },
  { slot: "shin", tier: 2, test: (s) => s === "knee" || s.includes("kneebone") },
  { slot: "foot", tier: 1, test: (s) => /^foot\d*$/.test(s) },
  { slot: "foot", tier: 2, test: (s) => s.includes("ankle") },
  { slot: "foot", tier: 3, test: (s) => s === "heel" },

  // Poser/DAZ call the upper arm "Shldr"; a clavicle in a rig that has no arm
  // bone at all is still better than a dead arm, hence tier 3.
  { slot: "shoulder", tier: 2, test: (s) => s.includes("shldr") },
  { slot: "shoulder", tier: 3, test: (s) => s.includes("shoulder") || s.includes("clavicle") || s.includes("collar") },
  { slot: "hips", tier: 3, test: (s) => s === "root" || s === "pelvis" },
];

interface Candidate {
  slot: BoneSlot;
  tier: number;
  rank: number;
  bone: string;
  side: "left" | "right" | null;
}

/** Split a bone name into lowercase tokens, including camelCase and digit boundaries. */
export function tokenize(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])([0-9])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((t) => t.toLowerCase())
    .filter(Boolean);
}

function digit(tokens: string[]): number {
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (/^\d+$/.test(tokens[i])) return Number(tokens[i]);
  }
  return 0;
}

function sideOf(tokens: string[]): "left" | "right" | null {
  for (const t of tokens) {
    if (LEFT_TOKENS.has(t)) return "left";
    if (RIGHT_TOKENS.has(t)) return "right";
  }
  return null;
}

/** Which slot (and how confidently) a single bone name looks like. */
export function classifyBone(
  name: string,
): { slot: BoneSlot; tier: number; rank: number; side: "left" | "right" | null } | null {
  const tokens = tokenize(name);
  if (tokens.length === 0) return null;
  // Fingers, toes, twist bones and IK helpers are never a body slot.
  if (tokens.some((t) => NEVER.includes(t))) return null;

  const side = sideOf(tokens);
  // Strip scaffolding *and* the side, so `RightHand`, `hand_l` and
  // `J_Bip_R_Hand` all reduce to the same role.
  const joined = tokens
    .filter((t) => !NOISE.has(t) && !LEFT_TOKENS.has(t) && !RIGHT_TOKENS.has(t))
    .join("");
  if (!joined) return null;

  for (const rule of RULES) {
    if (!rule.test(joined, tokens)) continue;
    // Arms and legs come in pairs, so a side-less bone cannot fill a sided
    // role — that is what stops a stray `Arm` from claiming the left arm.
    const sided = SIDED.has(rule.slot);
    if (sided && !side) continue;
    if (!sided && side) continue;
    const slot = sided ? `${rule.slot}${side === "right" ? "R" : "L"}` : rule.slot;
    return { slot: slot as BoneSlot, tier: rule.tier, rank: rule.rank?.(tokens) ?? 0, side };
  }
  return null;
}

/** Classify every bone in a skeleton and pick the best bone for each slot. */
export function detectHumanoid(names: readonly string[]): DetectionResult {
  const best: Partial<Record<BoneSlot, Candidate>> = {};
  const unmatched: string[] = [];

  for (const name of names) {
    const hit = classifyBone(name);
    if (!hit) {
      unmatched.push(name);
      continue;
    }
    const candidate: Candidate = { ...hit, bone: name };
    const current = best[hit.slot];
    if (!current || better(candidate, current)) best[hit.slot] = candidate;
  }

  const map: Partial<Record<BoneSlot, string>> = {};
  let worstTier = 1;
  for (const slot of SLOT_ORDER) {
    const candidate = best[slot];
    if (!candidate) continue;
    map[slot] = candidate.bone;
    worstTier = Math.max(worstTier, candidate.tier);
  }

  const matched = SLOT_ORDER.filter((s) => map[s] !== undefined);
  const missing = SLOT_ORDER.filter((s) => map[s] === undefined);
  const usable = REQUIRED_SLOTS.every((s) => map[s] !== undefined);

  return {
    map,
    matched: [...matched],
    missing: [...missing],
    unmatched,
    worstTier,
    usable,
    convention: conventionOf(names),
  };
}

function better(a: Candidate, b: Candidate): boolean {
  if (a.tier !== b.tier) return a.tier < b.tier;
  if (a.rank !== b.rank) return a.rank > b.rank;
  if (a.bone.length !== b.bone.length) return a.bone.length < b.bone.length;
  return a.bone < b.bone;
}

/** Name-scheme flavour, for a friendlier message. Purely cosmetic. */
export function conventionOf(names: readonly string[]): string {
  const joined = names.join(" ").toLowerCase();
  if (joined.includes("mixamorig")) return "Mixamo";
  if (joined.includes("j_bip_")) return "VRM";
  if (/[a-z]_\d\d/.test(joined)) return "Unreal";
  if (/^bip0/i.test(names[0] ?? "") || joined.includes(" bip ")) return "3ds Max Biped";
  if (joined.includes("deform") || joined.includes("def-")) return "Blender";
  if (names.some((n) => /^[LR][a-z]/.test(n))) return "Classic";
  return "glTF";
}

/** One-line summary for the status bar. */
export function describeDetection(result: DetectionResult): string {
  const total = SLOT_ORDER.length;
  const found = result.matched.length;
  if (!result.usable) {
    return `no humanoid skeleton — ${found}/${total} bones matched`;
  }
  const guessy = result.worstTier > 1 ? ` · ${result.worstTier === 3 ? "some guesses" : "partial"}` : "";
  return `${result.convention} rig · ${found}/${total} bones${guessy}`;
}
