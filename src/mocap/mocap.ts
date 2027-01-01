import * as THREE from "three";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { MotionRecorder, type RecordedMotion } from "./export";
import { Vec3Filter, type Vec3 } from "./filter";
import { L } from "./landmarks";
import { PoseFitter } from "./fit";
import { buildPose, standingPose, type Joints } from "./pose";
import { HumanoidRig } from "./rig";
import { isLowerBodyVisible, type PoseTarget } from "./retarget";
import type { Scene3D } from "./scene";

/** Landmarks below this visibility are treated as occluded and held. */
const VISIBILITY_FLOOR = 0.5;
/** Normalized units → scene metres. */
const SCALE = 2.0;
/** MediaPipe Pose emits 33 landmarks per pose. */
const LANDMARK_COUNT = 33;

/**
 * The landmarks that define a body rather than a face. A second person in the
 * background has a face too, so "how confident is this pose" has to be measured
 * on shoulders, hips, knees and ankles.
 */
const BODY_LANDMARKS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

/** How the incoming pose is being handled, for the tracking pill. */
export interface TrackingInfo {
  /** Index of the pose being followed, or -1 when nobody was found. */
  subject: number;
  /** Mean confidence of the body landmarks, 0–1. */
  quality: number;
  /** True when nothing usable was found and the last pose is being held. */
  lost: boolean;
}

export interface UpdateOptions {
  /** Mirror the motion, so the character copies the picture, not the room. */
  mirror?: boolean;
  /** Keep following the same person instead of jumping to whoever scores best. */
  lock?: boolean;
}

/**
 * The Skelo motion pipeline (brief steps 3–5):
 *   clean the points → turn points into angles → move the character's bones.
 *
 * Smoothing and occlusion-holding happen on the **raw landmarks**, before any
 * hip-centred transform. That matters: if the body frame were derived from a
 * hidden hip landmark, the whole skeleton would shift and the torso would tilt.
 * Cleaning first keeps the frame steady.
 *
 * Two things make the capture forgiving rather than fussy:
 *
 * - **Subject selection.** `detectForVideo` returns up to two people. Following
 *   whichever came first meant walking past a doorway could hand the character
 *   to a stranger; the best-scoring pose wins, with hysteresis so it does not
 *   ping-pong between two equally good candidates.
 * - **Holding, not guessing.** When the body is genuinely lost, the last good
 *   pose is held and the UI says so. Freezing for a moment is honest; a
 *   character that snaps to a crouch because a hip point vanished is not.
 */
export class Mocap {
  /** The built-in mannequin, kept around as the offline fallback target. */
  readonly mannequin = new HumanoidRig();
  readonly recorder = new MotionRecorder();

  /** Joints from the most recent frame, kept for diagnostics and tests. */
  lastJoints: Joints | null = null;
  /** Rolling average of the tracked subject's confidence. */
  tracking: TrackingInfo = { subject: -1, quality: 0, lost: true };

  private active: PoseTarget;
  private readonly scene: Scene3D;
  private filters: Vec3Filter[];
  private readonly fitter = new PoseFitter();
  private readonly lastGood: Array<Vec3 | undefined> = [];
  private selected = -1;
  private smoothing = 0.5;
  private lowEndSmoothing = false;
  private idleClock = 0;
  /** Root height the character was authored at, and how far it is lifted now. */
  private baseRootY = 0;
  private groundOffset = 0;
  /** Normalized baseline hip height of the standing subject. */
  private baselineHipY: number | null = null;
  /** Normalized baseline ankle height of the standing subject. */
  private baselineAnkleY: number | null = null;
  /** Vertical jump displacement in scene metres. */
  private jumpHeight = 0;
  private inHalfBody = false;

  constructor(scene: Scene3D) {
    this.scene = scene;
    this.active = this.mannequin;
    this.filters = makeFilters(this.smoothing, this.lowEndSmoothing);
    this.baseRootY = this.mannequin.root.position.y;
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
    // Leave the old root where its own framing put it.
    this.active.root.position.y = this.baseRootY;
    this.active = next;
    this.scene.add(next.root);
    this.baseRootY = next.root.position.y;
    this.groundOffset = 0;
    this.reset();
  }

  /**
   * 0 = crisp (responds immediately, keeps jitter), 1 = smooth (steady, a
   * little lag). Exposed as one slider so nobody has to know what a One Euro
   * cutoff frequency is.
   */
  setSmoothing(value: number): void {
    this.smoothing = Math.min(1, Math.max(0, value));
    this.filters = makeFilters(this.smoothing, this.lowEndSmoothing);
  }

  /** Extra jitter damping for low-end / 15-30 fps devices. */
  setLowEndSmoothing(enabled: boolean): void {
    if (this.lowEndSmoothing === enabled) return;
    this.lowEndSmoothing = enabled;
    this.filters = makeFilters(this.smoothing, this.lowEndSmoothing);
  }

  get smoothness(): number {
    return this.smoothing;
  }

  update(
    poses: NormalizedLandmark[][],
    aspect: number,
    dt: number,
    options: UpdateOptions = {},
    world?: NormalizedLandmark[][],
  ): TrackingInfo {
    const pick = this.pick(poses, options.lock ?? true);
    if (!pick) {
      this.tracking = { subject: -1, quality: 0, lost: true };
      return this.tracking;
    }

    const landmarks = this.faceCamera(poses[pick.index], options.mirror ?? false);

    const cleaned: NormalizedLandmark[] = new Array(landmarks.length);

    for (let i = 0; i < landmarks.length; i++) {
      const landmark = landmarks[i];
      const visible = (landmark.visibility ?? 1) >= VISIBILITY_FLOOR;
      const held = this.lastGood[i];

      let point: Vec3;
      if (!visible && held) {
        // Occluded: keep the last known point so the limb doesn't snap.
        point = this.filters[i].filter(held, dt);
      } else {
        point = this.filters[i].filter({ x: landmark.x, y: landmark.y, z: landmark.z }, dt);
        this.lastGood[i] = point;
      }

      cleaned[i] = { ...landmark, x: point.x, y: point.y, z: point.z };
    }

    const poseFrame = buildPose(cleaned, aspect, SCALE);
    // World landmarks are not mirrored by MediaPipe: flip them along with the
    // picture so the depth hints agree with the mirrored 2D points.
    const rawWorld = world && world[pick.index];
    const worldPose = rawWorld && options.mirror ? rawWorld.map((p) => ({ ...p, x: -p.x })) : rawWorld;
    const joints = this.fitter.fit(cleaned, worldPose, aspect);
    const visibility = poseFrame.visibility;
    this.lastJoints = joints;
    this.active.applyPose(joints, visibility);

    // Half-body / seated framing detection using the shared helper so legs and
    // grounding stay in sync when sitting at a desk.
    const legsVisible = isLowerBodyVisible(visibility);
    const wasHalfBody = this.inHalfBody;
    this.inHalfBody = !legsVisible;

    if (this.inHalfBody) {
      const relax = Math.min(1, Math.max(dt, 0.001) * 8);
      this.groundOffset += (0 - this.groundOffset) * relax;
      this.jumpHeight += (0 - this.jumpHeight) * relax;
      this.active.root.position.y = this.baseRootY + this.groundOffset + this.jumpHeight;
      const shadowHost = this.scene as unknown as {
        setJumpHeight?: (h: number) => void;
        setFootShadows?: (left: THREE.Vector3 | null, right: THREE.Vector3 | null) => void;
      };
      shadowHost.setJumpHeight?.(0);
      shadowHost.setFootShadows?.(null, null);
    } else {
      if (wasHalfBody) {
        this.baselineHipY = null;
        this.baselineAnkleY = null;
      }
      // Track vertical jump from normalized ankle elevation above standing baseline.
      // (Feet must leave the floor for a jump; hip bobbing during squats is not a jump).
      const hipY = (cleaned[L.LEFT_HIP].y + cleaned[L.RIGHT_HIP].y) / 2;
      const ankleY = (cleaned[L.LEFT_ANKLE].y + cleaned[L.RIGHT_ANKLE].y) / 2;

      if (this.baselineHipY === null) {
        this.baselineHipY = hipY;
      } else {
        // Adapt baseline slowly (0.6) so transient jumps (0.5s) don't wipe out the jump signal,
        // and freeze baseline adaptation downward during squats.
        const isSquatting =
          this.lastJoints &&
          (this.lastJoints.hipLeft.y - this.lastJoints.ankleLeft.y +
            this.lastJoints.hipRight.y - this.lastJoints.ankleRight.y) /
            2 <
            0.70;
        const adaptRate = isSquatting ? 0.02 : hipY > this.baselineHipY ? 0.1 : 0.6;
        this.baselineHipY += (hipY - this.baselineHipY) * Math.min(1, dt * adaptRate);
      }

      if (this.baselineAnkleY === null) {
        this.baselineAnkleY = ankleY;
      } else {
        const adaptRate = ankleY > this.baselineAnkleY ? 0.1 : 0.6;
        this.baselineAnkleY += (ankleY - this.baselineAnkleY) * Math.min(1, dt * adaptRate);
      }

      const rawHipElev = Math.max(0, this.baselineHipY - hipY);
      const rawAnkleElev = Math.max(0, this.baselineAnkleY - ankleY);
      // Feet must elevate off the floor for a true jump (during squats ankles remain planted on the floor)
      const isFootOffGround = rawAnkleElev > 0.035;
      const jumpSignal = isFootOffGround ? Math.max(rawHipElev, rawAnkleElev) : 0;
      const rawJump = jumpSignal * SCALE * 1.5;
      this.jumpHeight += (rawJump - this.jumpHeight) * Math.min(1, dt * 16);

      // Keep feet firmly on the rigid floor without floating or penetrating
      this.ground(dt);
    }

    this.recorder.sample(this.active, dt);

    this.tracking = { subject: pick.index, quality: pick.quality, lost: false };
    return this.tracking;
  }

  /**
   * Adjust horizontal orientation for mirroring when enabled.
   */
  private faceCamera(pose: NormalizedLandmark[], mirror: boolean): NormalizedLandmark[] {
    if (mirror) {
      return pose.map((point) => ({ ...point, x: 1 - point.x }));
    }
    return pose;
  }

  /**
   * A breath, so the character is alive before a clip is loaded instead of
   * standing there like a crashed asset.
   */
  idle(dt: number): void {
    this.idleClock += dt;
    const target = this.active;
    target.applyPose(standingPose());
    const breathe = Math.sin(this.idleClock * 1.5) * 0.012;
    const sway = Math.sin(this.idleClock * 0.45) * 0.03;
    const axis = new THREE.Quaternion();
    target.bones.chest?.quaternion.multiply(axis.setFromAxisAngle(new THREE.Vector3(1, 0, 0), breathe));
    target.bones.hips?.quaternion.multiply(axis.setFromAxisAngle(new THREE.Vector3(0, 1, 0), sway * 0.25));
    target.bones.head?.quaternion.multiply(axis.setFromAxisAngle(new THREE.Vector3(0, 1, 0), sway * 0.35));
  }

  /** Return to the bind pose and drop the filter state. */
  rest(): void {
    this.active.rest?.();
    this.active.root.position.y = this.baseRootY;
    this.groundOffset = 0;
    this.jumpHeight = 0;
    this.baselineHipY = null;
    this.baselineAnkleY = null;
    this.lastJoints = null;
    this.reset();
  }

  /**
   * Keep the character standing on the stage rather than hanging in the air.
   *
   * The retarget copies rotations, so it can tip a whole body but can never move
   * it down toward the floor. Measuring the lowest foot and shifting the root is
   * the cheap version of the IK a real pipeline would use; it is clamped so a
   * mis-detected ankle or jump cannot sink the character through the floor or
   * launch it into the ceiling.
   */
  private ground(dt: number): void {
    const feet = [this.active.bones.footL, this.active.bones.footR].filter(
      (bone): bone is THREE.Object3D => Boolean(bone),
    );
    if (feet.length === 0) return;

    const footLPos = new THREE.Vector3();
    const footRPos = new THREE.Vector3();
    const point = new THREE.Vector3();
    let lowest = Infinity;
    for (const foot of feet) {
      foot.updateWorldMatrix(true, false);
      foot.getWorldPosition(point);
      lowest = Math.min(lowest, point.y);
      if (foot === this.active.bones.footL) footLPos.copy(point);
      if (foot === this.active.bones.footR) footRPos.copy(point);
    }

    // The foot bone sits at the ankle; the sole touches the floor when lowest is ~0.07m
    const sole = lowest - 0.07;
    const safeDt = Math.min(Math.max(dt, 0.001), 0.1);

    if (this.jumpHeight > 0.03) {
      // Mid-air during a jump: allow body to rise, don't pin to floor
      this.groundOffset += (0 - this.groundOffset) * Math.min(1, safeDt * 6);
    } else {
      // Smooth monotonic convergence so feet stay firmly planted without bouncing.
      const rate = sole < 0 ? 18 : 14;
      this.groundOffset -= sole * Math.min(0.85, safeDt * rate);
    }
    // In deep squats, knee flexion lifts the feet relative to the pelvis.
    let squatDrop = 0;
    if (this.lastJoints) {
      const leftSpan = this.lastJoints.hipLeft.y - this.lastJoints.ankleLeft.y;
      const rightSpan = this.lastJoints.hipRight.y - this.lastJoints.ankleRight.y;
      if (leftSpan > 0.1 && rightSpan > 0.1) {
        const avgSpan = (leftSpan + rightSpan) / 2;
        if (avgSpan < 0.85) {
          squatDrop = Math.min(0.85, (0.85 - avgSpan) * 1.4);
        }
      }
    }
    const minOffset = -(0.10 + squatDrop);
    this.groundOffset = Math.max(minOffset, Math.min(0.35, this.groundOffset));

    this.active.root.position.y = this.baseRootY + this.groundOffset + this.jumpHeight;
    const shadowHost = this.scene as unknown as {
      setJumpHeight?: (h: number) => void;
      setFootShadows?: (left: THREE.Vector3 | null, right: THREE.Vector3 | null) => void;
    };
    shadowHost.setJumpHeight?.(this.jumpHeight);
    shadowHost.setFootShadows?.(
      this.active.bones.footL ? footLPos : null,
      this.active.bones.footR ? footRPos : null,
    );
  }

  startRecording(): void {
    this.recorder.start(this.active);
  }

  stopRecording(): RecordedMotion | null {
    return this.recorder.stop("skelo-take");
  }

  reset(): void {
    for (const filter of this.filters) filter.reset();
    this.fitter.reset();
    this.lastGood.length = 0;
    this.groundOffset = 0;
    this.jumpHeight = 0;
    this.baselineHipY = null;
    this.baselineAnkleY = null;
    this.inHalfBody = false;
    (this.scene as unknown as { setJumpHeight?: (h: number) => void }).setJumpHeight?.(0);
  }

  dispose(): void {
    this.mannequin.dispose();
  }

  /**
   * Pick which of the detected people to follow. Confidence first, then how much
   * of the frame the body covers (a distant pedestrian is a worse subject than
   * the person filling the screen), with hysteresis so a near-tie does not
   * switch subjects every frame.
   */
  private pick(
    poses: NormalizedLandmark[][],
    lock: boolean,
  ): { index: number; quality: number } | null {
    if (poses.length === 0) {
      this.selected = -1;
      return null;
    }

    const scores = poses.map((pose) => scorePose(pose));
    let best = 0;
    for (let i = 1; i < scores.length; i++) {
      if (scores[i].score > scores[best].score) best = i;
    }

    if (lock && this.selected >= 0 && this.selected < scores.length) {
      // Keep the current subject while it is still nearly as good as the best:
      // two people in frame must not steal the character from each other.
      if (scores[this.selected].score >= scores[best].score * 0.9) {
        return { index: this.selected, quality: scores[this.selected].quality };
      }
    }

    if (scores[best].quality < 0.35) {
      this.selected = -1;
      return null;
    }

    this.selected = best;
    return { index: best, quality: scores[best].quality };
  }
}

function makeFilters(smoothing: number, lowEnd = false): Vec3Filter[] {
  // Low cutoff while the body is still (no jitter), high speed gain so a jack
  // or a squat is on the video pose within a frame or two instead of trailing it.
  const baseMinCutoff = 2.0 + (0.9 - 2.0) * smoothing;
  const baseBeta = 0.9 + (0.35 - 0.9) * smoothing;
  const minCutoff = lowEnd ? baseMinCutoff * 0.72 : baseMinCutoff;
  const beta = lowEnd ? baseBeta * 0.78 : baseBeta;
  return Array.from({ length: LANDMARK_COUNT }, () => new Vec3Filter(minCutoff, beta));
}

function scorePose(landmarks: NormalizedLandmark[]): { score: number; quality: number } {
  let confidence = 0;
  let count = 0;
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;

  for (const index of BODY_LANDMARKS) {
    const point = landmarks[index];
    if (!point) continue;
    confidence += point.visibility ?? 1;
    count++;
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  if (count === 0) return { score: 0, quality: 0 };

  const quality = confidence / count;
  const area = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
  return { score: quality * 0.78 + Math.min(area / 0.22, 1) * 0.22, quality };
}
