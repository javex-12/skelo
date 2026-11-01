import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Vec3 } from "./filter";
import type { Joints, JointVisibility } from "./pose";
import { describeDetection, detectHumanoid, type DetectionResult } from "./humanoid";
import { Retargeter, orientationFrom, type PoseTarget } from "./retarget";
import { BONE_SLOTS, type BoneSlot } from "./skeleton";

/** Height the stage is framed for, in metres. Every character is fitted to it. */
export const CHARACTER_HEIGHT = 1.9;

export interface CharacterReport {
  name: string;
  /** Slots that got a bone, versus the 16 possible. */
  matched: number;
  missing: BoneSlot[];
  /** Highest uncertainty tier used while matching names. */
  worstTier: number;
  convention: string;
  /** Raw skeleton height in model units, before fitting. */
  rawHeight: number;
  /** Uniform scale applied to fit the stage. */
  scale: number;
  /** True when the mesh had no bones and a skeleton was fitted to it. */
  autoRigged: boolean;
  /** Vertices in the mesh, when it had to be auto-rigged. */
  vertices?: number;
  /** Arm layout the auto-rig found ("A-pose", "arms down", "T-pose"). */
  pose?: string;
}

export interface LoadedCharacter extends PoseTarget {
  readonly name: string;
  readonly detection: DetectionResult;
  readonly report: CharacterReport;
  readonly summary: string;
}

/**
 * Load a rigged humanoid from a `.glb` and prepare it for retargeting.
 *
 * The model is matched by bone name, rotated so it faces the camera, scaled to
 * human height and stood on the floor — none of which is assumed about the
 * file, all of it measured from the file's own bind pose.
 */
export async function loadCharacter(input: { url: string; name?: string }): Promise<LoadedCharacter> {
  const loader = new GLTFLoader();
  let gltf;
  try {
    gltf = await loader.loadAsync(input.url);
  } catch (err) {
    throw new Error(explainLoadFailure(err, input.name ?? input.url));
  }

  const name = input.name ?? "character";
  const container = new THREE.Group();
  container.name = "character";
  container.add(gltf.scene);

  // Strip the file's own lights: the stage has its own, and two sets of lights
  // make a model look like it is being interrogated.
  const strays: THREE.Object3D[] = [];
  gltf.scene.traverse((o) => {
    if ((o as THREE.Light).isLight) strays.push(o);
    const mesh = o as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh) mesh.frustumCulled = false;
  });
  for (const s of strays) s.parent?.remove(s);

  const skeletons = new Map<THREE.Skeleton, THREE.Bone[]>();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh && mesh.skeleton && !skeletons.has(mesh.skeleton)) {
      skeletons.set(mesh.skeleton, mesh.skeleton.bones);
    }
  });

  let bones = pickSkeleton(gltf.scene, skeletons);
  if (bones.length === 0) {
    throw new Error(
      `${name} has no skeleton — Skelo works with real rigged humanoid characters for clean, natural deformation. ` +
        `Please select a character from the library or load a rigged humanoid (.glb) from Mixamo, Ready Player Me, or Blender.`
    );
  }

  const detection = detectHumanoid(bones.map((b) => b.name));
  if (!detection.usable) {
    throw new Error(
      `${name} has no humanoid skeleton — matched ${detection.matched.length}/${BONE_SLOTS.length} bones ` +
        `(needs a pelvis, two thighs and two shins). ${describeDetection(detection)}`,
    );
  }

  // Measure the bind pose in the container's frame, with the container itself
  // still at the identity transform.
  const fitted = fitCharacter(container, bones, detection);
  const { orientation } = fitted;
  const fit = measureFit(
    gltf.scene,
    new THREE.Matrix4().copy(container.matrixWorld).invert(),
    orientation,
  );

  container.quaternion.copy(orientation);
  container.scale.setScalar(fit.scale);
  container.position.set(-fit.center.x, -fit.minY, -fit.center.z).multiplyScalar(fit.scale);

  const retargeter = new Retargeter({
    root: container,
    bones: fitted.bones,
    restDir: fitted.restDir,
    orientation,
  });

  return {
    root: container,
    bones: fitted.bones,
    name,
    detection,
    summary: describeDetection(detection),
    report: {
      name,
      matched: detection.matched.length,
      missing: detection.missing,
      worstTier: detection.worstTier,
      convention: detection.convention,
      rawHeight: fit.height,
      scale: fit.scale,
      autoRigged: false,
    },
    applyPose(joints: Joints, visibility?: JointVisibility): void {
      retargeter.applyPose(joints, visibility);
    },
    rest(): void {
      retargeter.rest();
    },
    directionOf(slot: BoneSlot): THREE.Vector3 | null {
      return retargeter.directionOf(slot);
    },
    dispose(): void {
      disposeTree(container);
      container.removeFromParent();
    },
  };
}

export interface FittedSkeleton {
  bones: Partial<Record<BoneSlot, THREE.Object3D>>;
  restDir: Partial<Record<BoneSlot, Vec3>>;
  /** Rotation that turns the model to face the camera, measured from its bind pose. */
  orientation: THREE.Quaternion;
}

/**
 * Work out which bone fills which slot, which way each bone points at rest and
 * which way the whole model is facing — all from the model's own bind pose.
 *
 * Nothing else in Skelo assumes anything about the file, so this is the only
 * place that has to cope with a rig authored in a T-pose, a Z-up file, a model
 * 100× too big, or a model that faces away.
 */
export function fitCharacter(
  root: THREE.Object3D,
  skeleton: THREE.Object3D[],
  detection: DetectionResult,
): FittedSkeleton {
  root.updateWorldMatrix(true, true);
  const frame = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const bones: Partial<Record<BoneSlot, THREE.Object3D>> = {};
  const restDir: Partial<Record<BoneSlot, Vec3>> = {};

  const byName = new Map<string, THREE.Object3D>();
  for (const bone of skeleton) if (!byName.has(bone.name)) byName.set(bone.name, bone);

  for (const [slot, boneName] of Object.entries(detection.map) as Array<[BoneSlot, string]>) {
    const bone = byName.get(boneName);
    if (!bone) continue;
    bones[slot] = bone;
    const direction = bindDirection(bone, frame);
    if (direction) restDir[slot] = direction;
  }

  return { bones, restDir, orientation: measureOrientation(bones, frame) };
}

/**
 * Which way a bone points at rest, measured in the root's frame.
 *
 * A bone points at its own child bone — that is the real bind direction,
 * whatever pose the artist set it up in, and it is why a T-pose file behaves.
 * A bone with no child bone (a rig with no toes, say) borrows the direction of
 * the link above it, which on any real rig is roughly collinear; the bone's own
 * up axis is the last resort.
 */
function bindDirection(bone: THREE.Object3D, frame: THREE.Matrix4): Vec3 | null {
  const a = bone.getWorldPosition(new THREE.Vector3()).applyMatrix4(frame);
  const child = bone.children.find((c) => (c as THREE.Bone).isBone) ?? bone.children[0];
  const end = child ? child.getWorldPosition(new THREE.Vector3()).applyMatrix4(frame) : a.clone();
  const direction = child ? end.sub(a) : borrowedDirection(bone, a, frame);
  if (!direction || direction.lengthSq() < 1e-10) return null;
  direction.normalize();
  return { x: direction.x, y: direction.y, z: direction.z };
}

/** The link above: parent → this bone, which is the chain's direction. */
function borrowedDirection(bone: THREE.Object3D, at: THREE.Vector3, frame: THREE.Matrix4): THREE.Vector3 | null {
  const parent = bone.parent;
  if (!parent) return null;
  const above = parent.getWorldPosition(new THREE.Vector3()).applyMatrix4(frame);
  return at.clone().sub(above);
}

/** Prefer bones belonging to a skin; fall back to anything bone-shaped. */
function pickSkeleton(root: THREE.Object3D, skeletons: Map<THREE.Skeleton, THREE.Bone[]>): THREE.Bone[] {
  let best: THREE.Bone[] = [];
  for (const bones of skeletons.values()) if (bones.length > best.length) best = bones;
  if (best.length > 0) return best;
  const found: THREE.Bone[] = [];
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) found.push(o as THREE.Bone);
  });
  return found;
}

/**
 * Rotation that makes the model face the camera with its left on +X, measured
 * from its own hips, shoulders and head.
 */
function measureOrientation(
  bones: Partial<Record<BoneSlot, THREE.Object3D>>,
  frame: THREE.Matrix4,
): THREE.Quaternion {
  const at = (slot: BoneSlot): THREE.Vector3 | null => {
    const bone = bones[slot];
    return bone ? bone.getWorldPosition(new THREE.Vector3()).applyMatrix4(frame) : null;
  };

  // Pointing to the person's left: across the hips, or across the shoulders.
  const left = at("thighL");
  const right = at("thighR");
  const shoulderL = at("shoulderL");
  const shoulderR = at("shoulderR");
  let x = left && right ? left.sub(right) : null;
  if (shoulderL && shoulderR && (x === null || x.lengthSq() < 1e-8)) x = shoulderL.sub(shoulderR);
  if (!x || x.lengthSq() < 1e-10) x = new THREE.Vector3(1, 0, 0);

  // Pointing to the head: whatever exists furthest up the spine.
  const hips = at("hips") ?? new THREE.Vector3();
  const up = at("neck") ?? at("head") ?? at("chest");
  const y = up ? up.sub(hips) : new THREE.Vector3(0, 1, 0);

  return orientationFrom(x, y);
}

/** Uniform scale and floor offset that fit the model to the stage. */
export function measureFit(
  scene: THREE.Object3D,
  frame: THREE.Matrix4,
  orientation: THREE.Quaternion,
): { scale: number; minY: number; center: THREE.Vector3; height: number } {
  // `setFromObject` asks a skinned mesh for its own bounding box, which is
  // computed from the *posed* vertices. Measuring the raw geometry instead is
  // wrong on real exports: a mesh node carrying a centimetre conversion can sit
  // a hundred times away from the skeleton it is skinned to.
  const box = new THREE.Box3().setFromObject(scene);
  if (!box.isEmpty()) box.applyMatrix4(frame);

  if (box.isEmpty()) {
    return { scale: 1, minY: 0, center: new THREE.Vector3(), height: CHARACTER_HEIGHT };
  }

  // Rotate the box into the scene frame so "up" really is +Y and "height" means
  // height, even for a Z-up file.
  const oriented = box.clone().applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(orientation));
  const height = Math.max(oriented.max.y - oriented.min.y, 1e-4);
  const scale = CHARACTER_HEIGHT / height;
  const center = oriented.getCenter(new THREE.Vector3());

  return { scale, minY: oriented.min.y, center, height };
}

function explainLoadFailure(err: unknown, source: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/draco/i.test(raw)) {
    return `${source} uses Draco compression, which Skelo does not ship — export it uncompressed`;
  }
  if (/meshopt/i.test(raw)) {
    return `${source} uses meshopt compression, which Skelo does not ship — export it uncompressed`;
  }
  return `could not read ${source} — ${raw}`;
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material?.dispose?.();
  });
}
