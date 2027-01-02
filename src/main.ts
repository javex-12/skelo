import {
  FilesetResolver,
  PoseLandmarker,
  type NormalizedLandmark,
  type PoseLandmarkerOptions,
} from "@mediapipe/tasks-vision";
import * as THREE from "three";
import { drawPoses, type Connection } from "./draw";
import { loadCharacter, type LoadedCharacter } from "./mocap/character";
import { CanvasRecorder, downloadBlob, exportGlb, timestampedName, type RecordedMotion } from "./mocap/export";
import { Mocap, type TrackingInfo } from "./mocap/mocap";
import { Scene3D, type CameraView, type PerformanceMode, type ThemeName } from "./mocap/scene";
import { dir } from "./mocap/pose";
import { BONE_SLOTS, SLOTS, type BoneSlot } from "./mocap/skeleton";
import { CHARACTER_LIBRARY, DEFAULT_CHARACTER_PRESET, type CharacterPreset } from "./mocap/library";
import "./style.css";

/* ------------------------------------------------------------------ *
 * Skelo
 *
 *   Video:     find the body in the clip and draw the skeleton.
 *   Split:     the footage and the character side by side, so it is obvious
 *              the motion is coming from the video.
 *   3D:        clean the points, turn them into angles, move the character.
 *   Take:      record the motion, export an animated .glb or a video.
 *
 * Shipped with a curated library of professionally rigged 3D humanoids
 * (Mixamo rigs, hand-painted weights, zero neck/chest distortion).
 * ------------------------------------------------------------------ */

const BASE = import.meta.env.BASE_URL;
const WASM_ROOT = `${BASE}wasm`;
const MODEL_PATHS: Record<"lite" | "full", string> = {
  lite: `${BASE}models/pose_landmarker_lite.task`,
  full: `${BASE}models/pose_landmarker_full.task`,
};
const MODEL_PATH = MODEL_PATHS.full;
/** Curated clean real-world motion clips shipped with the app for testing */
const SAMPLES: Record<string, { title: string; url: string; mime: string; file: string }> = {
  workout: {
    title: "Workout jumping jacks",
    url: `${BASE}samples/workout.mp4`,
    mime: "video/mp4",
    file: "workout-jumping-jacks.mp4",
  },
  squat: {
    title: "Deep squats exercise",
    url: `${BASE}samples/squat.mp4`,
    mime: "video/mp4",
    file: "squat-exercise.mp4",
  },
};
const MAX_POSES = 2;
const PERF_STORAGE_KEY = "skelo:perf-mode";

const PERF_PROFILES: Record<
  PerformanceMode,
  { label: string; targetFps: number; camW: number; camH: number; maxPoses: number; lowEndSmooth: boolean }
> = {
  low: { label: "Low", targetFps: 30, camW: 640, camH: 360, maxPoses: 1, lowEndSmooth: true },
  medium: { label: "Medium", targetFps: 45, camW: 640, camH: 480, maxPoses: 2, lowEndSmooth: false },
  high: { label: "High", targetFps: 0, camW: 1280, camH: 720, maxPoses: 2, lowEndSmooth: false },
};

function detectDefaultPerfMode(): { mode: PerformanceMode; auto: boolean } {
  const param = new URLSearchParams(location.search).get("perf");
  if (param === "low" || param === "medium" || param === "high") return { mode: param, auto: false };

  try {
    const saved = localStorage.getItem(PERF_STORAGE_KEY);
    if (saved === "low" || saved === "medium" || saved === "high") return { mode: saved, auto: false };
  } catch {
    /* ignore storage errors */
  }

  // Probe GPU renderer string to spot integrated/software GPUs (e.g. Core i5 w/o dGPU).
  let rendererName = "";
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl") || probe.getContext("experimental-webgl");
    if (gl && "getExtension" in gl) {
      const dbg = (gl as WebGLRenderingContext).getExtension("WEBGL_debug_renderer_info");
      if (dbg) {
        rendererName = String(
          (gl as WebGLRenderingContext).getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? "",
        ).toLowerCase();
      }
    }
  } catch {
    /* ignore probe errors */
  }

  const weakGpu =
    !rendererName ||
    /swiftshader|llvmpipe|software|intel|uhd|iris|hd graphics|mali|adreno|apple gpu/.test(rendererName);
  const fewCores = (navigator.hardwareConcurrency || 4) <= 4;
  if (weakGpu || fewCores) return { mode: "low", auto: true };
  return { mode: "medium", auto: true };
}

const initialPerf = detectDefaultPerfMode();
let perfMode: PerformanceMode = initialPerf.mode;
let perfIsAuto = initialPerf.auto;

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) {
    const stub = document.createElement("div");
    stub.id = id;
    return stub as unknown as T;
  }
  return element as T;
};

const video = $<HTMLVideoElement>("video");
const overlay = $<HTMLCanvasElement>("overlay");
const scene3d = $<HTMLCanvasElement>("scene3d");
const stage = $<HTMLElement>("stage");
const emptyEl = $<HTMLElement>("empty");
const statusText = $<HTMLElement>("statusText");
const statusEl = $<HTMLElement>("status");
const fileInput = $<HTMLInputElement>("file");
const camBtn = $<HTMLButtonElement>("cam");
const emptyPick = $<HTMLButtonElement>("emptyPick");
const emptyCam = $<HTMLButtonElement>("emptyCam");
const viewTrace = $<HTMLButtonElement>("viewTrace");
const viewSplit = $<HTMLButtonElement>("viewSplit");
const viewChar = $<HTMLButtonElement>("viewChar");
const overlayCard = $<HTMLElement>("overlayCard");
const optSkeleton = $<HTMLInputElement>("optSkeleton");
const optPoints = $<HTMLInputElement>("optPoints");
const optFace = $<HTMLInputElement>("optFace");
const optFaceMotion = $<HTMLInputElement>("optFaceMotion");
const optFloor = $<HTMLInputElement>("optFloor");
const optMirror = $<HTMLInputElement>("optMirror");
const optLock = $<HTMLInputElement>("optLock");
const statPoses = $<HTMLElement>("statPoses");
const statTracked = $<HTMLElement>("statTracked");
const statInfer = $<HTMLElement>("statInfer");
const statFps = $<HTMLElement>("statFps");
const statTake = $<HTMLElement>("statTake");
const statQuality = $<HTMLElement>("statQuality");
const perfFps = $<HTMLElement>("perfFps");
const perfModeLabel = $<HTMLElement>("perfModeLabel");
const charFile = $<HTMLInputElement>("charFile");
const charInfo = $<HTMLElement>("charInfo");
const charName = $<HTMLElement>("charName");
const charDetail = $<HTMLElement>("charDetail");
const charAvatar = $<HTMLElement>("charAvatar");
const charReset = $<HTMLButtonElement>("charReset");
const recBtn = $<HTMLButtonElement>("recBtn");
const glbBtn = $<HTMLButtonElement>("glbBtn");
const vidBtn = $<HTMLButtonElement>("vidBtn");
const mp4Btn = $<HTMLButtonElement>("mp4Btn");
const takeNote = $<HTMLElement>("takeNote");
const recBadge = $<HTMLElement>("recBadge");
const recBadgeText = $<HTMLElement>("recBadgeText");
const sampleBtn = $<HTMLButtonElement>("sampleBtn");
const emptySample = $<HTMLButtonElement>("emptySample");
const brandLogo = $<HTMLElement>("brandLogo");
const returnHomeBtn = $<HTMLButtonElement>("returnHomeBtn");
const installBtn = $<HTMLButtonElement>("installBtn");
const installHint = $<HTMLElement>("installHint");
const trackPill = $<HTMLElement>("trackPill");
const trackText = $<HTMLElement>("trackText");
const playBtn = $<HTMLButtonElement>("playBtn");
const playIcon = $<HTMLElement>("playIcon");
const scrub = $<HTMLInputElement>("scrub");
const scrubFill = $<HTMLElement>("scrubFill");
const timeText = $<HTMLElement>("timeText");
const loopBtn = $<HTMLButtonElement>("loopBtn");
const speed = $<HTMLInputElement>("speed");
const speedVal = $<HTMLElement>("speedVal");
const smooth = $<HTMLInputElement>("smooth");
const smoothVal = $<HTMLElement>("smoothVal");
const resetPose = $<HTMLButtonElement>("resetPose");
const orbitBtn = $<HTMLButtonElement>("orbitBtn");
const openLibraryBtn = $<HTMLButtonElement>("openLibraryBtn");
const openLibraryTopBtn = $<HTMLButtonElement>("openLibraryTopBtn");
const charLibraryModal = $<HTMLDialogElement>("charLibraryModal");
const closeLibraryBtn = $<HTMLButtonElement>("closeLibraryBtn");
const libraryCardsGrid = $<HTMLElement>("libraryCardsGrid");
const modalCharFile = $<HTMLInputElement>("modalCharFile");

let activePresetId: string | null = DEFAULT_CHARACTER_PRESET.id;
let currentCategoryFilter = "all";

let landmarker: PoseLandmarker | null = null;
let connections: Connection[] = [];
let rafId = 0;

let scene: Scene3D | null = null;
let mocap: Mocap | null = null;
type Mode = "trace" | "character" | "split";
let mode: Mode = "character";

let cameraStream: MediaStream | null = null;
let objectUrl: string | null = null;
let hasSource = false;
let aspect = 1;
let mirror = false;

let character: LoadedCharacter | null = null;
let characterUrl: string | null = null;
let characterGeneration = 0;
let take: RecordedMotion | null = null;
const canvasRecorder = new CanvasRecorder();

let lastVideoTime = -1;
let lastSourceTime = -1;
let lastPoses: NormalizedLandmark[][] = [];
let inferMs = 0;
let processedFrames = 0;
let detectFps = 0;
let procFrames = 0;
let fpsWindowStart = performance.now();
let lastFrameAt = performance.now();
let lastRenderAt = 0;
let renderFrames = 0;
let renderFpsWindow = performance.now();
let renderFps = 0;
let tracking: TrackingInfo = { subject: -1, quality: 0, lost: true };
let scrubbing = false;
let lastPill = "";
let lastTimeText = "";

/* ----------------------------- boot ------------------------------ */

void init();

async function init(): Promise<void> {
  setStatus("boot", "loading pose model…");
  try {
    const fileset = await FilesetResolver.forVisionTasks(WASM_ROOT);
    landmarker = await createLandmarker(fileset);
    connections = PoseLandmarker.POSE_CONNECTIONS;

    try {
      scene = new Scene3D(scene3d, { performanceMode: perfMode });
      mocap = new Mocap(scene);
      mocap.setSmoothing(Number(smooth.value) / 100);
      mocap.setLowEndSmoothing(PERF_PROFILES[perfMode].lowEndSmooth);
      updatePerfUI();
      wireLook();
      setMode("character");
      setSourceState("none");
      recBtn.disabled = false;
      const canRecord = CanvasRecorder.supported(scene3d);
      vidBtn.disabled = !canRecord;
      mp4Btn.disabled = !canRecord;
      if (!canRecord) {
        vidBtn.title = "this browser cannot record canvas video";
        mp4Btn.title = "this browser cannot record canvas video";
      }
    } catch (glError) {
      console.warn("3D view unavailable:", glError);
      viewChar.disabled = true;
      viewSplit.disabled = true;
    }

    fileInput.disabled = false;
    camBtn.disabled = false;
    sampleBtn.disabled = false;

    // Load the bundled character before saying "ready": the tests (and users)
    // should never race a model that is still decoding.
    await useBundledCharacter();

    setStatus("ok", `model ready · ${activeDelegate} · on-device`);

    // ?character=<url> deep-links a model, which is also how the end-to-end
    // tests can load one without poking at a file dialog.
    const linked = new URLSearchParams(location.search).get("character");
    if (linked) void loadCharacterUrl(linked, prettyName(linked));

    // ?sample=1 is the one-click demo, for links and for the tests.
    if (new URLSearchParams(location.search).get("sample") === "1") void loadSample();

    window.skelo = inspect;
    predict();
    warmOfflineCache();
  } catch (error) {
    console.error(error);
    setStatus("error", "model failed — " + message(error));
  }
}

/* --------------------------- test handle -------------------------- */

/**
 * A read-only view of the running pipeline. The end-to-end tests use it to
 * check the character actually tracks the video's joints; it is equally handy
 * from devtools. Nothing here mutates anything.
 */
export interface SkeloHandle {
  state(): {
    mode: string;
    delegate: string;
    character: string | null;
    bones: number;
    poses: number;
    /** Poses processed since load, so a test can wait for a fresh one. */
    frames: number;
    /** Current performance mode preset. */
    perfMode: PerformanceMode;
    /** Current render FPS estimate. */
    fps: number;
    /** Where the source video is, in seconds. */
    videoTime: number;
    /** Height the character occupies in the scene, in metres. */
    height: number | null;
    take: { seconds: number; bones: number } | null;
    recording: boolean;
    /** True when the active character was auto-rigged from a static mesh. */
    autoRigged: boolean;
    tracking: TrackingInfo;
  };
  slots(): readonly BoneSlot[];
  /** Scene-space direction the bone was last aimed at. */
  direction(slot: BoneSlot): [number, number, number] | null;
  /** Scene-space direction the video's joints asked for. */
  aim(slot: BoneSlot): [number, number, number] | null;
}

declare global {
  interface Window {
    skelo?: SkeloHandle;
  }
}

const inspect: SkeloHandle = {
  state: () => ({
    mode,
    delegate: activeDelegate,
    character: character?.name ?? null,
    bones: Object.keys(mocap?.target.bones ?? {}).length,
    poses: Number(statPoses.textContent || 0),
    frames: processedFrames,
    perfMode,
    fps: Math.round(renderFps),
    videoTime: Number(video.currentTime.toFixed(3)),
    height: scene ? new THREE.Box3().setFromObject(mocap!.target.root).getSize(new THREE.Vector3()).y : null,
    take: take ? { seconds: take.duration, bones: take.bones } : null,
    recording: Boolean(mocap?.recorder.active),
    autoRigged: character?.report.autoRigged ?? false,
    tracking,
  }),
  slots: () => (mocap ? (Object.keys(mocap.target.bones) as BoneSlot[]) : []),
  direction: (slot) => {
    const vector = mocap?.target.directionOf?.(slot);
    return vector ? [vector.x, vector.y, vector.z] : null;
  },
  aim: (slot) => {
    const joints = mocap?.lastJoints;
    const target = SLOTS[slot].aim;
    if (!joints || !target) return null;
    const vector = dir(joints[target[0]], joints[target[1]]);
    return [vector.x, vector.y, vector.z];
  },
} as SkeloHandle;

type Fileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

/** Which backend actually got used, for the status line. */
let activeDelegate: "GPU" | "CPU" = "CPU";

async function createLandmarker(fileset: Fileset): Promise<PoseLandmarker> {
  const options = (delegate: "GPU" | "CPU"): PoseLandmarkerOptions => ({
    baseOptions: { modelAssetPath: MODEL_PATH, delegate },
    runningMode: "VIDEO",
    numPoses: PERF_PROFILES[perfMode].maxPoses ?? MAX_POSES,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });

  // GPU is the right default on real hardware, but it is far slower than CPU
  // when WebGL is being emulated in software. ?delegate=cpu forces CPU.
  const requested = new URLSearchParams(location.search).get("delegate");
  // Fallback to lite model if full model fails to load on a constrained device.
  const order: Array<{ delegate: "GPU" | "CPU"; modelPath: string; label: string }> =
    requested === "cpu"
      ? [
          { delegate: "CPU", modelPath: MODEL_PATHS.full, label: "Full" },
          { delegate: "CPU", modelPath: MODEL_PATHS.lite, label: "Lite" },
        ]
      : requested === "gpu"
        ? [
            { delegate: "GPU", modelPath: MODEL_PATHS.full, label: "Full" },
            { delegate: "GPU", modelPath: MODEL_PATHS.lite, label: "Lite" },
          ]
        : [
            { delegate: "GPU", modelPath: MODEL_PATHS.full, label: "Full" },
            { delegate: "CPU", modelPath: MODEL_PATHS.full, label: "Full" },
            { delegate: "CPU", modelPath: MODEL_PATHS.lite, label: "Lite" },
          ];

  let lastError: unknown;
  for (const entry of order) {
    try {
      const opts = options(entry.delegate);
      opts.baseOptions = { modelAssetPath: entry.modelPath, delegate: entry.delegate };
      const instance = await PoseLandmarker.createFromOptions(fileset, opts);
      activeDelegate = entry.delegate;
      return instance;
    } catch (error) {
      lastError = error;
      console.warn(`${entry.label} (${entry.delegate}) unavailable, trying next:`, error);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/* --------------------------- the loop ---------------------------- */

function predict(): void {
  rafId = requestAnimationFrame(predict);

  const now = performance.now();
  const targetFps = PERF_PROFILES[perfMode].targetFps;
  if (targetFps > 0 && now - lastRenderAt < 1000 / targetFps - 1) return;
  lastRenderAt = now;

  const wallDt = Math.min((now - lastFrameAt) / 1000, 0.1);
  lastFrameAt = now;

  renderFrames++;
  const renderElapsed = now - renderFpsWindow;
  if (renderElapsed >= 500) {
    renderFps = (renderFrames * 1000) / renderElapsed;
    renderFrames = 0;
    renderFpsWindow = now;
    perfFps.textContent = `${Math.round(renderFps)} fps`;
    if (!hasSource) statFps.textContent = String(Math.round(renderFps));
  }

  const ready = landmarker && hasSource && video.readyState >= 2 && video.videoWidth > 0;

  if (ready && video.currentTime !== lastVideoTime) {
    // The motion pipeline runs on the *video's* clock, not the wall clock: if
    // inference can only manage 6 fps, the take still plays at the speed of the
    // clip instead of crawling in slow motion.
    const dt = sourceDelta(video.currentTime);
    lastVideoTime = video.currentTime;
    const started = performance.now();
    const result = landmarker!.detectForVideo(video, now);
    const elapsed = performance.now() - started;
    inferMs = inferMs === 0 ? elapsed : inferMs * 0.8 + elapsed * 0.2;

    processedFrames++;
    lastPoses = result.landmarks;
    if (mode !== "character") renderOverlay(lastPoses);
    if (mocap) {
      tracking = mocap.update(
        lastPoses,
        aspect,
        dt,
        { mirror, lock: optLock.checked },
        result.worldLandmarks,
      );
      if (tracking.lost) statTracked.textContent = String(countVisible(lastPoses[0]));
      else statTracked.textContent = String(countVisible(lastPoses[tracking.subject]));
      statQuality.textContent = `${Math.round(tracking.quality * 100)}% confidence`;
    }
    updateStats(lastPoses);
  } else if (!hasSource && mocap && mode !== "trace") {
    // A breath, so the character is not a statue before the first clip.
    mocap.idle(wallDt);
  }

  if (mocap?.recorder.active) {
    const seconds = mocap.recorder.duration;
    const capNote = mocap.recorder.saturated ? " (buffer full)" : "";
    recBadgeText.textContent = `recording · ${seconds.toFixed(1)}s${capNote}`;
    statTake.textContent = `${seconds.toFixed(1)}s`;
  }

  if (mode !== "trace" && scene) {
    scene.update(wallDt);
    scene.render();
  }

  updateTransport();
  updateTrackPill();
}

function countVisible(pose: NormalizedLandmark[] | undefined): number {
  if (!pose) return 0;
  let tracked = 0;
  for (const landmark of pose) if ((landmark.visibility ?? 1) >= 0.5) tracked++;
  return tracked;
}

function renderOverlay(poses: NormalizedLandmark[][]): void {
  // Mirroring flips the picture, so the overlay has to flip with it.
  const shown = mirror ? poses.map((pose) => pose.map((p) => ({ ...p, x: 1 - p.x }))) : poses;
  const videoAspect = video.videoWidth > 0 && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : undefined;
  const tracked = drawPoses(
    overlay,
    shown,
    connections,
    {
      skeleton: optSkeleton.checked,
      points: optPoints.checked,
      face: optFace.checked,
    },
    videoAspect,
  );
  if (shown.length > 0) statTracked.textContent = String(tracked);
}

function updateStats(poses: NormalizedLandmark[][]): void {
  statPoses.textContent = String(poses.length);
  statInfer.textContent = `${inferMs.toFixed(0)}ms`;

  procFrames++;
  const elapsed = performance.now() - fpsWindowStart;
  if (elapsed >= 500) {
    detectFps = (procFrames * 1000) / elapsed;
    procFrames = 0;
    fpsWindowStart = performance.now();
    statFps.textContent = detectFps.toFixed(0);
  }
}

function updateTrackPill(): void {
  let text: string;
  let state: string;
  if (mocap?.recorder.active) {
    text = `rec ${mocap.recorder.duration.toFixed(1)}s`;
    state = "rec";
  } else if (!hasSource) {
    text = "ready";
    state = "idle";
  } else if (cameraStream) {
    text = tracking.lost ? "no subject" : `live · ${Math.round(tracking.quality * 100)}% · ${Math.round(inferMs)}ms`;
    state = tracking.lost ? "lost" : "live";
  } else if (tracking.lost) {
    text = "no subject";
    state = "lost";
  } else {
    text = `${Math.round(tracking.quality * 100)}% · ${Math.round(inferMs)}ms`;
    state = "live";
  }
  if (text === lastPill) return;
  lastPill = text;
  trackText.textContent = text;
  trackPill.dataset.state = state;
}

function updateTransport(): void {
  const duration = video.duration;
  const playable = hasSource && Number.isFinite(duration) && duration > 0;

  if (!scrubbing) {
    const value = playable ? (video.currentTime / duration) * 1000 : 0;
    scrub.value = String(value);
    scrubFill.style.width = `${Math.min(100, value / 10)}%`;
  }
  const text = playable ? `${formatTime(video.currentTime)} / ${formatTime(duration)}` : "—";
  if (text !== lastTimeText) {
    lastTimeText = text;
    timeText.textContent = text;
  }
  const pauseSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
  const playSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
  const icon = video.paused ? playSvg : pauseSvg;
  if (playIcon.innerHTML !== icon) playIcon.innerHTML = icon;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

/* ----------------------------- views ----------------------------- */

function setMode(next: Mode): void {
  mode = next;
  stage.classList.toggle("mode-3d", next !== "trace");
  stage.classList.toggle("mode-split", next === "split");
  viewTrace.classList.toggle("active", next === "trace");
  viewSplit.classList.toggle("active", next === "split");
  viewChar.classList.toggle("active", next === "character");
  overlayCard.hidden = next === "character";
  document.querySelector(".app")?.setAttribute("data-mode", next);

  if (next !== "trace" && scene) {
    resizeScene();
    scene.render();
  }
  if (next !== "character") renderOverlay(lastPoses);
}

function resizeScene(): void {
  if (!scene) return;
  const width = mode === "split" ? stage.clientWidth / 2 : stage.clientWidth;
  scene.resize(width, stage.clientHeight);
}

function setSourceState(source: "none" | "clip" | "camera"): void {
  stage.dataset.source = source;
  document.querySelector(".app")?.setAttribute("data-source", source);
  if (source === "none") {
    emptyEl.hidden = false;
    scene?.setOffset(0.65);
  } else {
    emptyEl.hidden = true;
    scene?.setOffset(0);
  }
}

/* --------------------------- sources ------------------------------ */

function loadFile(file: File): void {
  stopCamera();
  revokeObjectUrl();

  objectUrl = URL.createObjectURL(file);
  video.srcObject = null;
  video.src = objectUrl;
  video.loop = loopBtn.getAttribute("aria-pressed") !== "false";
  video.currentTime = 0;
  hasSource = true;
  lastVideoTime = -1;
  lastSourceTime = -1;
  resetTracking();
  setSourceState("clip");
  video.muted = true;
  void video.play().catch(() => {
    /* autoplay may be blocked until the user interacts; the transport remains */
  });
  setStatus("ok", `playing ${file.name}`);
}

/**
 * The one-click demo. A visitor with no clip of their own should still see the
 * whole pipeline run, so the app ships with a short piece of real footage and
 * this plays it through the same file path as a dropped clip.
 */
let sampleLoading = false;

let selectedSample = "workout";

async function loadSample(sampleKey = selectedSample): Promise<void> {
  if (sampleLoading) return;
  sampleLoading = true;
  sampleBtn.disabled = true;
  emptySample.disabled = true;
  selectedSample = SAMPLES[sampleKey] ? sampleKey : "workout";
  sampleBtn.setAttribute("data-sample", selectedSample);
  emptySample.setAttribute("data-sample", selectedSample);
  const sample = SAMPLES[selectedSample];
  setStatus("boot", `loading ${sample.title}…`);
  try {
    const response = await fetch(sample.url);
    if (!response.ok) throw new Error(`the sample clip returned HTTP ${response.status}`);
    const blob = await response.blob();
    loadFile(new File([blob], sample.file, { type: sample.mime || "video/mp4" }));
    setMode("character");
    setStatus("ok", `${sample.title} · on-device`);
    document.querySelectorAll("[data-sample]").forEach((btn) => {
      btn.classList.toggle("active", btn.classList.contains("sample-pill") && btn.getAttribute("data-sample") === selectedSample);
    });
  } catch (error) {
    console.error("loadSample failed:", error);
    setStatus("error", "sample failed — " + message(error));
  } finally {
    sampleLoading = false;
    sampleBtn.disabled = false;
    emptySample.disabled = false;
  }
}

/** Return to home welcome screen, stopping active playback or webcam */
function returnHome(): void {
  stopCamera();
  revokeObjectUrl();
  video.pause();
  video.removeAttribute("src");
  video.load();
  hasSource = false;
  setSourceState("none");
  mocap?.rest();
  setStatus("ok", `model ready · ${activeDelegate} · on-device`);
  selectedSample = "workout";
  sampleBtn.setAttribute("data-sample", "workout");
  emptySample.setAttribute("data-sample", "workout");
  document.querySelectorAll(".sample-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-sample") === "workout");
  });
}

async function toggleCamera(): Promise<void> {
  if (cameraStream) {
    stopCamera();
    return;
  }
  try {
    const profile = PERF_PROFILES[perfMode];
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: profile.camW },
        height: { ideal: profile.camH },
      },
      audio: false,
    });
    revokeObjectUrl();
    cameraStream = stream;
    video.removeAttribute("src");
    video.srcObject = stream;
    video.loop = false;
    hasSource = true;
    lastVideoTime = -1;
    lastSourceTime = -1;
    resetTracking();
    setSourceState("camera");
    await video.play();
    camBtn.textContent = "Stop camera";
    setMode("split");
    setStatus("ok", "camera live");
  } catch (error) {
    setStatus("error", "camera blocked — " + message(error));
  }
}

function stopCamera(): void {
  if (!cameraStream) return;
  cameraStream.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  video.srcObject = null;
  hasSource = false;
  lastVideoTime = -1;
  lastSourceTime = -1;
  setSourceState("none");
  camBtn.textContent = "Use camera";
  resetTracking();
}

function revokeObjectUrl(): void {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
}

/* -------------------------- characters ---------------------------- */

function prettyName(source: string): string {
  const file = source.split(/[?#]/)[0].split("/").pop() ?? source;
  return file.replace(/\.(glb|gltf)$/i, "");
}

async function loadCharacterFile(file: File): Promise<void> {
  activePresetId = null;
  renderLibraryCards();
  const url = URL.createObjectURL(file);
  await loadCharacterUrl(url, prettyName(file.name), true);
  if (!character) URL.revokeObjectURL(url);
}

/** Load a `.glb` from a URL or an object URL, and make it the active character. */
async function loadCharacterUrl(url: string, name: string, owned = false): Promise<boolean> {
  if (!mocap) return false;
  const generation = ++characterGeneration;

  charInfo.dataset.state = "loading";
  charName.textContent = name;
  charDetail.textContent = "reading skeleton…";
  charFile.disabled = true;

  try {
    const loaded = await loadCharacter({ url, name });
    if (generation !== characterGeneration) {
      loaded.dispose?.();
      return false;
    }
    revokeCharacterUrl();
    characterUrl = owned ? url : null;
    disposeCharacter();
    character = loaded;
    mocap.setTarget(loaded);
    // A take belongs to the character it was recorded on: those tracks name its
    // bones, and the exporter would drop them all on a different rig.
    clearTake();

    charInfo.dataset.state = "loaded";
    const currentPreset = CHARACTER_LIBRARY.find((p) => p.id === activePresetId);
    const av = currentPreset?.avatar ?? "MC";
    charAvatar.textContent = av;
    charDetail.textContent = describeCharacter(loaded);
    charReset.hidden = false;
    const topAvatar = document.getElementById("topCharAvatar");
    const topName = document.getElementById("topCharName");
    if (topAvatar) topAvatar.textContent = av;
    if (topName) topName.textContent = `${loaded.name} · ${loaded.detection.matched.length}/${BONE_SLOTS.length} bones`;
    setStatus("ok", `${loaded.name} · ${loaded.summary}`);
    setMode("character");
    renderLibraryCards();
    return true;
  } catch (error) {
    if (generation === characterGeneration) {
      charInfo.dataset.state = "error";
      charDetail.textContent = message(error);
      setStatus("error", message(error));
    }
    return false;
  } finally {
    if (generation === characterGeneration) charFile.disabled = false;
  }
}

function describeCharacter(loaded: LoadedCharacter): string {
  const report = loaded.report;
  return `${report.matched}/${BONE_SLOTS.length} bones · ${report.convention} rig · ${report.rawHeight.toFixed(2)}m`;
}

async function selectCharacter(preset: CharacterPreset): Promise<boolean> {
  activePresetId = preset.id;
  charAvatar.textContent = preset.avatar;
  renderLibraryCards();
  const success = await loadCharacterUrl(`${BASE}${preset.path}`, preset.name, false);
  if (success) {
    charAvatar.textContent = preset.avatar;
    renderLibraryCards();
  }
  return success;
}

function renderLibraryCards(filter = currentCategoryFilter): void {
  currentCategoryFilter = filter;
  if (!libraryCardsGrid) return;
  libraryCardsGrid.innerHTML = "";

  const presets =
    filter === "all"
      ? CHARACTER_LIBRARY
      : CHARACTER_LIBRARY.filter((p) => p.category.toLowerCase() === filter.toLowerCase());

  for (const preset of presets) {
    const isActive = activePresetId === preset.id;
    const card = document.createElement("div");
    card.className = `library-card ${isActive ? "active" : ""}`;
    card.style.setProperty("--card-accent", preset.accent);
    card.innerHTML = `
      <div class="library-card-avatar" style="background: ${preset.accent}1a; color: ${preset.accent}; border: 1px solid ${preset.accent}4d;">
        <span>${preset.avatar}</span>
      </div>
      <div class="library-card-body">
        <div class="library-card-header">
          <h3 class="library-card-title">${preset.name}</h3>
          <span class="library-card-category">${preset.category}</span>
        </div>
        <div class="library-card-badge">${preset.badge}</div>
        <p class="library-card-desc">${preset.description}</p>
        <button type="button" class="btn small library-card-btn ${isActive ? "active-btn" : "primary"}" data-preset-id="${preset.id}">
          ${isActive ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Active Rig` : "Select Rig"}
        </button>
      </div>
    `;

    const btn = card.querySelector<HTMLButtonElement>("button");
    btn?.addEventListener("click", async () => {
      if (!isActive) {
        btn.disabled = true;
        btn.textContent = "Loading…";
        await selectCharacter(preset);
        charLibraryModal.close();
      }
    });

    libraryCardsGrid.appendChild(card);
  }
}

async function useBundledCharacter(): Promise<void> {
  const loaded = await selectCharacter(DEFAULT_CHARACTER_PRESET);
  if (!loaded) useMannequin();
}

function useMannequin(): void {
  if (!mocap) return;
  revokeCharacterUrl();
  disposeCharacter();
  mocap.setTarget(null);
  clearTake();
  charInfo.dataset.state = "mannequin";
  charName.textContent = "Built-in mannequin";
  charDetail.textContent = `${BONE_SLOTS.length}/${BONE_SLOTS.length} bones · built in code`;
  charAvatar.textContent = "SK";
  charReset.hidden = true;
  setStatus("ok", `built-in mannequin · ${activeDelegate} · on-device`);
}

function disposeCharacter(): void {
  character?.dispose?.();
  character = null;
}

function revokeCharacterUrl(): void {
  if (characterUrl) {
    URL.revokeObjectURL(characterUrl);
    characterUrl = null;
  }
}

/* ---------------------------- takes ------------------------------- */

function toggleRecord(): void {
  if (!mocap) return;
  if (mocap.recorder.active) {
    const recorded = mocap.stopRecording();
    recBtn.classList.remove("recording");
    recBadge.hidden = true;
    if (!recorded) {
      setStatus("error", "nothing to save — play a clip with a person in frame");
      return;
    }
    take = recorded;
    statTake.textContent = `${recorded.duration.toFixed(1)} s`;
    takeNote.textContent = `${recorded.duration.toFixed(1)} s on ${recorded.bones} bones. Export it as a .glb, or record another take.`;
    setStatus("ok", `take recorded · ${recorded.duration.toFixed(1)}s · ${recorded.bones} bones`);
    updateTakeButtons();
    return;
  }

  setMode("character");
  clearTake();
  mocap.startRecording();
  recBtn.classList.add("recording");
  recBadge.hidden = false;
  recBadgeText.textContent = "recording · 0.0s";
  setStatus("ok", "recording the take…");
}

function clearTake(): void {
  take = null;
  statTake.textContent = "—";
  takeNote.textContent =
    "Record a take, then export the character and its animation as one .glb — it opens already animated in Blender, Unity or Unreal.";
  updateTakeButtons();
}

function updateTakeButtons(): void {
  glbBtn.disabled = !take;
}

async function exportTake(): Promise<void> {
  if (!mocap || !take) return;
  const labelEl = glbBtn.querySelector("span") ?? glbBtn;
  const prevLabel = labelEl.textContent ?? "Animated .glb";
  glbBtn.disabled = true;
  labelEl.textContent = "Exporting…";
  setStatus("boot", "preparing .glb export…");
  try {
    const blob = await exportGlb(mocap.target, take.clip, (stage) => {
      labelEl.textContent = stage;
      setStatus("boot", stage);
    });
    downloadBlob(blob, timestampedName("glb"));
    setStatus("ok", `exported ${(blob.size / 1024).toFixed(0)} kB · ${take.bones} animated bones`);
  } catch (error) {
    console.error(error);
    setStatus("error", "export failed — " + message(error));
  } finally {
    labelEl.textContent = prevLabel;
    updateTakeButtons();
  }
}

async function toggleVideoExport(format: "webm" | "mp4" = "webm"): Promise<void> {
  if (!scene) return;
  const activeBtn = format === "mp4" ? mp4Btn : vidBtn;
  const otherBtn = format === "mp4" ? vidBtn : mp4Btn;

  if (canvasRecorder.active) {
    activeBtn.disabled = true;
    otherBtn.disabled = true;
    try {
      const res = await canvasRecorder.stop();
      downloadBlob(res.blob, timestampedName(res.extension));
      setStatus("ok", `video saved · ${(res.blob.size / 1048576).toFixed(1)} MB (${res.extension.toUpperCase()})`);
    } catch (error) {
      setStatus("error", "video export failed — " + message(error));
    } finally {
      scene.setRecordingMode(false);
      vidBtn.textContent = "Video .webm";
      mp4Btn.textContent = "Video .mp4";
      vidBtn.disabled = false;
      mp4Btn.disabled = false;
    }
    return;
  }

  setMode("character");
  // Set 1x pixel ratio during recording so high-DPI laptops encode smooth 30 fps without stutter
  scene.setRecordingMode(true);
  canvasRecorder.start(scene.renderer.domElement, format);
  activeBtn.textContent = "Stop & save";
  otherBtn.disabled = true;
  setStatus("ok", `recording 3D view as ${format.toUpperCase()}…`);
}

/* --------------------------- visual controls ---------------------- */

function updatePerfUI(): void {
  const profile = PERF_PROFILES[perfMode];
  perfModeLabel.textContent = perfIsAuto ? `${profile.label} (auto)` : profile.label;
  document.querySelectorAll<HTMLButtonElement>("[data-perf]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.perf === perfMode);
  });
}

function setPerformanceMode(next: PerformanceMode): void {
  perfMode = next;
  perfIsAuto = false;
  try {
    localStorage.setItem(PERF_STORAGE_KEY, next);
  } catch {
    /* ignore storage errors */
  }
  const profile = PERF_PROFILES[next];
  scene?.setPerformanceMode(next);
  mocap?.setLowEndSmoothing(profile.lowEndSmooth);
  if (landmarker) {
    void landmarker.setOptions({ numPoses: profile.maxPoses }).catch(() => {
      /* ignore if runtime rejects dynamic update */
    });
  }
  updatePerfUI();
  setStatus("ok", `performance mode: ${profile.label}`);
}

function wireLook(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-perf]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.perf as PerformanceMode | undefined;
      if (next === "low" || next === "medium" || next === "high") setPerformanceMode(next);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-camera]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll<HTMLButtonElement>("[data-camera]").forEach((other) => {
        other.classList.toggle("active", other === button);
      });
      scene?.setCamera((button.dataset.camera as CameraView) ?? "front");
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((other) => {
        other.classList.toggle("active", other === button);
      });
      scene?.setTheme((button.dataset.theme as ThemeName) ?? "studio");
    });
  });

  orbitBtn.addEventListener("click", () => {
    const on = orbitBtn.getAttribute("aria-pressed") !== "true";
    orbitBtn.setAttribute("aria-pressed", String(on));
    orbitBtn.classList.toggle("active", on);
    scene?.setOrbit(on);
  });

  optFloor.addEventListener("change", () => scene?.setFloorVisible(optFloor.checked));
  optMirror.addEventListener("change", () => {
    mirror = optMirror.checked;
  });

  const syncSmooth = (): void => {
    const value = Number(smooth.value);
    smooth.style.setProperty("--fill", `${value}%`);
    smoothVal.textContent = value < 34 ? "Crisp" : value < 67 ? "Balanced" : "Smooth";
  };
  smooth.addEventListener("input", () => {
    mocap?.setSmoothing(Number(smooth.value) / 100);
    syncSmooth();
  });
  syncSmooth();

  resetPose.addEventListener("click", () => {
    mocap?.rest();
    setStatus("ok", "character back in its bind pose");
  });
}

/* --------------------------- DOM wiring -------------------------- */

video.addEventListener("loadedmetadata", () => {
  if (!video.videoWidth || !video.videoHeight) return;
  aspect = video.videoWidth / video.videoHeight;
  overlay.width = video.videoWidth;
  overlay.height = video.videoHeight;
  clearOverlay();
  resizeScene();
});

video.addEventListener("play", updateTransport);
video.addEventListener("pause", updateTransport);
video.addEventListener("timeupdate", updateTransport);

playBtn.addEventListener("click", () => {
  if (!hasSource) return;
  if (video.paused) void video.play();
  else video.pause();
});

scrub.addEventListener("pointerdown", () => {
  scrubbing = true;
});
scrub.addEventListener("pointerup", () => {
  scrubbing = false;
});
scrub.addEventListener("input", () => {
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  video.currentTime = (Number(scrub.value) / 1000) * duration;
  scrubFill.style.width = `${Number(scrub.value) / 10}%`;
});

loopBtn.addEventListener("click", () => {
  const on = loopBtn.getAttribute("aria-pressed") !== "true";
  loopBtn.setAttribute("aria-pressed", String(on));
  video.loop = on;
});

const SPEEDS = [0.5, 1, 1.25, 1.5, 2];
speedVal.addEventListener("click", () => {
  const current = Number(speed.value) || 1;
  const idx = SPEEDS.indexOf(current);
  const next = SPEEDS[(idx + 1) % SPEEDS.length] || 1;
  speed.value = String(next);
  video.playbackRate = next;
  speedVal.textContent = `Speed ${next}x`;
});

speed.addEventListener("input", () => {
  const rate = Number(speed.value);
  video.playbackRate = rate;
  speedVal.textContent = `Speed ${rate}x`;
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) {
    loadFile(file);
    setMode("split");
  }
});

charFile.addEventListener("change", () => {
  const file = charFile.files?.[0];
  if (file) void loadCharacterFile(file);
  charFile.value = "";
});

openLibraryBtn.addEventListener("click", () => {
  renderLibraryCards();
  charLibraryModal.showModal();
});
openLibraryTopBtn.addEventListener("click", () => {
  renderLibraryCards();
  charLibraryModal.showModal();
});
closeLibraryBtn.addEventListener("click", () => charLibraryModal.close());
charLibraryModal.addEventListener("click", (event) => {
  if (event.target === charLibraryModal) charLibraryModal.close();
});

modalCharFile.addEventListener("change", () => {
  const file = modalCharFile.files?.[0];
  if (file) {
    void loadCharacterFile(file);
    charLibraryModal.close();
  }
  modalCharFile.value = "";
});

document.querySelectorAll<HTMLButtonElement>("[data-category-filter]").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll("[data-category-filter]").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    renderLibraryCards(tab.dataset.categoryFilter ?? "all");
  });
});

charReset.addEventListener("click", () => void useBundledCharacter());
recBtn.addEventListener("click", () => toggleRecord());
glbBtn.addEventListener("click", () => void exportTake());
vidBtn.addEventListener("click", () => void toggleVideoExport("webm"));
mp4Btn.addEventListener("click", () => void toggleVideoExport("mp4"));

camBtn.addEventListener("click", () => void toggleCamera());
emptyCam.addEventListener("click", () => void toggleCamera());
emptyPick.addEventListener("click", () => fileInput.click());
viewTrace.addEventListener("click", () => setMode("trace"));
viewSplit.addEventListener("click", () => setMode("split"));
viewChar.addEventListener("click", () => setMode("character"));

stage.addEventListener("dragover", (event) => {
  event.preventDefault();
  stage.classList.add("dragging");
});
stage.addEventListener("dragleave", () => stage.classList.remove("dragging"));
stage.addEventListener("drop", (event) => {
  event.preventDefault();
  stage.classList.remove("dragging");
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  if (isCharacterFile(file)) void loadCharacterFile(file);
  else if (file.type.startsWith("video/")) {
    loadFile(file);
    setMode("split");
  } else setStatus("error", "drop a video to animate, or a .glb character to animate with it");
});

/** `.glb` / `.gltf`, by extension or by mime — drag & drop often has no type. */
function isCharacterFile(file: File): boolean {
  return /\.(glb|gltf)$/i.test(file.name) || file.type === "model/gltf-binary" || file.type === "model/gltf+json";
}

for (const element of [optSkeleton, optPoints, optFace, optFaceMotion]) {
  element.addEventListener("change", () => {
    if (element === optFace) optFaceMotion.checked = optFace.checked;
    if (element === optFaceMotion) optFace.checked = optFaceMotion.checked;
    if (!optSkeleton.checked && !optPoints.checked) clearOverlay();
    else renderOverlay(lastPoses);
  });
}

new ResizeObserver(() => {
  if (mode !== "trace") resizeScene();
}).observe(stage);

sampleBtn.addEventListener("click", () => {
  void loadSample(selectedSample);
});
emptySample.addEventListener("click", () => {
  const key = emptySample.getAttribute("data-sample") || "workout";
  void loadSample(key);
});

document.addEventListener("click", (e) => {
  const target = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-sample]");
  if (target && target !== sampleBtn && target !== emptySample) {
    void loadSample(target.getAttribute("data-sample") || "workout");
  }
});

returnHomeBtn.addEventListener("click", () => returnHome());
brandLogo.addEventListener("click", () => returnHome());
brandLogo.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    returnHome();
  }
});

/* -------------------------- become an app ------------------------- */

/** The Chromium-only install event; Safari and Firefox do not fire it. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let installPrompt: InstallPromptEvent | null = null;

function offerInstall(): void {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) return;

  // iOS has no install prompt event at all, only Share → Add to Home Screen,
  // so the button is shown there and explains itself when pressed.
  const apple = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (apple) installBtn.hidden = false;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event as InstallPromptEvent;
    installBtn.hidden = false;
  });

  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    installBtn.hidden = true;
    installHint.hidden = true;
    setStatus("ok", "installed · works offline");
  });

  installBtn.addEventListener("click", async () => {
    if (!installPrompt) {
      installHint.innerHTML = apple
        ? "To keep Skelo as an app: tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. It opens full screen and works offline."
        : "To keep Skelo as an app: open your browser menu and choose <strong>Install</strong> (or <strong>Add to Home screen</strong>). It then opens full screen and works offline.";
      installHint.hidden = false;
      return;
    }
    installBtn.disabled = true;
    try {
      await installPrompt.prompt();
      await installPrompt.userChoice;
    } finally {
      installPrompt = null;
      installBtn.disabled = false;
    }
  });
}

/**
 * The build writes `sw.js` next to the app, precaching every file that came out
 * of it, so a second visit works with the network off. Registration is
 * production-only: a dev server serves unhashed modules that must not be
 * cached behind the developer's back.
 */
function registerOffline(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(`${BASE}sw.js`)
      .catch((error) => console.warn("offline cache unavailable:", error));
  });
}

/**
 * The service worker precaches the shell; this hands it the two big runtime
 * files (`/wasm/…`, `/models/…`) that this browser actually loaded. Without it
 * a first visit would only be offline-capable for the shell, and the pose
 * runtime would have to be discovered on a second visit.
 */
function warmOfflineCache(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready.then((registration) => {
    const urls = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.startsWith(location.origin))
      .map((name) => name.slice(location.origin.length))
      .filter((path) => path.startsWith("/wasm/") || path.startsWith("/models/"));
    if (urls.length > 0) registration.active?.postMessage({ type: "warm", urls });
  });
}

offerInstall();
registerOffline();

window.addEventListener("beforeunload", () => {
  cancelAnimationFrame(rafId);
  stopCamera();
  revokeObjectUrl();
  revokeCharacterUrl();
  mocap?.dispose();
  scene?.dispose();
  landmarker?.close();
});

/* ---------------------------- helpers ---------------------------- */

/**
 * Seconds between video frames, following the media clock — including the wrap
 * when a looping clip starts over.
 */
function sourceDelta(currentTime: number): number {
  const previous = lastSourceTime;
  lastSourceTime = currentTime;
  if (previous < 0) return 1 / 30;
  let delta = currentTime - previous;
  if (delta <= 0) {
    const duration = video.duration;
    delta = Number.isFinite(duration) && duration > 0 ? delta + duration : 1 / 30;
  }
  return Math.min(Math.max(delta, 1 / 240), 0.5);
}

function clearOverlay(): void {
  const context = overlay.getContext("2d");
  context?.clearRect(0, 0, overlay.width, overlay.height);
}

function resetTracking(): void {
  lastPoses = [];
  statPoses.textContent = "0";
  statTracked.textContent = "0";
  statQuality.textContent = "—";
  tracking = { subject: -1, quality: 0, lost: true };
  mocap?.reset();
  clearOverlay();
}

function setStatus(state: "boot" | "ok" | "error", text: string): void {
  statusEl.dataset.state = state;
  statusText.textContent = text;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
