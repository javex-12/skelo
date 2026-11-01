import * as THREE from "three";
import type { Vec3 } from "./filter";
import { dir, type Joints, type JointVisibility } from "./pose";
import { SLOT_ORDER, SLOTS, type BoneSlot } from "./skeleton";

/**
 * A driveable character: the built-in mannequin, or a `.glb` someone dropped in.
 * `applyPose` is the only thing the mocap loop knows about.
 */
export interface PoseTarget {
  /** The object to put in the scene. */
  readonly root: THREE.Object3D;
  /** Bones by slot, used for recording and export. */
  readonly bones: Partial<Record<BoneSlot, THREE.Object3D>>;
  applyPose(joints: Joints, visibility?: JointVisibility): void;
  /**
   * Return every bone to its bind pose. Used when a clip is cleared, and by the
   * idle animation before any video is loaded.
   */
  rest?(): void;
  /**
   * Which way a bone currently points, in scene space. Diagnostics only — the
   * end-to-end tests use it to check the retarget against the video's joints.
   */
  directionOf?(slot: BoneSlot): THREE.Vector3 | null;
  dispose?(): void;
}

export interface RetargetInput {
  /**
   * Common ancestor used as the reference frame. Directions are captured and
   * solved relative to *this* object, so it does not matter where it sits in
   * the scene or what scale it has.
   */
  root: THREE.Object3D;
  /** Bones filling each slot. `hips` is required; others are optional. */
  bones: Partial<Record<BoneSlot, THREE.Object3D>>;
  /**
   * Rest direction of each bone, in the root's frame. For the mannequin this
   * comes from the slot table; for a loaded model it is measured between the
   * bone and its own child bone.
   */
  restDir?: Partial<Record<BoneSlot, Vec3>>;
  /** Rotation taking the root's frame to the scene's (+X person's left, +Y up, +Z forward). */
  orientation?: THREE.Quaternion;
}

/**
 * Retargets rotation only: every bone is aimed along the direction its joints
 * have this frame, using a delta from the character's own bind pose.
 *
 * What makes it work on an arbitrary skeleton is that the bind pose is
 * *measured*, not assumed: rest directions and rest world rotations are read
 * off the hierarchy as loaded, and only the difference is applied. That is why
 * a Mixamo T-pose, a relaxed-pose Ready Player Me avatar and a 30 cm-tall glTF
 * all end up pointing the same way.
 *
 * Bone lengths never change, so the character bends and swings but cannot
 * crouch or change height (see README limitations).
 */
export class Retargeter {
  private readonly root: THREE.Object3D;
  private readonly bones: Record<BoneSlot, THREE.Object3D>;
  private readonly present: BoneSlot[];
  private readonly restDir = {} as Record<BoneSlot, THREE.Vector3>;
  private readonly bindWorldQuat = {} as Record<BoneSlot, THREE.Quaternion>;
  private readonly localQuat = {} as Record<BoneSlot, THREE.Quaternion>;
  private readonly staticChain = {} as Record<BoneSlot, THREE.Quaternion>;
  private readonly directParent = {} as Record<BoneSlot, BoneSlot | null>;
  private readonly orientation: THREE.Quaternion;

  constructor(input: RetargetInput) {
    if (!input.bones.hips) throw new Error("retargeting needs a hips bone");

    this.root = input.root;

    this.orientation = (input.orientation ?? new THREE.Quaternion()).clone().normalize();
    this.present = SLOT_ORDER.filter((slot) => Boolean(input.bones[slot]));
    this.bones = {} as Record<BoneSlot, THREE.Object3D>;
    input.root.updateWorldMatrix(true, true);

    const rootInv = input.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    const mapped = new Map<THREE.Object3D, BoneSlot>();
    for (const slot of this.present) {
      const bone = input.bones[slot]!;
      this.bones[slot] = bone;
      mapped.set(bone, slot);
    }

    for (const slot of this.present) {
      const bone = this.bones[slot];

      // World rotation of the bone relative to the reference frame.
      const world = rootInv.clone().multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
      this.bindWorldQuat[slot] = world;
      this.localQuat[slot] = bone.quaternion.clone();

      // Rest direction: measured on the model by the caller, or the bone's own
      // up axis when nothing else is known.
      const given = input.restDir?.[slot];
      this.restDir[slot] = given
        ? new THREE.Vector3(given.x, given.y, given.z).normalize()
        : new THREE.Vector3(0, 1, 0).applyQuaternion(world).normalize();

      // Everything between this bone and its nearest *mapped* ancestor keeps its
      // bind rotation, because we never touch it, so that whole stretch cancels
      // to a constant. Capturing it here keeps the per-frame solve O(slots).
      //
      // The walk stops *before* the root, not at the root's parent: every
      // rotation here is stated relative to the root, and the root's own
      // rotation is already accounted for in `bindWorldQuat`. Walking one step
      // too far folds the container's rotation in a second time, which shows up
      // as the whole character yawing away from the video — invisible whenever
      // the container happens to be at identity, which is the case only for a
      // model that already faces the way the scene expects.
      let chain = new THREE.Quaternion();
      let ancestor: BoneSlot | null = null;
      for (let p = bone.parent; p && p !== input.root && p !== input.root.parent; p = p.parent) {
        const slotOfParent = mapped.get(p);
        if (slotOfParent) {
          ancestor = slotOfParent;
          break;
        }
        chain.premultiply(p.quaternion);
      }
      this.staticChain[slot] = chain;
      this.directParent[slot] = ancestor;
    }
  }

  /** Slots this character actually provides. */
  get slots(): readonly BoneSlot[] {
    return this.present;
  }

  /**
   * The direction the given bone was last aimed at, in scene space. Because a
   * pose leaves the bone's world rotation such that `restDir` maps onto the
   * joint direction, this is directly comparable with the video's own joint
   * line.
   *
   * `restDir` is a direction in the root's frame, so what moves it is the
   * *change* in the bone's rotation since the bind pose — the bind rotation
   * itself is already baked into `restDir`, and applying it a second time (by
   * rotating with the bone's whole world rotation) reports the bind pose back
   * whenever a bone carries a real bind rotation. Then the root's own rotation
   * carries the answer out of the root's frame, which is the frame the model
   * was measured in, and into the scene, which is the frame the video's joint
   * directions are in.
   */
  directionOf(slot: BoneSlot): THREE.Vector3 | null {
    const bone = this.bones[slot];
    if (!bone) return null;
    bone.updateWorldMatrix(true, false);

    const rootWorld = this.root.getWorldQuaternion(new THREE.Quaternion());
    const relative = rootWorld
      .clone()
      .invert()
      .multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
    const delta = relative.multiply(this.bindWorldQuat[slot].clone().invert());

    return this.restDir[slot].clone().applyQuaternion(delta).applyQuaternion(rootWorld);
  }

  /**
   * Put every bone back where the model was authored. The retargeter writes
   * absolute local rotations, so restoring the copies taken at load time is
   * enough — no inverse solve, no drift.
   */
  rest(): void {
    for (const slot of this.present) {
      this.bones[slot].quaternion.copy(this.localQuat[slot]);
    }
  }

  applyPose(joints: Joints, visibility?: JointVisibility): void {
    const qRootInv = this.orientation.clone().invert();
    const worldQuat = {} as Record<BoneSlot, THREE.Quaternion>;

    // Half-body / seated detection:
    // Only engage resting legs if lower body is genuinely absent (seated webcam framing, visibility < 0.20).
    const hasLegs = visibility
      ? visibility.kneeLeft > 0.20 ||
        visibility.kneeRight > 0.20 ||
        visibility.ankleLeft > 0.20 ||
        visibility.ankleRight > 0.20
      : true;

    const hipsReliable = visibility
      ? visibility.hipLeft > 0.20 || visibility.hipRight > 0.20
      : true;

    // When sitting down, hips may be below desk level; derive torso orientation from shoulders
    const rawTorso = hipsReliable ? torsoQuat(joints) : torsoQuatFromShoulders(joints);
    const torso = qRootInv
      .clone()
      .multiply(dampTilt(rawTorso))
      .multiply(this.orientation);

    if (hipsReliable) {
      const hipsDesired = torso.multiply(this.bindWorldQuat.hips);
      this.bones.hips.quaternion.copy(this.parentFrame("hips", worldQuat).invert().multiply(hipsDesired));
      worldQuat.hips = hipsDesired;
    } else {
      this.bones.hips.quaternion.copy(this.localQuat.hips);
      worldQuat.hips = this.parentFrame("hips", worldQuat).multiply(this.localQuat.hips);
    }

    for (const slot of this.present) {
      if (slot === "hips") continue;

      const parent = this.parentFrame(slot, worldQuat);

      // If lower body is not visible (seated / bust webcam framing), hold legs in neutral resting pose
      const isLegSlot =
        slot === "thighL" ||
        slot === "shinL" ||
        slot === "footL" ||
        slot === "thighR" ||
        slot === "shinR" ||
        slot === "footR";

      if (!hasLegs && isLegSlot) {
        this.bones[slot].quaternion.copy(this.localQuat[slot]);
        worldQuat[slot] = parent.clone().multiply(this.localQuat[slot]);
        continue;
      }

      let aim = SLOTS[slot].aim;
      if (!aim && (slot === "handL" || slot === "handR") && visibility && this.restDir[slot]) {
        const side = slot === "handL" ? "Left" : "Right";
        const vis = visibility[`hand${side}`];
        if (vis !== undefined && vis > 0.25) {
          aim = slot === "handL" ? ["wristLeft", "handLeft"] : ["wristRight", "handRight"];
        }
      }

      if (!aim) {
        // Hands and heads: when no joint pair is active, they ride the parent.
        this.bones[slot].quaternion.copy(this.localQuat[slot]);
        worldQuat[slot] = parent.clone().multiply(this.localQuat[slot]);
        continue;
      }

      const world = jointDirection(joints, aim[0], aim[1]).applyQuaternion(qRootInv);
      const delta = safeAimDelta(this.restDir[slot], world, MAX_AIM_ANGLE[slot]);
      // The spine and neck are built from landmarks that are close together and
      // often occluded, so their angles are the least trustworthy in the pose.
      // Damping the delta keeps the motion while stopping the torso from
      // hunching and the head from twisting off the shoulders.
      const damping = AIM_DAMPING[slot] ?? 1;
      if (damping < 1) delta.slerp(IDENTITY, 1 - damping);
      const desired = delta.multiply(this.bindWorldQuat[slot]);
      this.bones[slot].quaternion.copy(parent.clone().invert().multiply(desired));
      worldQuat[slot] = desired;
    }
  }

  /** World rotation of a slot's immediate parent, in the reference frame. */
  private parentFrame(
    slot: BoneSlot,
    worldQuat: Record<BoneSlot, THREE.Quaternion>,
  ): THREE.Quaternion {
    const ancestor = this.directParent[slot];
    const chain = this.staticChain[slot];
    return ancestor && worldQuat[ancestor]
      ? worldQuat[ancestor].clone().multiply(chain)
      : chain.clone();
  }
}

/**
 * Rotations taking the measured bind pose to the scene frame: bolted onto the
 * character's container, this points its left down +X, its up down +Y and its
 * front down +Z, so a model that was authored facing away still dances toward
 * the camera. `x` is the bind-pose bone axis pointing to the person's left, and
 * `up` the one pointing to their head.
 */
export function orientationFrom(x: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  const bx = x.clone().normalize();
  const bz = new THREE.Vector3().crossVectors(bx, up.clone().normalize());
  if (bz.lengthSq() < 1e-8) bz.set(0, 0, 1);
  bz.normalize();
  const by = new THREE.Vector3().crossVectors(bz, bx).normalize();
  const m = new THREE.Matrix4().makeBasis(bx, by, bz);
  return new THREE.Quaternion().setFromRotationMatrix(m).invert();
}

const PITCH_DAMPING = 0.55;
const ROLL_DAMPING = 0.35;
/**
 * Yaw damping for the torso frame. Damps monocular hip-depth noise on walking strides
 * (keeps phantom yaw <= 30°), keeping the torso solidly facing forward.
 */
const YAW_DAMPING = 0.25;
const IDENTITY = new THREE.Quaternion();
const tiltEuler = new THREE.Euler();

/**
 * Maximum rotation angle (radians) a single bone's aim delta can produce.
 * Guards against `setFromUnitVectors` flipping 180° when the rest direction and
 * the target direction are nearly antiparallel — something that happens when
 * MediaPipe's depth estimate pushes a landmark behind the shoulder plane.
 */
const MAX_AIM_ANGLE: Partial<Record<BoneSlot, number>> = {
  chest:  Math.PI / 4,      // 45° (allows natural spine flexion)
  neck:   Math.PI / 4,      // 45°
  thighL: Math.PI * 0.75,   // 135° (allows full deep squats)
  thighR: Math.PI * 0.75,   // 135°
  shinL:  Math.PI * 0.88,   // 158° (allows deep knee flexion)
  shinR:  Math.PI * 0.88,   // 158°
  handL:  Math.PI * 0.6,    // 108° (allows wrist bend and folded hands)
  handR:  Math.PI * 0.6,    // 108°
};

/**
 * How much of each spine bone's measured angle to keep.
 *
 * Limbs get 1: an elbow is a long, visible joint line, and copying it is the
 * whole point. The chest and neck keep enough rotation to naturally flex while
 * preventing extreme landmark noise from hunching the torso.
 */
const AIM_DAMPING: Partial<Record<BoneSlot, number>> = {
  chest: 0.5,
  neck: 0.35,
};

/**
 * Hips and shoulders are two noisy 2D points each, so the torso frame they build
 * picks up pitch and roll from landmark jitter and camera perspective.
 *
 * Yaw from the hip axis is also damped, because the Z component of each hip
 * landmark is a monocular depth guess — a walking stride shifts one hip forward
 * and the other back, producing a phantom 60° yaw that does not exist in the
 * real footage.
 */
function dampTilt(quaternion: THREE.Quaternion): THREE.Quaternion {
  tiltEuler.setFromQuaternion(quaternion, "YXZ");
  tiltEuler.x *= PITCH_DAMPING;
  const yawMag = Math.abs(tiltEuler.y);
  // Smoothly scale yaw damping between frontal stability (0.25) and profile turning (0.92)
  // without binary threshold steps that cause twitching.
  const t = Math.min(1, Math.max(0, (yawMag - 0.22) / 0.35));
  const yawDamp = YAW_DAMPING + (0.92 - YAW_DAMPING) * t;
  tiltEuler.y *= yawDamp;
  tiltEuler.z *= ROLL_DAMPING;
  return quaternion.setFromEuler(tiltEuler);
}

/**
 * Compute an aim-delta quaternion from `rest` to `target`, with two safety nets:
 *
 * 1. **Anti-parallel guard.** When `rest` and `target` are nearly opposite
 *    (`dot < -0.95`), `setFromUnitVectors` picks an arbitrary half-turn axis
 *    that flips the whole bone 180°. Instead, clamp to the maximum allowed
 *    angle so the bone bends as far as it can without flipping.
 *
 * 2. **Optional angle clamp.** If `maxAngle` is given (radians), the rotation
 *    is limited to that amount. This prevents anatomically impossible bends on
 *    noisy spine and neck landmarks.
 */
function safeAimDelta(
  rest: THREE.Vector3,
  target: THREE.Vector3,
  maxAngle?: number,
): THREE.Quaternion {
  const dot = rest.dot(target);

  // Near-antiparallel: the shortest-arc quaternion is unstable.
  if (dot < -0.95) {
    const clamped = rest.clone().negate().lerp(rest, 0.05).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(rest, clamped);
    if (maxAngle !== undefined) return clampQuatAngle(q, maxAngle);
    return q;
  }

  const q = new THREE.Quaternion().setFromUnitVectors(rest, target);
  if (maxAngle !== undefined) return clampQuatAngle(q, maxAngle);
  return q;
}

/** Limit the rotation angle of a quaternion without changing its axis. */
function clampQuatAngle(q: THREE.Quaternion, maxAngle: number): THREE.Quaternion {
  const halfAngle = Math.acos(Math.min(1, Math.abs(q.w)));
  if (halfAngle * 2 <= maxAngle) return q;
  // Slerp toward identity to reduce the angle to the limit.
  const t = 1 - maxAngle / (halfAngle * 2);
  return q.slerp(IDENTITY, t);
}

function torsoQuat(joints: Joints): THREE.Quaternion {
  const hipX = toVector(joints.hipLeft).sub(toVector(joints.hipRight));
  const shX = toVector(joints.shoulderLeft).sub(toVector(joints.shoulderRight));
  const shDepth = Math.abs(shX.z);
  // Continuous smooth transition between forward stability and sideways orientation
  const w = Math.min(1, Math.max(0, (shDepth - 0.08) / 0.14));
  const zMult = 0.25 + 0.75 * w;
  const xRaw = hipX.lerp(shX, 0.6 + 0.4 * w);
  xRaw.z *= zMult;
  const x = xRaw.normalize();
  if (x.lengthSq() < 1e-4) x.set(1, 0, 0);

  const yApprox = aimedDirection(toVector(joints.hips), toVector(joints.chest));
  const z = new THREE.Vector3().crossVectors(x, yApprox);
  if (z.lengthSq() < 1e-8) z.set(0, 0, 1);
  z.normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

function torsoQuatFromShoulders(joints: Joints): THREE.Quaternion {
  const shX = toVector(joints.shoulderLeft).sub(toVector(joints.shoulderRight));
  const shDepth = Math.abs(shX.z);
  const w = Math.min(1, Math.max(0, (shDepth - 0.08) / 0.14));
  const zMult = 0.25 + 0.75 * w;
  const xRaw = shX.clone();
  xRaw.z *= zMult;
  const x = xRaw.normalize();
  if (x.lengthSq() < 1e-4) x.set(1, 0, 0);
  const z = new THREE.Vector3().crossVectors(x, new THREE.Vector3(0, 1, 0));
  if (z.lengthSq() < 1e-8) z.set(0, 0, 1);
  z.normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

function toVector(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.y, v.z);
}

/** Normalised direction from one joint to another, in scene space. */
export function aimedDirection(from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3 {
  return to.clone().sub(from).normalize();
}

/** Direction between two joint names, in scene space. */
export function jointDirection(joints: Joints, from: keyof Joints, to: keyof Joints): THREE.Vector3 {
  return toVector(dir(joints[from], joints[to]));
}
