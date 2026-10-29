import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { MotionRecorder, type RecordedMotion } from "./export";
import { Vec3Filter, type Vec3 } from "./filter";
import { buildPose, type Joints } from "./pose";
import { HumanoidRig } from "./rig";
import type { PoseTarget } from "./retarget";
import type { Scene3D } from "./scene";

/** Landmarks below this visibility are treated as occluded and held. */
const VISIBILITY_FLOOR = 0.5;
/** Normalized units → scene metres. */
const SCALE = 2.0;
/** MediaPipe Pose emits 33 landmarks per pose. */
const LANDMARK_COUNT = 33;

/**
 * The Skelo motion pipeline (brief steps 3–5):
 *   clean the points → turn points into angles → move the character's bones.
 *
 * Smoothing and occlusion-holding happen on the **raw landmarks**, before any
 * hip-centred transform. That matters: if the body frame were derived from a
 * hidden hip landmark, the whole skeleton would shift and the torso would tilt.
 * Cleaning first keeps the frame steady.
 *
 * Which character gets driven is an implementation detail of the target, so
 * swapping the mannequin for a loaded `.glb` costs nothing here.
 */
export class Mocap {
  /** The built-in mannequin, kept around as the fallback target. */
  readonly mannequin = new HumanoidRig();
  readonly recorder = new MotionRecorder();

  private active: PoseTarget;
  private readonly scene: Scene3D;
  private readonly filters: Vec3Filter[] = Array.from(
    { length: LANDMARK_COUNT },
    () => new Vec3Filter(1.2, 0.02),
  );
  private readonly lastGood: Array<Vec3 | undefined> = [];
  /** Joints from the most recent frame, kept for diagnostics and tests. */
  lastJoints: Joints | null = null;

  constructor(scene: Scene3D) {
    this.scene = scene;
    this.active = this.mannequin;
    scene.add(this.mannequin.root);
  }

  /** The character currently being driven. */
  get target(): PoseTarget {
    return this.active;
  }

  /** Backwards-compatible alias for the mannequin. */
  get rig(): HumanoidRig {
    return this.mannequin;
  }

  /**
   * Swap characters. Passing null restores the mannequin; either way the
   * filter state is dropped, because points from the old pose are meaningless
   * for the new one.
   */
  setTarget(target: PoseTarget | null): void {
    const next = target ?? this.mannequin;
    if (next === this.active) return;
    this.scene.remove(this.active.root);
    this.active = next;
    this.scene.add(next.root);
    this.reset();
  }

  update(landmarks: NormalizedLandmark[], aspect: number, dt: number): void {
    const cleaned: NormalizedLandmark[] = new Array(landmarks.length);

    for (let i = 0; i < landmarks.length; i++) {
      const raw = landmarks[i];
      const visible = (raw.visibility ?? 1) >= VISIBILITY_FLOOR;
      const held = this.lastGood[i];

      let point: Vec3;
      if (!visible && held) {
        // Occluded: keep the last known point so the limb doesn't snap.
        point = this.filters[i].filter(held, dt);
      } else {
        point = this.filters[i].filter({ x: raw.x, y: raw.y, z: raw.z }, dt);
        this.lastGood[i] = point;
      }

      cleaned[i] = { ...raw, x: point.x, y: point.y, z: point.z };
    }

    const joints = buildPose(cleaned, aspect, SCALE).joints;
    this.lastJoints = joints;
    this.active.applyPose(joints);
    this.recorder.sample(this.active, dt);
  }

  startRecording(): void {
    this.recorder.start(this.active);
  }

  stopRecording(): RecordedMotion | null {
    return this.recorder.stop("skelo-take");
  }

  reset(): void {
    for (let i = 0; i < this.filters.length; i++) {
      this.filters[i] = new Vec3Filter(1.2, 0.02);
    }
    this.lastGood.length = 0;
  }

  dispose(): void {
    this.mannequin.dispose();
  }
}
