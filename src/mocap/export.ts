import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import type { PoseTarget } from "./retarget";

/**
 * Takes the motion out of Skelo in a form something else can use.
 *
 * `MotionRecorder` samples the character's bone rotations every frame and
 * turns them into a Three.js `AnimationClip`. `exportGlb` then writes the
 * character *and* that clip as one `.glb`, so the result opens in Blender,
 * Unity or any glTF viewer already animated — the mocap goes out the way it
 * came in.
 */

/** Safety valve: at 60 fps this is a bit over a minute of motion. */
const MAX_SAMPLES = 4000;

export interface RecordedMotion {
  clip: THREE.AnimationClip;
  /** How many bones the clip drives. */
  bones: number;
  duration: number;
}

export class MotionRecorder {
  private nodes: THREE.Object3D[] = [];
  private times: number[] = [];
  private values: Map<THREE.Object3D, number[]> = new Map();
  private clock = 0;
  private recording = false;
  private full = false;

  get active(): boolean {
    return this.recording;
  }

  get samples(): number {
    return this.times.length;
  }

  get duration(): number {
    return this.clock;
  }

  /** True once the buffer is full and `sample` is discarding frames. */
  get saturated(): boolean {
    return this.full;
  }

  start(target: PoseTarget): void {
    this.nodes = Object.values(target.bones).filter((b): b is THREE.Object3D => Boolean(b));
    this.times = [];
    this.values = new Map();
    this.clock = 0;
    this.recording = true;
    this.full = false;
    this.sample(target, 0);
  }

  /**
   * Record one frame. `dt` comes from the render loop rather than a wall clock,
   * so the clip keeps the source video's timing even when inference is slower
   * than playback.
   */
  sample(target: PoseTarget, dt: number): void {
    if (!this.recording) return;
    if (this.times.length >= MAX_SAMPLES) {
      this.full = true;
      return;
    }
    this.clock += dt;
    this.times.push(this.clock);
    for (const node of this.nodes) {
      const q = node.quaternion;
      const sink = this.values.get(node);
      if (sink) sink.push(q.x, q.y, q.z, q.w);
      else this.values.set(node, [q.x, q.y, q.z, q.w]);
    }
    void target;
  }

  /** Finish recording. Returns null when there is not enough motion to bother. */
  stop(name: string): RecordedMotion | null {
    this.recording = false;
    if (this.times.length < 2 || this.nodes.length === 0) return null;

    // Turns recorded as a single pose would be an empty clip; drop them.
    const tracks: THREE.KeyframeTrack[] = [];
    for (const node of this.nodes) {
      const values = this.values.get(node);
      if (!values || values.length < 8) continue;
      tracks.push(new THREE.QuaternionKeyframeTrack(`${node.name}.quaternion`, [...this.times], values));
    }
    if (tracks.length === 0) return null;

    const clip = new THREE.AnimationClip(name, this.clock, tracks);
    return { clip, bones: tracks.length, duration: this.clock };
  }
}

/**
 * Write a character plus its recorded motion as a single binary `.glb`.
 * Track names are matched against the exported hierarchy the same way the
 * glTF exporter resolves any animation, so the clip lands on the same bones.
 */
export async function exportGlb(
  target: PoseTarget,
  clip: THREE.AnimationClip,
  onProgress?: (stage: string) => void,
): Promise<Blob> {
  onProgress?.("preparing rig…");
  // Yield one paint frame so the button/status spinner renders before heavy serialization.
  await new Promise<void>((resolve) => setTimeout(resolve, 16));

  onProgress?.("encoding .glb…");
  const exporter = new GLTFExporter();
  const result = await exporter.parseAsync(target.root, {
    binary: true,
    animations: [clip],
    onlyVisible: false,
  });
  if (!(result instanceof ArrayBuffer) || result.byteLength === 0) {
    throw new Error("exporter did not return a valid binary .glb");
  }
  return new Blob([result], { type: "model/gltf-binary" });
}

const MP4_TYPES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=avc1",
  "video/mp4",
];

const WEBM_TYPES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

export interface VideoExportResult {
  blob: Blob;
  mimeType: string;
  extension: "mp4" | "webm";
}

/** Records the 3D canvas to a video file (MP4 or WebM), so a clip can be shared as-is. */
export class CanvasRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private chosenFormat: "mp4" | "webm" = "webm";

  static supported(canvas: HTMLCanvasElement): boolean {
    return (
      typeof MediaRecorder !== "undefined" &&
      typeof canvas.captureStream === "function" &&
      [...WEBM_TYPES, ...MP4_TYPES].some((type) => MediaRecorder.isTypeSupported(type))
    );
  }

  static isMp4Supported(): boolean {
    return typeof MediaRecorder !== "undefined" && MP4_TYPES.some((type) => MediaRecorder.isTypeSupported(type));
  }

  get active(): boolean {
    return this.recorder?.state === "recording";
  }

  start(canvas: HTMLCanvasElement, format: "webm" | "mp4" = "webm"): void {
    const list = format === "mp4" ? [...MP4_TYPES, ...WEBM_TYPES] : [...WEBM_TYPES, ...MP4_TYPES];
    const mimeType = list.find((type) => MediaRecorder.isTypeSupported(type));
    const isMp4 = mimeType?.startsWith("video/mp4") ?? false;
    this.chosenFormat = isMp4 ? "mp4" : "webm";

    const stream = canvas.captureStream(30);
    this.chunks = [];
    this.recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: 2_500_000,
    });
    this.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    this.recorder.start(250);
  }

  stop(): Promise<VideoExportResult> {
    const recorder = this.recorder;
    if (!recorder) return Promise.reject(new Error("not recording"));
    const format = this.chosenFormat;
    return new Promise((resolve, reject) => {
      recorder.onstop = () => {
        const mimeType = recorder.mimeType || (format === "mp4" ? "video/mp4" : "video/webm");
        resolve({
          blob: new Blob(this.chunks, { type: mimeType }),
          mimeType,
          extension: format,
        });
        this.chunks = [];
        this.recorder = null;
      };
      recorder.onerror = () => reject(new Error("recorder failed"));
      recorder.stop();
      recorder.stream.getTracks().forEach((t) => t.stop());
    });
  }
}

/** Hand a blob to the user as a download. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before dropping the blob.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** `skelo-2026-10-14-1030.glb` */
export function timestampedName(extension: string): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `skelo-${stamp}.${extension}`;
}
