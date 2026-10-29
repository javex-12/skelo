/**
 * Turn a still photo into a short video, inside the browser, so the app's real
 * file input can be fed a real video without shelling out to ffmpeg.
 *
 * Details that matter, all learned the hard way:
 *
 *  - It runs in its **own blank page**, not the app's. The app is booting a
 *    wasm pose model and, later, rendering WebGL through SwiftShader; when it
 *    hogs the compositor, `requestAnimationFrame` here fires a couple of times
 *    a second and the recorder captures no frames at all.
 *  - The canvas has to be painted *before* `captureStream` is called. A canvas
 *    that has never been rasterised yields a stream with a WebM header and no
 *    frames, so the video arrives empty and the demuxer refuses it.
 *  - Frames are pushed one at a time (`captureStream(0)` + `requestFrame`) and
 *    paced by a real timer, rather than left to the compositor. A starved page
 *    otherwise records two frames out of a three-second animation, and the clip
 *    reaches the app with almost no movement in it.
 *  - The recording is only accepted once the bytes decode back into a video
 *    that **visibly moves**. That check lives in `probe-video.mjs`, the same
 *    one a user-supplied `VIDEO=` goes through, so there is one definition of
 *    what a usable clip is.
 *  - The person has to stay inside the frame, since pose detection needs the
 *    whole body.
 */
import { probeVideo } from "./probe-video.mjs";

/**
 * Mean pixel change (of 255) a generated clip has to show before it is worth
 * feeding to the app. Measured on this material: a still clip reads 0.4, the
 * `nudge` motion 8, `tiltAndBreathe` 23. Below this the clip is one frame
 * repeated, which the app accepts happily and which then fails much later as
 * "the person barely moved", pointing at the detector instead of the fixture.
 */
const MIN_MOTION = 1.5;

/** Default motion: tilt and breathe, which moves the skeleton's joint lines. */
function tiltAndBreathe(ctx, t, w, h, img) {
  ctx.save();
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate(Math.sin(t * 1.5) * 0.15);
  const zoom = 0.78 + Math.sin(t * 1.1) * 0.02;
  ctx.scale(zoom, zoom);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  ctx.restore();
}

export const MOTIONS = {
  /** Nudge side to side. Enough for "is a person detected at all". */
  nudge: (ctx, t, w, h, img) => {
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, Math.sin(t * 2) * 6, 0, w, h);
  },
  /** Tilt and breathe, so the joint directions really change. */
  tiltAndBreathe,
};

/**
 * Record a photo-driven clip in a page of its own.
 *
 * @param {import('playwright-core').Browser} browser
 * @param {string} imageBase64
 * @returns {Promise<Buffer>} the video bytes, guaranteed to decode and to move
 */
export async function makePersonVideo(
  browser,
  imageBase64,
  { ms = 3000, width = 480, fps = 8, motion = MOTIONS.nudge, attempts = 3 } = {},
) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const recorded = await recordPhotoClip(browser, imageBase64, { ms, width, fps, motion });
      const probe = await probeVideo(browser, {
        base64: recorded.base64,
        mime: recorded.mime,
        expect: { width: recorded.width, height: recorded.height },
        requireMotion: MIN_MOTION,
      });
      if (process.env.CLIP_REPORT) {
        console.log(
          `clip moved by ${probe.meanChange.toFixed(2)} px over ${probe.duration}s ` +
            `(${recorded.frames} frames drawn)`,
        );
      }
      return Buffer.from(recorded.base64, "base64");
    } catch (err) {
      lastError = err;
      console.warn(`makePersonVideo attempt ${attempt}/${attempts} failed: ${err.message}`);
    }
  }
  throw lastError;
}

/** Draw the animation into a canvas and record it. Bytes only, unvalidated. */
async function recordPhotoClip(browser, imageBase64, { ms, width, fps, motion }) {
  const page = await browser.newPage();
  try {
    const out = await page.evaluate(
      async ({ data, ms, width, fps, motionSource }) => {
        const draw = new Function("ctx", "t", "w", "h", "img", `return (${motionSource})(ctx, t, w, h, img);`);

        const img = new Image();
        img.src = "data:image/jpeg;base64," + data;
        await img.decode();

        const w = width;
        const h = Math.round((img.naturalHeight / img.naturalWidth) * w);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.style.cssText = "position:fixed;left:0;top:0";
        document.body.appendChild(canvas);
        const ctx = canvas.getContext("2d");

        // Warm-up: get the canvas rasterised, and let Chromium start the
        // compositor's frame production for it.
        for (const t of [0, 1 / 24, 2 / 24]) {
          draw(ctx, t, w, h, img);
          await new Promise((r) => requestAnimationFrame(r));
        }

        const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) =>
          MediaRecorder.isTypeSupported(m),
        );
        if (!mime) throw new Error("no webm MediaRecorder support");

        const stream = canvas.captureStream(0);
        const [track] = stream.getVideoTracks();
        // Frame rate 0 plus `requestFrame` means exactly the frames drawn go
        // into the file, at the times they were drawn. On the older, purely
        // compositor-driven path the clip is whatever the browser felt like
        // producing under load, which is not something a test can assert on.
        const manual = typeof track?.requestFrame === "function";

        const rec = new MediaRecorder(stream, { mimeType: mime });
        const chunks = [];
        rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        const done = new Promise((res) => (rec.onstop = res));
        rec.start();

        // Draw the whole clip, timed off the clock so the animation is
        // sampled the way a camera would sample it.
        const total = Math.max(8, Math.round((fps * ms) / 1000));
        const t0 = performance.now();
        let frames = 0;
        for (let i = 0; i < total; i++) {
          draw(ctx, (performance.now() - t0) / 1000, w, h, img);
          if (manual) track.requestFrame();
          frames++;
          await new Promise((res) => (manual ? setTimeout(res, 1000 / fps) : requestAnimationFrame(res)));
        }

        rec.stop();
        await done;
        stream.getTracks().forEach((t) => t.stop());
        canvas.remove();

        const blob = new Blob(chunks, { type: mime });
        if (blob.size < 4096) throw new Error(`recorder produced ${blob.size} bytes in ${frames} frames`);

        const bytes = new Uint8Array(await blob.arrayBuffer());
        let s = "";
        for (let i = 0; i < bytes.length; i += 8192) {
          s += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        return { base64: btoa(s), mime, width: w, height: h, frames };
      },
      { data: imageBase64, ms, width, fps, motionSource: motion.toString() },
    );
    return out;
  } finally {
    await page.close();
  }
}
