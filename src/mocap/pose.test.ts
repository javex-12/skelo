import { describe, expect, it } from "vitest";
import { buildPose, dir } from "./pose";
import { L } from "./landmarks";
import { set, standingPerson } from "./test-helpers";

describe("buildPose", () => {
  it("puts the root at the hip centre", () => {
    const { joints } = buildPose(standingPerson(), 1, 2);
    expect(joints.hips).toEqual({ x: 0, y: 0, z: 0 });
  });

  it("maps the person's left onto +X", () => {
    const { joints } = buildPose(standingPerson(), 1, 2);
    expect(dir(joints.hipRight, joints.hipLeft).x).toBeGreaterThan(0.9);
  });

  it("points a straight leg downward", () => {
    const { joints } = buildPose(standingPerson(), 1, 2);
    const d = dir(joints.kneeLeft, joints.ankleLeft);
    expect(d.y).toBeCloseTo(-1, 3);
  });

  it("reports low visibility for a hidden joint", () => {
    const lm = standingPerson();
    set(lm, L.LEFT_KNEE, 0.5, 0.75, 0.1);
    const { visibility } = buildPose(lm, 1, 2);
    expect(visibility.kneeLeft).toBeLessThan(0.5);
  });
});
