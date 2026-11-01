import { describe, expect, it } from "vitest";
import fs from "fs";
import * as THREE from "three";

if (typeof (globalThis as any).self === "undefined") {
  (globalThis as any).self = globalThis;
  (globalThis as any).createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
}

import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { detectHumanoid } from "./humanoid";
import { CHARACTER_LIBRARY } from "./library";

describe("Character Library", () => {
  it("has valid presets in the library", () => {
    expect(CHARACTER_LIBRARY.length).toBeGreaterThanOrEqual(4);
    for (const preset of CHARACTER_LIBRARY) {
      expect(preset.id).toBeTruthy();
      expect(preset.name).toBeTruthy();
      expect(preset.filename).toMatch(/\.glb$/);
    }
  });

  for (const preset of CHARACTER_LIBRARY) {
    it(`verifies ${preset.name} (${preset.filename}) has a 16-slot humanoid rig`, async () => {
      const path = `./public/${preset.path}`;
      expect(fs.existsSync(path), `File exists: ${path}`).toBe(true);

      const file = fs.readFileSync(path);
      const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
      const loader = new GLTFLoader();
      const gltf = await loader.parseAsync(buffer, "");

      const skeletons = new Map<THREE.Skeleton, THREE.Bone[]>();
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.SkinnedMesh;
        if (mesh.isSkinnedMesh && mesh.skeleton && !skeletons.has(mesh.skeleton)) {
          skeletons.set(mesh.skeleton, mesh.skeleton.bones);
        }
      });

      let bones: THREE.Bone[] = [];
      for (const b of skeletons.values()) {
        if (b.length > bones.length) bones = b;
      }
      expect(bones.length).toBeGreaterThan(0);

      const names = bones.map((b) => b.name);
      const detection = detectHumanoid(names);
      expect(detection.usable).toBe(true);
      expect(detection.matched.length).toBe(16);
      expect(detection.missing.length).toBe(0);
    });
  }
});

