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
 * Shared seated / half-body check so Mocap grounding and Retargeter leg-hold
 * always agree on whether the lower body is visible. Prevents leg popping and
 * vertical bounce when sitting at a desk or in a bust-shot webcam frame.
 */
export function isLowerBodyVisible(visibility?: JointVisibility): boolean {
  if (!visibility) return true;
  const mean =
    (visibility.kneeLeft + visibility.kneeRight + visibility.ankleLeft + visibility.ankleRight) / 4;
  const strongKnee = visibility.kneeLeft > 0.45 && visibility.kneeRight > 0.45;
  return mean >= 0.25 || strongKnee;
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
  private readonly restHint = {} as Record<BoneSlot, THREE.Vector3>;
  private readonly bindWorldQuat = {} as Record<BoneSlot, THREE.Quaternion>;
  private readonly localQuat = {} as Record<BoneSlot, THREE.Quaternion>;
  private readonly staticChain = {} as Record<BoneSlot, THREE.Quaternion>;
  private readonly directParent = {} as Record<BoneSlot, BoneSlot | null>;
  private readonly orientation: THREE.Quaternion;
  /** Last aim delta per bone, so a limb passing straight overhead keeps one twist. */
  private readonly prevDelta: Partial<Record<BoneSlot, THREE.Quaternion>> = {};
  /** Smoothed torso orientation of the previous frame. */
  private prevTorso: THREE.Quaternion | null = null;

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

      // Rest hint (twist reference axis) in the container's frame. Combined with
      // restDir, this builds a deterministic orthonormal frame so limbs bend
      // around their anatomical hinge instead of picking an arbitrary roll.
      const hintRef =
        slot === "thighL" || slot === "thighR" || slot === "shinL" || slot === "shinR"
          ? new THREE.Vector3(1, 0, 0)
          : new THREE.Vector3(0, 0, 1);
      const localHint = hintRef.clone().applyQuaternion(this.orientation.clone().invert());
      const projected = localHint
        .sub(this.restDir[slot].clone().multiplyScalar(localHint.dot(this.restDir[slot])));
      this.restHint[slot] =
        projected.lengthSq() > 1e-6
          ? projected.normalize()
          : new THREE.Vector3(0, 1, 0)
              .cross(this.restDir[slot])
              .normalize();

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
      delete this.prevDelta[slot];
    }
    this.prevTorso = null;
  }

  applyPose(joints: Joints, visibility?: JointVisibility): void {
    const qRootInv = this.orientation.clone().invert();
    const worldQuat = {} as Record<BoneSlot, THREE.Quaternion>;

    // Half-body / seated detection using shared helper so legs and grounding agree.
    const hasLegs = isLowerBodyVisible(visibility);

    const hipsReliable = visibility
      ? visibility.hipLeft > 0.20 || visibility.hipRight > 0.20
      : true;

    // When sitting down, hips may be below desk level; derive torso orientation from shoulders
    const rawTorso = hipsReliable ? torsoQuat(joints) : torsoQuatFromShoulders(joints);
    const torso = qRootInv.clone().multiply(rawTorso).multiply(this.orientation);
    // A light low-pass keeps the shoulders from breathing in and out with the
    // depth noise, without adding visible lag to a real turn.
    if (this.prevTorso) torso.slerp(this.prevTorso, TORSO_SMOOTH);
    this.prevTorso = torso.clone();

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

      const aim = SLOTS[slot].aim;
      // Hands stay neutrally aligned with the forearm (finger landmarks are too
      // noisy to be a wrist, and the forearm already carries them).
      if (!aim) {
        this.bones[slot].quaternion.copy(this.localQuat[slot]);
        worldQuat[slot] = parent.clone().multiply(this.localQuat[slot]);
        continue;
      }

      // Copy the joint line exactly. A hinge twist is applied only while the
      // limb is actually bent; a straight limb keeps the twist it had, so the
      // mesh does not roll when an arm passes through straight overhead.
      const world = jointDirection(joints, aim[0], aim[1]).applyQuaternion(qRootInv);
      const hinge = computeHingeHint(slot, joints, qRootInv);
      const delta = solveAim(
        this.restDir[slot],
        this.restHint[slot],
        world,
        hinge,
        this.prevDelta[slot],
        liftAxis(slot),
      );
      this.prevDelta[slot] = delta.clone();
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

/**
 * Axis a straight limb should swing through on the first frame, before there
 * is a previous rotation to continue. Arms abduct (jumping jacks); legs flex
 * forward (squats, kicks).
 */
function liftAxis(slot: BoneSlot): THREE.Vector3 {
  if (slot === "shoulderR" || slot === "forearmR") return new THREE.Vector3(0, 0, -1);
  if (slot === "shoulderL" || slot === "forearmL") return new THREE.Vector3(0, 0, 1);
  if (slot.startsWith("thigh") || slot.startsWith("shin") || slot.startsWith("foot")) {
    return new THREE.Vector3(-1, 0, 0);
  }
  return new THREE.Vector3(-1, 0, 0);
}

/**
 * Aim `restDir` at `targetDir` and, when the limb is bent, roll around that
 * axis so the bind hinge lines up with the elbow or knee. A straight limb
 * keeps the previous roll: `setFromUnitVectors` has no unique axis at 180°,
 * and picking a new one is the spin that shows up at the top of a jack.
 */
function solveAim(
  restDir: THREE.Vector3,
  restHint: THREE.Vector3,
  targetDir: THREE.Vector3,
  hinge: { normal: THREE.Vector3; weight: number } | null,
  prev: THREE.Quaternion | undefined,
  fallbackAxis: THREE.Vector3,
): THREE.Quaternion {
  const swing = stableSwing(restDir, targetDir, prev, fallbackAxis);
  let delta = swing;

  if (hinge && hinge.weight > 0.001) {
    const twisted = twistToHint(restDir, restHint, targetDir, hinge.normal, swing);
    if (twisted) {
      delta = hinge.weight >= 0.999 ? twisted : swing.clone().slerp(twisted, hinge.weight);
    }
  }

  // A quaternion and its negation are the same rotation; keep the sign that
  // continues the previous frame so the interpolated path never takes the long way.
  if (prev && delta.dot(prev) < 0) {
    delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
  }
  return delta;
}

/** Shortest swing from `rest` to `target`, continued through the antiparallel point. */
function stableSwing(
  rest: THREE.Vector3,
  target: THREE.Vector3,
  prev: THREE.Quaternion | undefined,
  fallbackAxis: THREE.Vector3,
): THREE.Quaternion {
  const dot = Math.max(-1, Math.min(1, rest.dot(target)));
  if (dot > 0.999999) return new THREE.Quaternion();
  if (dot > -0.9995) return new THREE.Quaternion().setFromUnitVectors(rest, target);

  const axis = new THREE.Vector3();
  if (prev) {
    axis.set(prev.x, prev.y, prev.z);
    axis.addScaledVector(rest, -axis.dot(rest));
  }
  if (axis.lengthSq() < 1e-8) {
    axis.copy(fallbackAxis);
    axis.addScaledVector(rest, -axis.dot(rest));
  }
  if (axis.lengthSq() < 1e-8) axis.set(1, 0, 0).cross(rest);
  axis.normalize();
  return new THREE.Quaternion().setFromAxisAngle(axis, Math.PI);
}

/**
 * Swing, then roll around the bone so `restHint` lands on `hinge`. Returns
 * null when the hinge is parallel to the bone and there is nothing to roll to.
 * Rotation order is twist-in-target-space times swing: `twist * swing`.
 */
function twistToHint(
  restDir: THREE.Vector3,
  restHint: THREE.Vector3,
  targetDir: THREE.Vector3,
  hinge: THREE.Vector3,
  swing: THREE.Quaternion,
): THREE.Quaternion | null {
  const rh = restHint.clone().addScaledVector(restDir, -restHint.dot(restDir));
  if (rh.lengthSq() < 1e-6) return null;
  rh.normalize();

  const carried = rh.applyQuaternion(swing);
  const th = hinge.clone().addScaledVector(targetDir, -hinge.dot(targetDir));
  if (th.lengthSq() < 1e-6) return null;
  th.normalize();
  if (carried.dot(th) < 0) th.negate();

  const twist = new THREE.Quaternion().setFromUnitVectors(carried, th);
  return twist.multiply(swing);
}

/**
 * Bend-plane normal for a limb, plus how much to trust it. Weight is 0 when
 * the limb is straight (the plane is noise) and 1 once it is clearly bent.
 */
function computeHingeHint(
  slot: BoneSlot,
  joints: Joints,
  qRootInv: THREE.Quaternion,
): { normal: THREE.Vector3; weight: number } | null {
  const hipAxis = toVector(joints.hipLeft).sub(toVector(joints.hipRight));
  if (slot === "thighL" || slot === "thighR" || slot === "shinL" || slot === "shinR") {
    const isLeft = slot.endsWith("L");
    const upper = jointDirection(
      joints,
      isLeft ? "hipLeft" : "hipRight",
      isLeft ? "kneeLeft" : "kneeRight",
    );
    const lower = jointDirection(
      joints,
      isLeft ? "kneeLeft" : "kneeRight",
      isLeft ? "ankleLeft" : "ankleRight",
    );
    // Cross product length is sin(bend angle): 0 when straight, 1 at 90°.
    // Ramp the trust in the bend plane from 0 (straight, plane is noise) to 1.
    const normal = new THREE.Vector3().crossVectors(upper, lower);
    const bend = normal.length();
    const weight = Math.min(1, Math.max(0, (bend - 0.08) / 0.34));
    if (bend > 1e-4) {
      normal.normalize();
      if (normal.dot(hipAxis) < 0) normal.negate();
      return { normal: normal.applyQuaternion(qRootInv), weight };
    }
  }

  // Arms: keep upper arm and forearm aligned to the elbow bend plane so
  // raised/forward arms (squats, jumping jacks) don't roll awkwardly.
  if (slot === "shoulderL" || slot === "shoulderR" || slot === "forearmL" || slot === "forearmR") {
    const isLeft = slot.endsWith("L");
    const upper = jointDirection(
      joints,
      isLeft ? "shoulderLeft" : "shoulderRight",
      isLeft ? "elbowLeft" : "elbowRight",
    );
    const lower = jointDirection(
      joints,
      isLeft ? "elbowLeft" : "elbowRight",
      isLeft ? "wristLeft" : "wristRight",
    );
    const normal = new THREE.Vector3().crossVectors(upper, lower);
    const bend = normal.length();
    const weight = Math.min(1, Math.max(0, (bend - 0.08) / 0.34));
    if (bend > 1e-4) {
      normal.normalize();
      const torsoUp = jointDirection(joints, "hips", "chest");
      if (normal.dot(torsoUp) < 0) normal.negate();
      return { normal: normal.applyQuaternion(qRootInv), weight };
    }
  }

  return null;
}

/**
 * How much narrower than the body model a shoulder or hip line may look before
 * it counts as a real turn. Raising the arms forward, clasping the hands or
 * hunching in a squat pulls the 2D shoulder points inward by about a quarter,
 * which monocular depth turns into a phantom 40° body yaw. A genuine profile
 * turn shrinks the line to a fraction of its width, far past this tolerance.
 */
const SPAN_TOLERANCE = 1.3;

/** Frame-to-frame blend for the torso orientation (1 = no smoothing). */
const TORSO_SMOOTH = 0.55;

/**
 * Yaw of a left–right joint axis that survives the width tolerance: only the
 * shortening that cannot be explained by landmarks a little too narrow is
 * believed. Returns null when the axis has no sideways component at all.
 */
function trustedYaw(axis: THREE.Vector3): number | null {
  if (Math.hypot(axis.x, axis.z) < 1e-4) return null;
  const raw = Math.atan2(-axis.z, axis.x);
  const narrowed = Math.min(1, Math.abs(Math.cos(raw)) * SPAN_TOLERANCE);
  const yaw = Math.acos(narrowed);
  return raw < 0 ? -yaw : yaw;
}

/**
 * Torso frame from the fitted skeleton: the shoulder and hip lines give the
 * heading (within the tolerance above), the shoulder line's tilt in the picture
 * gives the roll, and the hips-to-chest line gives up. So a turned body turns
 * the character with it, while a frontal body stays frontal even when the arms
 * are held in front.
 */
function torsoQuat(joints: Joints): THREE.Quaternion {
  const shX = toVector(joints.shoulderLeft).sub(toVector(joints.shoulderRight));
  const hipX = toVector(joints.hipLeft).sub(toVector(joints.hipRight));
  const xRaw = shX.lengthSq() > 1e-6 ? shX : hipX;
  if (xRaw.lengthSq() < 1e-8) {
    return new THREE.Quaternion();
  }
  const roll = Math.atan2(xRaw.y, Math.hypot(xRaw.x, xRaw.z));
  const yawSh = trustedYaw(shX);
  const yawHip = trustedYaw(hipX);
  const yaw =
    yawSh !== null && yawHip !== null ? yawSh * 0.65 + yawHip * 0.35 : (yawSh ?? yawHip ?? 0);
  const x = new THREE.Vector3(
    Math.cos(yaw) * Math.cos(roll),
    Math.sin(roll),
    -Math.sin(yaw) * Math.cos(roll),
  );

  const yApprox = aimedDirection(toVector(joints.hips), toVector(joints.chest));
  const z = new THREE.Vector3().crossVectors(x, yApprox);
  if (z.lengthSq() < 1e-8) z.set(0, 0, 1);
  z.normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

function torsoQuatFromShoulders(joints: Joints): THREE.Quaternion {
  const shX = toVector(joints.shoulderLeft).sub(toVector(joints.shoulderRight));
  if (shX.lengthSq() < 1e-8) return new THREE.Quaternion();
  const roll = Math.atan2(shX.y, Math.hypot(shX.x, shX.z));
  const yaw = trustedYaw(shX) ?? 0;
  const x = new THREE.Vector3(
    Math.cos(yaw) * Math.cos(roll),
    Math.sin(roll),
    -Math.sin(yaw) * Math.cos(roll),
  );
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
