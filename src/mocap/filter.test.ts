import { describe, expect, it } from "vitest";
import { OneEuroFilter, Vec3Filter } from "./filter";

const DT = 1 / 60;

/** Deterministic pseudo-noise in [-0.5, 0.5]. */
function noise(i: number): number {
  const s = Math.sin(i * 12.9898) * 43758.5453;
  return s - Math.floor(s) - 0.5;
}

function mean(a: number[]): number {
  return a.reduce((s, v) => s + v, 0) / a.length;
}

function variance(a: number[]): number {
  const m = mean(a);
  return mean(a.map((v) => (v - m) ** 2));
}

describe("OneEuroFilter", () => {
  it("converges to a constant signal", () => {
    const f = new OneEuroFilter();
    let out = 0;
    for (let i = 0; i < 300; i++) out = f.filter(5, DT);
    expect(out).toBeCloseTo(5, 3);
  });

  it("reduces jitter compared with the raw signal", () => {
    const f = new OneEuroFilter();
    const raw: number[] = [];
    const filtered: number[] = [];
    for (let i = 0; i < 600; i++) {
      const value = 1 + noise(i) * 0.2;
      raw.push(value);
      filtered.push(f.filter(value, DT));
    }
    const tail = (a: number[]) => a.slice(120);
    expect(variance(tail(filtered))).toBeLessThan(variance(tail(raw)) * 0.5);
  });

  it("is reset back to a fresh state", () => {
    const f = new OneEuroFilter();
    for (let i = 0; i < 100; i++) f.filter(10, DT);
    f.reset();
    expect(f.filter(10, DT)).toBeCloseTo(10, 6);
  });

  it("resets a Vec3Filter cleanly without derivative spike", () => {
    const f = new Vec3Filter(1.0, 0.01);
    const first = f.filter({ x: 50, y: -30, z: 20 }, DT);
    expect(first).toEqual({ x: 50, y: -30, z: 20 });
    f.reset();
    const afterReset = f.filter({ x: -10, y: 12, z: 4 }, DT);
    expect(afterReset).toEqual({ x: -10, y: 12, z: 4 });
  });
});
