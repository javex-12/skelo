import { describe, expect, it } from "vitest";
import { classifyBone, detectHumanoid, tokenize } from "./humanoid";
import { BONE_SLOTS, type BoneSlot } from "./skeleton";

/**
 * Real bone lists, copied from actual files rather than invented, because the
 * whole point of this module is that name schemes disagree with each other.
 */

/** three.js `Xbot.glb` — a Mixamo rig. Names arrive with the colon stripped by GLTFLoader. */
const MIXAMO_BODY = [
  "mixamorigHips",
  "mixamorigSpine",
  "mixamorigSpine1",
  "mixamorigSpine2",
  "mixamorigNeck",
  "mixamorigHead",
  "mixamorigHeadTop_End",
  "mixamorigLeftEye",
  "mixamorigRightEye",
  "mixamorigLeftShoulder",
  "mixamorigLeftArm",
  "mixamorigLeftForeArm",
  "mixamorigLeftHand",
  "mixamorigLeftHandThumb1",
  "mixamorigLeftHandIndex1",
  "mixamorigLeftHandPinky1",
  "mixamorigRightShoulder",
  "mixamorigRightArm",
  "mixamorigRightForeArm",
  "mixamorigRightHand",
  "mixamorigRightHandThumb1",
  "mixamorigLeftUpLeg",
  "mixamorigLeftLeg",
  "mixamorigLeftFoot",
  "mixamorigLeftToeBase",
  "mixamorigLeftToe_End",
  "mixamorigRightUpLeg",
  "mixamorigRightLeg",
  "mixamorigRightFoot",
  "mixamorigRightToeBase",
  "mixamorigRightToe_End",
];

/** three.js `RobotExpressive.glb` — FBX2glTF, dot-suffixed sides, palm bones. */
const ROBOT_BODY = [
  "Bone",
  "Body",
  "Hips",
  "Abdomen",
  "Torso",
  "Neck",
  "Head",
  "Shoulder.L",
  "UpperArm.L",
  "LowerArm.L",
  "Palm1.L",
  "Palm2.L",
  "Palm3.L",
  "Middle1.L",
  "Shoulder.R",
  "UpperArm.R",
  "LowerArm.R",
  "Palm1.R",
  "UpperLeg.L",
  "LowerLeg.L",
  "Foot.L",
  "PoleTarget.L",
  "UpperLeg.R",
  "LowerLeg.R",
  "Foot.R",
  "PoleTarget.R",
];

/** Ready Player Me avatar, as delivered by their glTF export. */
const RPM_BODY = [
  "Hips",
  "Spine",
  "Spine1",
  "Spine2",
  "Neck",
  "Head",
  "HeadTop_End",
  "LeftEye",
  "RightEye",
  "LeftShoulder",
  "LeftArm",
  "LeftForeArm",
  "LeftHand",
  "LeftUpLeg",
  "LeftLeg",
  "LeftFoot",
  "LeftToeBase",
  "RightShoulder",
  "RightArm",
  "RightForeArm",
  "RightHand",
  "RightUpLeg",
  "RightLeg",
  "RightFoot",
  "RightToeBase",
];

/** VRM 1.0 humanoid bones. */
const VRM_BODY = [
  "J_Bip_C_Hips",
  "J_Bip_C_Spine",
  "J_Bip_C_Chest",
  "J_Bip_C_UpperChest",
  "J_Bip_C_Neck",
  "J_Bip_C_Head",
  "J_Bip_L_Shoulder",
  "J_Bip_L_UpperArm",
  "J_Bip_L_LowerArm",
  "J_Bip_L_Hand",
  "J_Bip_R_Shoulder",
  "J_Bip_R_UpperArm",
  "J_Bip_R_LowerArm",
  "J_Bip_R_Hand",
  "J_Bip_L_UpperLeg",
  "J_Bip_L_LowerLeg",
  "J_Bip_L_Foot",
  "J_Bip_L_ToeBase",
  "J_Bip_R_UpperLeg",
  "J_Bip_R_LowerLeg",
  "J_Bip_R_Foot",
];

/** Unreal Engine mannequin skeleton. */
const UE_BODY = [
  "root",
  "pelvis",
  "spine_01",
  "spine_02",
  "spine_03",
  "neck_01",
  "head",
  "clavicle_l",
  "upperarm_l",
  "lowerarm_l",
  "hand_l",
  "clavicle_r",
  "upperarm_r",
  "lowerarm_r",
  "hand_r",
  "thigh_l",
  "calf_l",
  "foot_l",
  "ball_l",
  "thigh_r",
  "calf_r",
  "foot_r",
  "ball_r",
];

/** DAZ/Poser style, the sort of thing hand-rigged in Blender a decade ago. */
const DAZ_BODY = [
  "hip",
  "abdomen",
  "chest",
  "lCollar",
  "lShldr",
  "lForeArm",
  "lHand",
  "rCollar",
  "rShldr",
  "rForeArm",
  "rHand",
  "neck",
  "head",
  "lThigh",
  "lShin",
  "lFoot",
  "rThigh",
  "rShin",
  "rFoot",
];

/** The mapping each list above should produce, slot by slot. */
function expectedPairs(map: Partial<Record<BoneSlot, string>>): Array<[BoneSlot, string]> {
  return Object.entries(map) as Array<[BoneSlot, string]>;
}

describe("tokenize", () => {
  it("splits camelCase, dots, digits and prefixes", () => {
    expect(tokenize("mixamorigLeftUpLeg")).toEqual(["mixamorig", "left", "up", "leg"]);
    expect(tokenize("UpperArm.L")).toEqual(["upper", "arm", "l"]);
    expect(tokenize("J_Bip_L_LowerLeg")).toEqual(["j", "bip", "l", "lower", "leg"]);
    expect(tokenize("spine_02")).toEqual(["spine", "02"]);
    expect(tokenize("Bip01 L Thigh")).toEqual(["bip", "01", "l", "thigh"]);
  });
});

describe("detectHumanoid", () => {
  it("maps a Mixamo rig onto every slot", () => {
    const result = detectHumanoid(MIXAMO_BODY);
    expect(result.usable).toBe(true);
    expect(result.matched).toHaveLength(BONE_SLOTS.length);
    expect(result.convention).toBe("Mixamo");
    expect(expectedPairs(result.map)).toEqual(
      expect.arrayContaining([
        ["hips", "mixamorigHips"],
        ["chest", "mixamorigSpine2"],
        ["neck", "mixamorigNeck"],
        ["head", "mixamorigHead"],
        // The clavicle is deliberately skipped: the *upper arm* is what gets aimed.
        ["shoulderL", "mixamorigLeftArm"],
        ["forearmL", "mixamorigLeftForeArm"],
        ["handL", "mixamorigLeftHand"],
        ["thighL", "mixamorigLeftUpLeg"],
        ["shinL", "mixamorigLeftLeg"],
        ["footL", "mixamorigLeftFoot"],
        ["thighR", "mixamorigRightUpLeg"],
        ["shinR", "mixamorigRightLeg"],
        ["footR", "mixamorigRightFoot"],
      ]),
    );
  });

  it("maps Ready Player Me and VRM rigs the same way", () => {
    const rpm = detectHumanoid(RPM_BODY);
    expect(rpm.usable).toBe(true);
    expect(rpm.map.chest).toBe("Spine2");
    expect(rpm.map.shoulderL).toBe("LeftArm");
    expect(rpm.map.shinR).toBe("RightLeg");

    const vrm = detectHumanoid(VRM_BODY);
    expect(vrm.usable).toBe(true);
    expect(vrm.convention).toBe("VRM");
    expect(vrm.map.hips).toBe("J_Bip_C_Hips");
    expect(vrm.map.shoulderL).toBe("J_Bip_L_UpperArm");
    expect(vrm.map.forearmR).toBe("J_Bip_R_LowerArm");
    expect(vrm.map.shinL).toBe("J_Bip_L_LowerLeg");
    expect(vrm.map.footR).toBe("J_Bip_R_Foot");
  });

  it("maps Unreal and DAZ-style skeletons", () => {
    const ue = detectHumanoid(UE_BODY);
    expect(ue.usable).toBe(true);
    expect(ue.map.hips).toBe("pelvis");
    expect(ue.map.chest).toBe("spine_03");
    expect(ue.map.shoulderR).toBe("upperarm_r");
    expect(ue.map.shinL).toBe("calf_l");
    expect(ue.map.footR).toBe("foot_r");

    const daz = detectHumanoid(DAZ_BODY);
    expect(daz.usable).toBe(true);
    expect(daz.map.hips).toBe("hip");
    expect(daz.map.chest).toBe("chest");
    expect(daz.map.shoulderL).toBe("lShldr");
    expect(daz.map.forearmL).toBe("lForeArm");
  });

  it("copes with a dot-suffixed robot rig and ignores its helper bones", () => {
    const robot = detectHumanoid(ROBOT_BODY);
    expect(robot.usable).toBe(true);
    expect(robot.map.thighL).toBe("UpperLeg.L");
    expect(robot.map.shinR).toBe("LowerLeg.R");
    expect(robot.map.forearmL).toBe("LowerArm.L");
    // Helpers and fingers are never mapped, and never mistaken for a body part.
    expect(robot.unmatched).toContain("PoleTarget.L");
    expect(robot.unmatched).toContain("Middle1.L");
    expect(robot.unmatched).toContain("Bone");
  });

  it("rejects a static model", () => {
    const result = detectHumanoid(["Cube", "Plane", "Sphere001"]);
    expect(result.usable).toBe(false);
    expect(result.matched).toHaveLength(0);
  });

  it("rejects a skeleton with no legs, however well it matches the top half", () => {
    const result = detectHumanoid(["Hips", "Spine", "Neck", "Head", "LeftArm", "RightArm"]);
    expect(result.usable).toBe(false);
    expect(result.map.hips).toBe("Hips");
    expect(result.missing).toContain("thighL");
    expect(result.missing).toContain("shinR");
  });

  it("never gives a sided slot a bone from the other side", () => {
    const result = detectHumanoid(["Hips", "LeftUpLeg", "LeftLeg", "RightUpLeg", "RightLeg"]);
    expect(result.map.thighL).toBe("LeftUpLeg");
    expect(result.map.thighR).toBe("RightUpLeg");
    expect(result.map.shinL).toBe("LeftLeg");
    expect(result.map.shinR).toBe("RightLeg");
  });

  it("is not fooled by a cased or suffixed name", () => {
    expect(classifyBone("LeftHandIndex1")?.slot).toBeUndefined();
    expect(classifyBone("mixamorigLeftHandIndex1")).toBeNull();
    expect(classifyBone("RightHand")?.slot).toBe("handR");
    expect(classifyBone("hand_l")?.slot).toBe("handL");
    expect(classifyBone("HIPS")?.slot).toBe("hips");
  });

  it("falls back to a root bone for the hips only when nothing better exists", () => {
    const withRoot = detectHumanoid(["root", "Hips", "LeftUpLeg", "LeftLeg", "RightUpLeg", "RightLeg"]);
    expect(withRoot.map.hips).toBe("Hips");

    const rootOnly = detectHumanoid(["Root", "LeftUpLeg", "LeftLeg", "RightUpLeg", "RightLeg"]);
    expect(rootOnly.map.hips).toBe("Root");
    expect(rootOnly.worstTier).toBe(3);
  });
});
