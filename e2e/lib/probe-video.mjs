/**
 * Read a video back through the browser's own decoder and report what is
 * actually in it: frame size, length, and how much the picture changes between
 * the start and the end.
 *
 * Every clip that reaches the app goes through here — the one the harness
 * generates from a photo, and one handed in with `VIDEO=`. A clip that will not
 * decode, or that holds a single frame repeated, is not something the app can
 * track, and the app says so much later and somewhere else: "no poses", or "the
 * person barely moved". Checking here names the real cause instead.
 *
 * The `expect` and `requireMotion` options are for the caller that *made* the
 * clip and knows what it should be. A user-supplied clip is only described, not
 * judged: its motion depends on what the person in it was doing.
 */

/**
 * @param {import('playwright-core').Browser} browser
 * @param {object} options
 * @param {string} options.base64        the file, base64-encoded
 * @param {string} [options.mime]
 * @param {{ width: number, height: number }} [options.expect] thrown on if the clip is another size
 * @param {number} [options.requireMotion] mean pixel change (0–255) below which to throw
 * @returns {Promise<{width: number, height: number, duration: number, meanChange: number}>}
 */
export async function probeVideo(browser, { base64, mime = "video/webm", expect, requireMotion } = {}) {
  const page = await browser.newPage();
  try {
    const result = await page.evaluate(
      async ({ data, mime, expect, requireMotion }) => {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes], { type: mime }));

        const el = document.createElement("video");
        el.muted = true;
        el.playsInline = true;
        try {
          await new Promise((res, rej) => {
            el.onloadedmetadata = () => res();
            el.onerror = () =>
              rej(new Error(`the clip does not decode (${el.error?.message ?? "no reason given"})`));
            el.src = url;
          });

          if (!el.videoWidth || !el.videoHeight) throw new Error("the clip has no video track");

          // A WebM written by MediaRecorder — a screen recording, or the clip
          // this harness generates — carries no duration element, and the
          // element reports Infinity until it has read the file to the end.
          // Seeking past the end forces that read. Without this, a perfectly
          // good clip looks like a clip of unknown length.
          if (!Number.isFinite(el.duration) || el.duration <= 0) {
            await new Promise((res) => {
              const done = () => res();
              el.ondurationchange = () => Number.isFinite(el.duration) && done();
              el.onseeked = done;
              setTimeout(done, 5000);
              el.currentTime = 1e6;
            });
          }
          const duration = el.duration;
          if (!Number.isFinite(duration) || duration <= 0) {
            throw new Error(`the clip reports no usable duration (${duration})`);
          }

          if (expect && (Math.abs(el.videoWidth - expect.width) > 1 || Math.abs(el.videoHeight - expect.height) > 1)) {
            throw new Error(`the clip is ${el.videoWidth}×${el.videoHeight}, wanted ${expect.width}×${expect.height}`);
          }

          // Compare the two ends of the clip, pixel by pixel, at thumbnail size.
          const thumb = document.createElement("canvas");
          thumb.width = 64;
          thumb.height = 64;
          const ctx = thumb.getContext("2d", { willReadFrequently: true });
          const frameAt = async (t) => {
            await new Promise((res) => {
              const done = () => res();
              el.onseeked = done;
              el.currentTime = t;
              // A clip whose clock cannot be moved is itself a finding, but
              // comparing two frames of the same instant would look like "no
              // movement", so give up on the seek and look anyway.
              setTimeout(done, 5000);
            });
            ctx.drawImage(el, 0, 0, 64, 64);
            return ctx.getImageData(0, 0, 64, 64).data;
          };

          const first = await frameAt(duration * 0.15);
          const last = await frameAt(duration * 0.85);
          let difference = 0;
          for (let i = 0; i < first.length; i++) difference += Math.abs(first[i] - last[i]);
          const meanChange = difference / first.length;

          if (requireMotion !== undefined && meanChange < requireMotion) {
            throw new Error(
              `the clip barely moves (mean pixel change ${meanChange.toFixed(2)} of 255, ` +
                `wanted ${requireMotion})`,
            );
          }

          return {
            width: el.videoWidth,
            height: el.videoHeight,
            duration: Number(duration.toFixed(2)),
            meanChange: Number(meanChange.toFixed(2)),
          };
        } catch (err) {
          return { error: String(err.message ?? err) };
        } finally {
          el.pause();
          el.removeAttribute("src");
          URL.revokeObjectURL(url);
        }
      },
      { data: base64, mime, expect, requireMotion },
    );

    if (result.error) throw new Error(result.error);
    return result;
  } finally {
    await page.close();
  }
}
