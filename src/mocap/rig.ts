import * as THREE from "three";
import type { Joints, JointVisibility } from "./pose";
import { Retargeter, type PoseTarget } from "./retarget";
import { HIP_HEIGHT, SLOTS, SLOT_ORDER, slotRestDir, type BoneSlot } from "./skeleton";

const COLORS = {
  torso: 0x5b8cff,
  limb: 0x93a4c6,
  skin: 0xf1c7a0,
  foot: 0x39435a,
} as const;

/**
 * Skelo's built-in character: a plain mannequin built in code, so the app is
 * useful before anyone has found a `.glb`. It fills all 16 slots and is driven
 * by the same retargeter as a loaded model.
 */
export class HumanoidRig implements PoseTarget {
  readonly group = new THREE.Group();
  readonly bones = {} as Record<BoneSlot, THREE.Object3D>;
  private readonly retargeter: Retargeter;
  private readonly disposables: Array<{ dispose(): void }> = [];

  constructor() {
    const material = {
      torso: this.material(COLORS.torso),
      limb: this.material(COLORS.limb),
      skin: this.material(COLORS.skin),
      foot: this.material(COLORS.foot),
    };

    for (const slot of SLOT_ORDER) {
      const spec = SLOTS[slot];
      const bone = new THREE.Object3D();
      bone.name = slot;
      if (spec.parent) {
        const parent = SLOTS[spec.parent].rest;
        bone.position.set(spec.rest[0] - parent[0], spec.rest[1] - parent[1], spec.rest[2] - parent[2]);
        this.bones[spec.parent].add(bone);
      } else {
        bone.position.set(spec.rest[0], spec.rest[1], spec.rest[2]);
        this.group.add(bone);
      }
      this.bones[slot] = bone;
    }

    // Pelvis and torso: chest runs hips → chest, so the box hangs off it.
    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.2), material.torso);
    pelvis.position.set(0, -0.03, 0);
    this.bones.hips.add(pelvis);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.55, 0.22), material.torso);
    torso.position.set(0, 0.275, 0);
    this.bones.chest.add(torso);

    const neck = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.13, 6, 12), material.skin);
    neck.position.set(0, 0.115, 0);
    this.bones.neck.add(neck);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 20, 16), material.skin);
    head.position.set(0, 0.07, 0);
    this.bones.head.add(head);

    for (const slot of ["shoulderL", "forearmL", "shoulderR", "forearmR", "thighL", "shinL", "thighR", "shinR"] as const) {
      const radius = slot.startsWith("thigh") ? 0.075 : slot.startsWith("shin") ? 0.06 : slot.startsWith("forearm") ? 0.045 : 0.055;
      this.limb(slot, material.limb, radius);
    }

    for (const slot of ["handL", "handR"] as const) {
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), material.skin);
      hand.position.set(0, -0.02, 0);
      this.bones[slot].add(hand);
    }
    for (const slot of ["footL", "footR"] as const) {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.06, 0.24), material.foot);
      foot.position.set(0, -0.03, 0.08);
      this.bones[slot].add(foot);
    }

    this.group.position.set(0, HIP_HEIGHT, 0);

    const restDir = {} as Record<BoneSlot, { x: number; y: number; z: number }>;
    for (const slot of SLOT_ORDER) restDir[slot] = slotRestDir(slot);
    this.retargeter = new Retargeter({ root: this.group, bones: this.bones, restDir });
  }

  get root(): THREE.Object3D {
    return this.group;
  }

  applyPose(joints: Joints, visibility?: JointVisibility): void {
    this.retargeter.applyPose(joints, visibility);
  }

  rest(): void {
    this.retargeter.rest();
  }

  directionOf(slot: BoneSlot): THREE.Vector3 | null {
    return this.retargeter.directionOf(slot);
  }

  private material(color: number): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.05 });
    this.disposables.push(m);
    return m;
  }

  /** A capsule spanning a bone's rest position to its tip. */
  private limb(slot: BoneSlot, material: THREE.MeshStandardMaterial, radius: number): void {
    const spec = SLOTS[slot];
    const from = new THREE.Vector3(...spec.rest);
    const to = new THREE.Vector3(spec.tip[0], spec.tip[1], spec.tip[2]);
    const vec = to.clone().sub(from);
    const len = vec.length();
    const geo = new THREE.CapsuleGeometry(radius, Math.max(0.01, len - 2 * radius), 6, 10);
    this.disposables.push(geo);
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.copy(from.clone().add(to).multiplyScalar(0.5)).sub(from);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vec.clone().normalize());
    this.bones[slot].add(mesh);
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}
