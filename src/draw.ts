import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

/**
 * A skeleton edge between two landmark indices. Structurally identical to
 * MediaPipe's internal `Connection`, which the package does not export.
 */
export interface Connection {
  start: number;
  end: number;
}

/** Landmarks 0–10 are the face; 11–32 are the body. */
export const FACE_LANDMARK_MAX = 10;

/** Below this visibility a landmark is treated as lost and not drawn. */
const HIDDEN = 0.25;

export interface DrawOptions {
  skeleton: boolean;
  points: boolean;
  face: boolean;
}

/**
 * Draw every detected pose onto one canvas, clearing it first.
 * Confidence is shown as colour (green confident → red lost) and as
 * solid vs. hollow joints, which makes occlusion visible at a glance.
 *
 * Landmark x/y are normalised 0..1, so they map straight onto the canvas.
 */
export function drawPoses(
  canvas: HTMLCanvasElement,
  poses: NormalizedLandmark[][],
  connections: Connection[],
  opts: DrawOptions,
  videoAspect?: number,
): number {
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // The video is shown with `object-fit: contain`, so a portrait clip leaves
  // bars inside the canvas. Map the landmarks onto the picture itself, not
  // onto the whole canvas, or the skeleton drifts sideways and stretches.
  const rect = { x: 0, y: 0, w, h };
  if (videoAspect && videoAspect > 0 && Number.isFinite(videoAspect)) {
    const canvasAspect = w / h;
    if (canvasAspect > videoAspect) {
      rect.w = h * videoAspect;
      rect.x = (w - rect.w) / 2;
    } else {
      rect.h = w / videoAspect;
      rect.y = (h - rect.h) / 2;
    }
  }

  // Scale line weights with resolution so it looks right at any size.
  const unit = Math.max(2, w / 240);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  let tracked = 0;

  for (const landmarks of poses) {
    for (let i = 0; i < landmarks.length; i++) {
      if ((landmarks[i].visibility ?? 1) >= 0.5) tracked++;
    }

    if (opts.skeleton) {
      drawSkeleton(ctx, landmarks, connections, opts, rect, unit);
    }
    if (opts.points) {
      drawPoints(ctx, landmarks, opts, rect, unit);
    }
  }

  return tracked;
}

function isFacePair(c: Connection): boolean {
  return c.start <= FACE_LANDMARK_MAX && c.end <= FACE_LANDMARK_MAX;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  landmarks: NormalizedLandmark[],
  connections: Connection[],
  opts: DrawOptions,
  rect: Rect,
  unit: number,
): void {
  for (const c of connections) {
    const a = landmarks[c.start];
    const b = landmarks[c.end];
    if (!a || !b) continue;
    if (!opts.face && isFacePair(c)) continue;

    const vis = Math.min(a.visibility ?? 1, b.visibility ?? 1);
    if (vis < HIDDEN) continue;

    ctx.strokeStyle = confidenceColor(vis);
    ctx.lineWidth = unit * (0.7 + vis * 0.9);
    ctx.beginPath();
    ctx.moveTo(rect.x + a.x * rect.w, rect.y + a.y * rect.h);
    ctx.lineTo(rect.x + b.x * rect.w, rect.y + b.y * rect.h);
    ctx.stroke();
  }
}

function drawPoints(
  ctx: CanvasRenderingContext2D,
  landmarks: NormalizedLandmark[],
  opts: DrawOptions,
  rect: Rect,
  unit: number,
): void {
  for (let i = 0; i < landmarks.length; i++) {
    const isFace = i <= FACE_LANDMARK_MAX;
    if (isFace && !opts.face) continue;

    const p = landmarks[i];
    const vis = p.visibility ?? 1;
    if (vis < HIDDEN) continue;

    const x = rect.x + p.x * rect.w;
    const y = rect.y + p.y * rect.h;
    const r = unit * (isFace ? 0.5 : 1) * (0.7 + vis * 0.5);

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);

    if (vis >= 0.5) {
      ctx.fillStyle = confidenceColor(vis);
      ctx.fill();
    } else {
      // Uncertain joint: hollow ring reads as "guessing".
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fill();
      ctx.strokeStyle = confidenceColor(vis);
      ctx.lineWidth = unit * 0.5;
      ctx.stroke();
    }
  }
}

function confidenceColor(vis: number): string {
  // 0.25 → red (hue 0), 0.9+ → green (hue 130).
  const t = clamp((vis - HIDDEN) / (0.9 - HIDDEN), 0, 1);
  return `hsl(${(t * 130).toFixed(0)} 90% 58%)`;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
