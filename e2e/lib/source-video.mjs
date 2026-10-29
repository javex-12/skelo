/**
 * Where the person in the test comes from.
 *
 * By default the checks synthesise a clip from `fixtures/person.jpg`: a real
 * photo of a real person, moved about by a canvas, recorded by the browser. That
 * is enough to prove the retarget follows the data's joint lines, and it needs
 * nothing but the repo.
 *
 * It is not enough to prove the app survives *your* footage. A phone clip is a
 * different container and codec, it is often rotated by metadata, the person
 * moves faster than any canvas animation, and they may be cropped or partly out
 * of frame. So `VIDEO=/path/to/clip.mp4` puts a real recording through the app's
 * real file input instead, and everything downstream is unchanged:
 *
 *     VIDEO=~/movement.mp4 node e2e/character.mjs
 *     VIDEO=~/movement.mov node e2e/detect.mjs
 *
 * The file is described before the app ever sees it — which codec decoded, at
 * what size and length, and how much the picture changes — because "the clip is
 * fine but the app found nobody" and "the clip never decoded" are very different
 * problems, and the app's own failure messages cannot tell them apart.
 */
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { MOTIONS, makePersonVideo } from "./make-video.mjs";
import { probeVideo } from "./probe-video.mjs";

/** Browsers dispatch on the type, not the extension, so map the common ones. */
const MIME_BY_EXTENSION = {
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".ogg": "video/ogg",
  ".mkv": "video/x-matroska",
};

/**
 * @param {import('playwright-core').Browser} browser
 * @param {object} options
 * @param {string} [options.video]  a real recording to use instead of generating one
 * @param {string} options.image    the photo the generated clip is drawn from
 * @param {number} [options.ms]     length of the generated clip
 * @param {number} [options.fps]
 * @param {(ctx: CanvasRenderingContext2D, t: number, w: number, h: number, img: HTMLImageElement) => void} [options.motion]
 * @returns {Promise<{ bytes: Buffer, name: string, mime: string, origin: string, probe: object|null }>}
 */
export async function sourceVideo(browser, { video, image, ms, fps, motion = MOTIONS.nudge } = {}) {
  if (!video) {
    const bytes = await makePersonVideo(browser, readFileSync(image).toString("base64"), { ms, fps, motion });
    return { bytes, name: "person.webm", mime: "video/webm", origin: "generated", probe: null };
  }

  const mime = MIME_BY_EXTENSION[extname(video).toLowerCase()];
  if (!mime) {
    throw new Error(
      `VIDEO=${video}: unknown extension ${extname(video) || "(none)"} — ` +
        `use one of ${Object.keys(MIME_BY_EXTENSION).join(", ")}`,
    );
  }

  const bytes = readFileSync(video);
  if (bytes.length < 1024) throw new Error(`VIDEO=${video}: only ${bytes.length} bytes, that is not a video`);

  // Decoded here rather than left to the app: if this throws, the clip is the
  // problem and the app's "no poses" would be a misleading place to find out.
  const probe = await probeVideo(browser, { base64: bytes.toString("base64"), mime });
  console.log("SOURCE_VIDEO_FILE:", video, bytes.length, "bytes ·", JSON.stringify(probe));

  return { bytes, name: basename(video), mime, origin: "file", probe };
}
