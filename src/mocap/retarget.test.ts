import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { fitCharacter } from "./character";
import { detectHumanoid } from "./humanoid";
import { L } from "./landmarks";
import { buildPose, dir } from "./pose";
import { HumanoidRig } from "./rig";
import { Retargeter, type PoseTarget } from "./retarget";
import { SLOTS, SLOT_ORDER, slotRestDir, type BoneSlot } from "./skeleton";
import {
  boneDirection,
  buildSkeleton,
  set,
  standingJoints,
  standingPerson,
  worldPosition,
  type SyntheticBone,
} from "./test-helpers";

/**
 * A rigged model as a loader would hand it over: a T-pose (arms out along +X),
 * with clavicles, an extra spine segment and toe bones that are *not* slots,
 * because that is what real files have between the bones we care about.
 */
const T_POSE: SyntheticBone[] = [
  { name: "Root", parent: null, offset: [0, 0, 0] },
  { name: "Hips", parent: "Root", offset: [0, 1.0, 0] },
  { name: "Spine", parent: "Hips", offset: [0, 0.12, 0] },
  { name: "Spine1", parent: "Spine", offset: [0, 0.12, 0] },
  { name: "Spine2", parent: "Spine1", offset: [0, 0.12, 0] },
  { name: "Neck", parent: "Spine2", offset: [0, 0.16, 0] },
  { name: "Head", parent: "Neck", offset: [0, 0.12, 0] },

  { name: "LeftShoulder", parent: "Spine2", offset: [0.05, 0.1, 0] },
  { name: "LeftArm", parent: "LeftShoulder", offset: [0.1, 0, 0] },
  { name: "LeftForeArm", parent: "LeftArm", offset: [0.28, 0, 0] },
  { name: "LeftHand", parent: "LeftForeArm", offset: [0.25, 0, 0] },
  { name: "LeftHandIndex", parent: "LeftHand", offset: [0.1, 0, 0] },

  { name: "RightShoulder", parent: "Spine2", offset: [-0.05, 0.1, 0] },
  { name: "RightArm", parent: "RightShoulder", offset: [-0.1, 0, 0] },
  { name: "RightForeArm", parent: "RightArm", offset: [-0.28, 0, 0] },
  { name: "RightHand", parent: "RightForeArm", offset: [-0.25, 0, 0] },
  { name: "RightHandIndex", parent: "RightHand", offset: [-0.1, 0, 0] },

  { name: "LeftUpLeg", parent: "Hips", offset: [0.09, -0.05, 0] },
  { name: "LeftLeg", parent: "LeftUpLeg", offset: [0, -0.45, 0] },
  { name: "LeftFoot", parent: "LeftLeg", offset: [0, -0.42, 0] },
  { name: "LeftToeBase", parent: "LeftFoot", offset: [0, -0.04, 0.14] },

  { name: "RightUpLeg", parent: "Hips", offset: [-0.09, -0.05, 0] },
  { name: "RightLeg", parent: "RightUpLeg", offset: [0, -0.45, 0] },
  { name: "RightFoot", parent: "RightLeg", offset: [0, -0.42, 0] },
  { name: "RightToeBase", parent: "RightFoot", offset: [0, -0.04, 0.14] },
];

/** Build the T-pose rig the way `loadCharacter` would, and return a target. */
function tPoseTarget(orientation?: THREE.Quaternion): {
  target: PoseTarget;
  root: THREE.Group;
  bones: Record<string, THREE.Object3D>;
  retargeter: Retargeter;
} {
  const { root, bones } = buildSkeleton(T_POSE);
  const skeleton = Object.values(bones);
  const detection = detectHumanoid(skeleton.map((b) => b.name));
  expect(detection.usable).toBe(true);

  if (orientation) {
    // Turn the model *inside* its container, which is the situation a file
    // authored facing away actually presents: the container is at identity.
    bones.Root.quaternion.copy(orientation);
    root.updateWorldMatrix(true, true);
  }

  const fitted = fitCharacter(root, skeleton, detection);
  const retargeter = new Retargeter({
    root,
    bones: fitted.bones,
    restDir: fitted.restDir,
    orientation: fitted.orientation,
  });

  return {
    target: { root, bones: fitted.bones, applyPose: (j) => retargeter.applyPose(j) },
    root,
    bones,
    retargeter,
  };
}

describe("HumanoidRig", () => {
  it("stands with its feet on the floor", () => {
    const rig = new HumanoidRig();
    rig.applyPose(standingJoints());
    const ankle = worldPosition(rig.group, rig.bones.footL);
    expect(ankle.y).toBeGreaterThan(0);
    expect(ankle.y).toBeLessThan(0.12);
    const head = worldPosition(rig.group, rig.bones.head);
    expect(head.y).toBeGreaterThan(1.6);
  });

  it("reproduces its own rest pose when the joints are the rest pose", () => {
    const rig = new HumanoidRig();
    const before = SLOT_ORDER.map((slot) => worldPosition(rig.group, rig.bones[slot]).clone());
    rig.applyPose(standingJoints());

    for (let i = 0; i < SLOT_ORDER.length; i++) {
      const after = worldPosition(rig.group, rig.bones[SLOT_ORDER[i]]);
      // The pose table and the joint model are two descriptions of one skeleton;
      // if they drift apart every character comes out subtly wrong.
      expect(after.distanceTo(before[i]), SLOT_ORDER[i]).toBeLessThan(0.02);
    }
  });

  it("aims every bone along its joint direction", () => {
    const rig = new HumanoidRig();
    const joints = standingJoints();
    // A bent left knee and a raised right arm.
    joints.kneeLeft = { x: 0.2, y: -0.45, z: -0.1 };
    joints.ankleLeft = { x: 0.1, y: -0.9, z: 0.05 };
    joints.elbowRight = { x: -0.5, y: 0.4, z: 0 };
    joints.wristRight = { x: -0.75, y: 0.5, z: 0 };
    rig.applyPose(joints);

    rig.group.updateMatrixWorld(true);
    for (const slot of SLOT_ORDER) {
      const aim = SLOTS[slot].aim;
      if (!aim) continue;
      const expected = dir(joints[aim[0]], joints[aim[1]]);
      const rest = slotRestDir(slot);
      const actual = new THREE.Vector3(rest.x, rest.y, rest.z).applyQuaternion(
        rig.bones[slot].getWorldQuaternion(new THREE.Quaternion()),
      );
      expect(actual.x, `${slot} x`).toBeCloseTo(expected.x, 2);
      expect(actual.y, `${slot} y`).toBeCloseTo(expected.y, 2);
      expect(actual.z, `${slot} z`).toBeCloseTo(expected.z, 2);
    }

    // …and the shin really does point at the video person's ankle.
    const shin = boneDirection(rig.group, rig.bones.shinL, rig.bones.footL);
    expect(shin.y).toBeLessThan(-0.8);
    expect(shin.x).toBeCloseTo(dir(joints.kneeLeft, joints.ankleLeft).x, 2);
    expect(shin.z).toBeCloseTo(dir(joints.kneeLeft, joints.ankleLeft).z, 2);
  });

  it("carries landmarks all the way through buildPose", () => {
    // The whole front of the pipeline, on the built-in mannequin: MediaPipe's
    // normalised points, aspect correction, hip-centred joints, then bones.
    const rig = new HumanoidRig();
    const lm = standingPerson();
    set(lm, L.LEFT_KNEE, 0.545, 0.62);
    const { joints } = buildPose(lm, 16 / 9, 2);
    rig.applyPose(joints);

    const expected = dir(joints.kneeLeft, joints.ankleLeft);
    const actual = boneDirection(rig.group, rig.bones.shinL, rig.bones.footL);
    expect(actual.x).toBeCloseTo(expected.x, 2);
    expect(actual.y).toBeCloseTo(expected.y, 2);
    expect(actual.z).toBeCloseTo(expected.z, 2);
  });

  it("is idempotent: posing twice does not drift", () => {
    const rig = new HumanoidRig();
    const joints = standingJoints();
    joints.kneeRight = { x: -0.25, y: -0.4, z: 0.1 };
    rig.applyPose(joints);
    const first = worldPosition(rig.group, rig.bones.footR).clone();
    for (let i = 0; i < 5; i++) rig.applyPose(joints);
    expect(worldPosition(rig.group, rig.bones.footR).distanceTo(first)).toBeLessThan(1e-6);
  });
});

describe("Retargeter on a loaded skeleton", () => {
  it("brings a T-pose model's arms down when the person's arms hang", () => {
    const { target, root, bones } = tPoseTarget();
    expect(boneDirection(root, bones.LeftArm, bones.LeftForeArm).x).toBeCloseTo(1, 5);

    target.applyPose(standingJoints());

    const leftArm = boneDirection(root, bones.LeftArm, bones.LeftForeArm);
    const rightArm = boneDirection(root, bones.RightArm, bones.RightForeArm);
    expect(leftArm.y).toBeCloseTo(-1, 2);
    expect(rightArm.y).toBeCloseTo(-1, 2);
    // The shoulders are still a shoulder-width apart, so the arms have not
    // collapsed into the body.
    const spread = worldPosition(root, bones.LeftArm).x - worldPosition(root, bones.RightArm).x;
    expect(spread).toBeGreaterThan(0.1);
  });

  it("drives the legs and feet through the unmapped toe and clavicle bones", () => {
    const { target, root, bones } = tPoseTarget();
    const joints = standingJoints();
    joints.kneeLeft = { x: 0.3, y: -0.42, z: -0.15 };
    joints.ankleLeft = { x: 0.15, y: -0.86, z: 0.1 };
    target.applyPose(joints);

    const expected = dir(joints.kneeLeft, joints.ankleLeft);
    const actual = boneDirection(root, bones.LeftLeg, bones.LeftFoot);
    expect(actual.x).toBeCloseTo(expected.x, 2);
    expect(actual.y).toBeCloseTo(expected.y, 2);
    expect(actual.z).toBeCloseTo(expected.z, 2);
  });

  it("leaves slots with no joint pair on their bind rotation", () => {
    const { target, root, bones } = tPoseTarget();
    const before = bones.LeftHand.quaternion.clone();
    target.applyPose(standingJoints());
    expect(bones.LeftHand.quaternion.angleTo(before)).toBeLessThan(1e-6);
    // The hand still rides the forearm, so it moved in the world.
    expect(boneDirection(root, bones.LeftForeArm, bones.LeftHand).y).toBeCloseTo(-1, 2);
  });

  it("faces the camera even when the model was authored facing away", () => {
    // Rotated 180° about Y: the file's "left" is the scene's right.
    const away = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    const { root, bones, retargeter } = tPoseTarget(away);

    // What a model says about itself is not to be trusted: the measured
    // orientation has to be roughly 180° away from the file's own.
    const orientation = fitCharacter(root, Object.values(bones), detectHumanoid(Object.keys(bones))).orientation;
    expect(Math.abs(orientation.angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)))).toBeLessThan(0.35);

    const placed = new THREE.Group();
    placed.add(root);
    placed.quaternion.copy(orientation);

    retargeter.applyPose(standingJoints());

    // The measured orientation is what the app bolts onto the container, so the
    // final, scene-space direction is what has to match the joints.
    placed.updateMatrixWorld(true);
    const inScene = (from: THREE.Object3D, to: THREE.Object3D) =>
      worldPosition(placed, to).sub(worldPosition(placed, from)).normalize();

    const leftArm = inScene(bones.LeftArm, bones.LeftForeArm);
    expect(leftArm.y).toBeCloseTo(-1, 2);
    const leftLeg = inScene(bones.LeftUpLeg, bones.LeftLeg);
    expect(leftLeg.y).toBeCloseTo(-1, 2);
  });

  // A model authored facing away, and one authored sideways. The second is not
  // redundant: a half turn is its own inverse, so anything that cancels a 180°
  // rotation by accident still looks right.
  for (const [label, angle] of [
    ["facing the camera", 0],
    ["turned around", Math.PI],
    ["turned sideways", Math.PI / 2],
  ] as const) {
    it(`follows the video's joints when the model was ${label} inside its container`, () => {
      // `loadCharacter` bolts the measured orientation onto the *container* and
      // puts the file's own scene inside it, so the container is not at identity
      // whenever a model was authored facing away. Everything the retargeter
      // solves is expressed relative to that container, which makes this the
      // arrangement where a frame mix-up hides — and it hides well: a model that
      // already faces the camera leaves the container at identity, and an error
      // that is one turn about Y leaves every arm and leg pointing straight
      // down, which is all the older checks here ever asked of them.
      const authored = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle);
      const { root, bones } = buildSkeleton(T_POSE);
      bones.Root.quaternion.copy(authored);
      root.updateWorldMatrix(true, true);

      const skeleton = Object.values(bones);
      const detection = detectHumanoid(skeleton.map((b) => b.name));
      const fitted = fitCharacter(root, skeleton, detection);
      // The container is turned by the *inverse* of what the file is turned by,
      // so the finished character faces the camera.
      const net = fitted.orientation.clone().multiply(authored);
      expect(net.angleTo(new THREE.Quaternion())).toBeLessThan(0.35);

      const container = new THREE.Group();
      container.add(root);
      container.quaternion.copy(fitted.orientation);

      const retargeter = new Retargeter({
        root: container,
        bones: fitted.bones,
        restDir: fitted.restDir,
        orientation: fitted.orientation,
      });

      const joints = standingJoints();
      joints.kneeLeft = { x: 0.25, y: -0.42, z: -0.12 };
      joints.ankleLeft = { x: 0.32, y: -0.85, z: 0.14 };
      retargeter.applyPose(joints);
      container.updateMatrixWorld(true);

      const angleTo = (v: THREE.Vector3, want: { x: number; y: number; z: number }) => {
        const dot = v.x * want.x + v.y * want.y + v.z * want.z;
        return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      };

      // Two things have to agree with the video, both read in scene space: where
      // the bone actually points (off the model, so it cannot be talked into
      // anything), and `directionOf`, which is what the end-to-end check
      // measures through.
      for (const [name, slot] of Object.entries(SLOTS)) {
        if (!slot.aim) continue;
        const bone = fitted.bones[name as BoneSlot];
        const child = bone?.children.find((c) => c.name);
        expect(child, `${name} has no child to point at`).toBeTruthy();

        const want = dir(joints[slot.aim[0]], joints[slot.aim[1]]);
        const geometric = boneDirection(container, bone!, child!);
        expect(angleTo(geometric, want), `${name} bone`).toBeLessThan(3);

        const reported = retargeter.directionOf(name as BoneSlot);
        expect(reported, `${name} reported`).not.toBeNull();
        expect(angleTo(reported!, want), `${name} directionOf`).toBeLessThan(3);
      }
    });
  }

  it("works on a model with nothing but a pelvis and legs", () => {
    const minimal: SyntheticBone[] = [
      { name: "Hips", parent: null, offset: [0, 1, 0] },
      { name: "LeftUpLeg", parent: "Hips", offset: [0.09, -0.05, 0] },
      { name: "LeftLeg", parent: "LeftUpLeg", offset: [0, -0.45, 0] },
      { name: "RightUpLeg", parent: "Hips", offset: [-0.09, -0.05, 0] },
      { name: "RightLeg", parent: "RightUpLeg", offset: [0, -0.45, 0] },
    ];
    const { root, bones } = buildSkeleton(minimal);
    const detection = detectHumanoid(Object.keys(bones));
    expect(detection.usable).toBe(true);

    const fitted = fitCharacter(root, Object.values(bones), detection);
    const retargeter = new Retargeter({ root, bones: fitted.bones, restDir: fitted.restDir });
    expect(retargeter.slots).toEqual(["hips", "thighL", "shinL", "thighR", "shinR"]);

    // The shins have no child bone, so their rest direction is borrowed from
    // the thigh link — which points down. The old fallback (the bone's own +Y)
    // would have rolled them 180° out of the leg.
    expect(fitted.restDir.shinL!.y).toBeLessThan(-0.9);
    expect(fitted.restDir.shinR!.y).toBeLessThan(-0.9);

    const joints = standingJoints();
    const before = worldPosition(root, bones.LeftLeg).clone();
    joints.kneeLeft = { x: 0.4, y: -0.4, z: 0 };
    joints.ankleLeft = { x: 0.5, y: -0.85, z: 0.2 };
    retargeter.applyPose(joints);

    // The thigh still tracks the person's knee→ankle line even with no feet.
    const expected = dir(joints.hipLeft, joints.kneeLeft);
    const thigh = boneDirection(root, bones.LeftUpLeg, bones.LeftLeg);
    expect(thigh.x).toBeCloseTo(expected.x, 2);
    expect(thigh.y).toBeCloseTo(expected.y, 2);
    expect(worldPosition(root, bones.LeftLeg).distanceTo(before)).toBeGreaterThan(0.1);
  });

  it("refuses a skeleton with no pelvis", () => {
    const { root, bones } = buildSkeleton([
      { name: "Bone", parent: null, offset: [0, 1, 0] },
      { name: "Bone1", parent: "Bone", offset: [0, 0.2, 0] },
    ]);
    expect(() => new Retargeter({ root, bones: { hips: bones.Bone1 } as Partial<Record<BoneSlot, THREE.Object3D>> })).not.toThrow();
    expect(() =>
      new Retargeter({ root, bones: {} as Partial<Record<BoneSlot, THREE.Object3D>> }),
    ).toThrow(/hips/);
  });

  it("damps phantom yaw and limits neck rotation on walking strides", () => {
    const { retargeter, bones } = tPoseTarget();
    const walkJoints = standingJoints();
    // One leg forward, one leg back with noisy depth
    walkJoints.head = { x: 0.05, y: 0.85, z: -0.1 };
    walkJoints.hipLeft = { x: 0.1, y: 0, z: -0.2 };
    walkJoints.kneeLeft = { x: 0.1, y: -0.4, z: -0.2 };
    walkJoints.hipRight = { x: -0.1, y: 0, z: 0.2 };
    walkJoints.kneeRight = { x: -0.1, y: -0.4, z: 0.3 };
    retargeter.applyPose(walkJoints);

    const hipsEuler = new THREE.Euler().setFromQuaternion(bones.Hips.quaternion);
    const neckEuler = new THREE.Euler().setFromQuaternion(bones.Neck.quaternion);

    // Phantom hip yaw from monocular Z depth should be damped to <= 30 deg (previously was 63 deg)
    const hipsYawDeg = Math.abs(hipsEuler.y * 180 / Math.PI);
    expect(hipsYawDeg).toBeLessThanOrEqual(30);

    // Neck should not twist off shoulders
    const neckAngle = Math.abs(neckEuler.y * 180 / Math.PI);
    expect(neckAngle).toBeLessThan(15);
  });

  it("rotates body orientation when subject turns sideways for a profile stance or side walk", () => {
    const { retargeter, bones } = tPoseTarget();
    const sideJoints = standingJoints();
    // Shoulder axis points along Z (profile view: left shoulder forward, right shoulder back)
    sideJoints.shoulderLeft = { x: 0.05, y: 0.45, z: 0.22 };
    sideJoints.shoulderRight = { x: -0.05, y: 0.45, z: -0.22 };
    sideJoints.hipLeft = { x: 0.05, y: 0, z: 0.15 };
    sideJoints.hipRight = { x: -0.05, y: 0, z: -0.15 };
    retargeter.applyPose(sideJoints);

    const hipsEuler = new THREE.Euler().setFromQuaternion(bones.Hips.quaternion);
    const hipsYawDeg = Math.abs(hipsEuler.y * 180 / Math.PI);
    // Real profile turns / side walks should rotate significantly (at least 50 deg)
    expect(hipsYawDeg).toBeGreaterThanOrEqual(50);
  });

  it("allows deep squats and knee flexion past 90 degrees", () => {
    const rig = new HumanoidRig();
    const squatJoints = standingJoints();
    // Hips drop, thighs rotate forward and shins fold backward into deep squat
    squatJoints.hips = { x: 0, y: -0.3, z: 0 };
    squatJoints.hipLeft = { x: 0.12, y: -0.3, z: 0 };
    squatJoints.kneeLeft = { x: 0.15, y: -0.28, z: 0.35 }; // Thigh horizontal/pointing forward
    squatJoints.ankleLeft = { x: 0.15, y: -0.65, z: 0.05 }; // Shin angled back under body
    rig.applyPose(squatJoints);

    rig.group.updateMatrixWorld(true);
    // Thigh should angle forward significantly
    const thighDir = boneDirection(rig.group, rig.bones.thighL, rig.bones.shinL);
    expect(thighDir.z).toBeGreaterThan(0.4);
  });
});
