import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Mocap } from "./mocap";
import type { Scene3D } from "./scene";
import { L } from "./landmarks";
import { set, standingPerson } from "./test-helpers";

/** Mocap only adds and removes objects, so a stub avoids needing a WebGL context. */
const stubScene = { add: () => {}, remove: () => {} } as unknown as Scene3D;

function kneeWorld(m: Mocap): THREE.Vector3 {
  m.rig.group.updateMatrixWorld(true);
  const obj = m.rig.group.getObjectByName("shinL");
  if (!obj) throw new Error("no shinL bone");
  return obj.getWorldPosition(new THREE.Vector3());
}

describe("Mocap", () => {
  it("holds a joint through occlusion instead of snapping", () => {
    const m = new Mocap(stubScene);
    for (let i = 0; i < 30; i++) m.update(standingPerson(), 1, 1 / 60);
    const before = kneeWorld(m).clone();

    // The left leg vanishes and its raw position jumps somewhere far away.
    const hidden = standingPerson();
    set(hidden, L.LEFT_HIP, 0.3, 0.55, 0);
    set(hidden, L.LEFT_KNEE, 0.3, 0.65, 0);
    set(hidden, L.LEFT_ANKLE, 0.25, 0.82, 0);
    for (let i = 0; i < 12; i++) m.update(hidden, 1, 1 / 60);

    const after = kneeWorld(m);
    expect(after.distanceTo(before)).toBeLessThan(0.05);
  });

  it("drives whichever character is active, and can swap back", () => {
    const m = new Mocap(stubScene);
    const poses: number[] = [];
    const swapped = {
      root: new THREE.Group(),
      bones: {},
      applyPose: () => poses.push(1),
    };

    m.setTarget(swapped);
    expect(m.target).toBe(swapped);
    m.update(standingPerson(), 1, 1 / 60);
    expect(poses).toHaveLength(1);

    m.setTarget(null);
    expect(m.target).toBe(m.mannequin);
    m.update(standingPerson(), 1, 1 / 60);
    expect(poses).toHaveLength(1);
  });

  it("projects a take from bone rotations, and refuses a take with no motion", () => {
    const m = new Mocap(stubScene);
    expect(m.recorder.active).toBe(false);

    m.startRecording();
    expect(m.recorder.active).toBe(true);
    for (let i = 0; i < 20; i++) m.update(standingPerson(), 1, 1 / 60);
    const take = m.stopRecording();

    expect(take).not.toBeNull();
    expect(take!.bones).toBe(16);
    expect(take!.duration).toBeCloseTo(20 / 60, 2);
    expect(take!.clip.tracks[0].name.endsWith(".quaternion")).toBe(true);
    expect(take!.clip.tracks[1].times).toHaveLength(21);

    // A take that never moved is not worth exporting.
    m.startRecording();
    expect(m.stopRecording()).toBeNull();
  });

  it("follows a visible joint", () => {
    const m = new Mocap(stubScene);
    for (let i = 0; i < 30; i++) m.update(standingPerson(), 1, 1 / 60);
    const before = kneeWorld(m).clone();

    const raised = standingPerson();
    set(raised, L.LEFT_KNEE, 0.56, 0.62);
    for (let i = 0; i < 60; i++) m.update(raised, 1, 1 / 60);

    expect(kneeWorld(m).distanceTo(before)).toBeGreaterThan(0.05);
  });
});
