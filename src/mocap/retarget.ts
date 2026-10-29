import * as THREE from "three";
import type { Vec3 } from "./filter";
import { dir, type Joints } from "./pose";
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
  applyPose(joints: Joints): void;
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

  applyPose(joints: Joints): void {
    const qRootInv = this.orientation.clone().invert();
    const worldQuat = {} as Record<BoneSlot, THREE.Quaternion>;

    // The root is not aimed at a joint direction: it takes the *torso* frame,
    // built from the hip axis and the hips→chest axis. That is what makes the
    // whole body lean and twist with the person in the video.
    const torso = qRootInv.clone().multiply(torsoQuat(joints)).multiply(this.orientation);
    const hipsDesired = torso.multiply(this.bindWorldQuat.hips);
    this.bones.hips.quaternion.copy(this.parentFrame("hips", worldQuat).invert().multiply(hipsDesired));
    worldQuat.hips = hipsDesired;

    for (const slot of this.present) {
      if (slot === "hips") continue;

      const parent = this.parentFrame(slot, worldQuat);
      const aim = SLOTS[slot].aim;

      if (!aim) {
        // Hands and heads: no joint pair can orient them, so they ride the parent.
        this.bones[slot].quaternion.copy(this.localQuat[slot]);
        worldQuat[slot] = parent.clone().multiply(this.localQuat[slot]);
        continue;
      }

      const world = jointDirection(joints, aim[0], aim[1]).applyQuaternion(qRootInv);
      const delta = new THREE.Quaternion().setFromUnitVectors(this.restDir[slot], world);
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

function torsoQuat(joints: Joints): THREE.Quaternion {
  const x = aimedDirection(toVector(joints.hipRight), toVector(joints.hipLeft));
  const yApprox = aimedDirection(toVector(joints.hips), toVector(joints.chest));
  const z = new THREE.Vector3().crossVectors(x, yApprox);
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
