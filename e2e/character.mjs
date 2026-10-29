/**
 * End-to-end: give Skelo a real rigged .glb and a real video of a real person,
 * then check the character actually follows the person, bone by bone — and that
 * the animated .glb it exports contains that motion.
 *
 * Everything here goes through the app's own UI: the file input, the view
 * switch, the record button, the export button.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { MOTIONS } from "./lib/make-video.mjs";
import { sourceVideo } from "./lib/source-video.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const url = process.env.URL || "http://127.0.0.1:4173/?delegate=cpu";
const characterPath = process.env.CHARACTER || join(here, "fixtures", "Xbot.glb");
const imagePath = process.env.IMAGE || join(here, "fixtures", "person.jpg");
const givenVideoPath = process.env.VIDEO;
const outputPath = process.env.OUT || join(here, "out", "exported-take.glb");

/** Slots whose bone follows a joint line, so a direction check means something. */
const CHECKED_SLOTS = ["chest", "shoulderL", "forearmL", "thighL", "shinL", "thighR", "shinR"];

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ acceptDownloads: true });

// This page runs wasm inference on its main thread, behind a software renderer,
// so one processed frame can take seconds of wall clock and a click can sit
// queued behind it. Playwright's 30s default is short enough to give up on a
// click that the app simply has not got to yet.
page.setDefaultTimeout(180000);
page.setDefaultNavigationTimeout(180000);

const errors = [];
page.on("console", (m) => {
  // MediaPipe routes its own "INFO:" logs through console.error; not real errors.
  if (m.type() === "error" && !/^INFO:/.test(m.text())) errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => document.getElementById("status")?.dataset.state === "ok", undefined, {
  timeout: 120000,
});
await page.waitForFunction(() => Boolean(window.skelo), undefined, { timeout: 30000 });

/* ---------------------- 1. load a real character ------------------- */

await page.setInputFiles("#charFile", characterPath);
await page.waitForFunction(
  () => document.getElementById("charInfo")?.dataset.state === "loaded", undefined, { timeout: 60000 },
);

const report = await page.evaluate(() => ({
  name: document.getElementById("charName")?.textContent?.trim(),
  detail: document.getElementById("charDetail")?.textContent?.trim(),
  mode: window.skelo.state().mode,
  bones: window.skelo.state().bones,
  height: window.skelo.state().height,
  slots: window.skelo.slots(),
  status: document.getElementById("statusText")?.textContent?.trim(),
}));
console.log("CHARACTER:", JSON.stringify(report, null, 2));

/* ------------------- 2. feed it a real person video ---------------- */

// A still photo would only prove that one lucky pose lines up, so the generated
// source video tilts and breathes: the person's joint lines actually move.
//
// It is deliberately only 8 fps. A take is measured in video time, and under
// software rendering each frame costs seconds of wall clock, so a slow source
// is what lets a few minutes of test cover a couple of seconds of motion.
//
// `VIDEO=` replaces all of that with a real recording of a real person, which is
// the only way to test a phone clip's container, rotation and speed. The rest of
// the check is identical either way.
const source = await sourceVideo(browser, {
  video: givenVideoPath,
  image: imagePath,
  // Long enough that the clip's length is not close to the interval between two
  // processed frames: a clip about as long as that interval is sampled at
  // almost the same instant every time, and a person who is genuinely tilting
  // then looks like a person standing still.
  ms: 5000,
  fps: 8,
  motion: MOTIONS.tiltAndBreathe,
});
console.log("SOURCE_VIDEO_BYTES:", source.bytes.length, "·", source.origin);

await page.setInputFiles("#file", {
  name: source.name,
  mimeType: source.mime,
  buffer: source.bytes,
});

/** Everything the video element knows about itself, for failure reports. */
const videoState = () =>
  page.evaluate(() => {
    const v = document.getElementById("video");
    return {
      readyState: v.readyState,
      paused: v.paused,
      currentTime: Number(v.currentTime.toFixed(2)),
      duration: Number.isFinite(v.duration) ? Number(v.duration.toFixed(2)) : String(v.duration),
      size: [v.videoWidth, v.videoHeight],
      error: v.error?.message ?? null,
      status: document.getElementById("statusText")?.textContent,
    };
  });

try {
  await page.waitForFunction(
    () => Number(document.getElementById("statPoses")?.textContent || 0) >= 1,
    undefined,
    { timeout: 120000 },
  );
} catch (err) {
  console.error("NO_POSES:", JSON.stringify(await videoState()));
  // The clip itself decoded before it got here (see `sourceVideo`), so an empty
  // frame is about the person in it: pose detection needs the whole body, at a
  // usable size, inside the picture.
  console.error(
    source.origin === "file"
      ? `the clip ${source.name} decoded but no person was found in it — the detector needs a ` +
          `whole body, arms and legs visible, filling a good part of the frame`
      : "the generated clip produced no poses",
  );
  throw err;
}

/* --------------- 3. does the character follow the person? ---------- */

/**
 * Sample the retarget a few times: for every bone that follows a joint line, the
 * direction the character's bone points must match the direction the video's
 * joints asked for.
 */
async function measure() {
  return page.evaluate((slots) => {
    return slots
      .map((slot) => {
        const got = window.skelo.direction(slot);
        const want = window.skelo.aim(slot);
        if (!got || !want) return { slot, error: "no direction" };
        const dot = got[0] * want[0] + got[1] * want[1] + got[2] * want[2];
        const angle = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
        return { slot, angle, got, want };
      })
      .filter((r) => r.slot);
  }, CHECKED_SLOTS);
}

/** Wait until a new video frame has actually been through the pipeline. */
async function waitForFreshFrame(timeout = 180000) {
  const seen = await page.evaluate(() => window.skelo.state().frames);
  await page.waitForFunction((prev) => window.skelo.state().frames > prev, seen, { timeout, polling: 250 });
  return page.evaluate(() => window.skelo.state().frames);
}

/** How far a direction swung across the samples, in degrees. */
function swing(rows, pick) {
  const vectors = rows.map(pick).filter(Boolean);
  let max = 0;
  for (let i = 0; i < vectors.length; i++) {
    for (let j = i + 1; j < vectors.length; j++) {
      const [a, b] = [vectors[i], vectors[j]];
      const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      max = Math.max(max, (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI);
    }
  }
  return Number(max.toFixed(2));
}

const personSwing = (rows) => swing(rows, (s) => s.find((r) => r.slot === "chest")?.want);
const characterSwing = (rows) => swing(rows, (s) => s.find((r) => r.slot === "chest")?.got);

// The source clip loops, and how far it advances between two processed frames
// depends on how loaded the machine is. A fixed number of samples can therefore
// land on the same instant of the stride every time and see no movement at all —
// which says nothing about whether the character follows the person. Sample
// until the person has actually moved, or until the cap, and report how much of
// the video that took.
const samples = [];
const videoTimes = [];
for (let i = 0; i < 12; i++) {
  await waitForFreshFrame();
  samples.push(await measure());
  videoTimes.push(await page.evaluate(() => window.skelo.state().videoTime));
  const seen = Math.max(personSwing(samples), characterSwing(samples));
  const phases = new Set(videoTimes.map((t) => t.toFixed(2))).size;
  if (i >= 5 && seen >= 4 && phases >= 3) break;
}
console.log("SAMPLES:", samples.length, "· video clock:", JSON.stringify(videoTimes));
const worstBySlot = {};
for (const sample of samples) {
  for (const row of sample) {
    if (row.error) continue;
    if (worstBySlot[row.slot] === undefined || row.angle > worstBySlot[row.slot]) {
      worstBySlot[row.slot] = Number(row.angle.toFixed(2));
    }
  }
}
console.log("WORST_ANGLE_DEGREES:", JSON.stringify(worstBySlot));
console.log("DETAIL:", JSON.stringify(samples[samples.length - 1], null, 1));

const personMoved = personSwing(samples);
const characterMoved = characterSwing(samples);
console.log("CHEST_SWING_DEGREES:", JSON.stringify({ personMoved, characterMoved }));

/* ------------------------ 4. record and export -------------------- */

// A take is measured in *video* time, and a frame that has been through
// inference is several seconds of wall clock on a software renderer, so wait
// for the take itself rather than for the wall clock.
const TAKE_SECONDS = 1.5;
await page.click("#recBtn");
await page.waitForFunction(
  (target) => parseFloat(document.getElementById("statTake")?.textContent || "0") >= target,
  TAKE_SECONDS,
  { timeout: 300000, polling: 500 },
);
await page.click("#recBtn");
await page.waitForFunction(() => window.skelo.state().take !== null, undefined, { timeout: 15000 });
const takeState = await page.evaluate(() => window.skelo.state());
console.log("TAKE:", JSON.stringify(takeState.take));

const download = await Promise.all([
  page.waitForEvent("download", { timeout: 60000 }),
  page.click("#glbBtn"),
]).then(([d]) => d);

await download.saveAs(outputPath);
const exported = readFileSync(outputPath);
console.log("EXPORTED_FILE:", outputPath, exported.length, "bytes");

/* --------------------- 5. what is in that file? ------------------- */

/** Read the JSON chunk out of a .glb container. */
function readGlbJson(buffer) {
  if (buffer.subarray(0, 4).toString() !== "glTF") throw new Error("not a glb");
  const total = buffer.readUInt32LE(8);
  let offset = 12;
  while (offset < total) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 0x4e4f534a) return JSON.parse(chunk.toString("utf8"));
    offset += 8 + length + ((4 - (length % 4)) % 4);
  }
  throw new Error("no JSON chunk");
}

const failures = [];
const gltf = readGlbJson(exported);
const summary = {
  skins: (gltf.skins || []).length,
  joints: (gltf.skins || []).reduce((n, s) => n + s.joints.length, 0),
  meshes: (gltf.meshes || []).length,
  animations: (gltf.animations || []).length,
  channels: (gltf.animations || []).reduce((n, a) => n + a.channels.length, 0),
  animatedNodes: (gltf.animations || []).length
    ? new Set(gltf.animations[0].channels.map((c) => c.target.node)).size
    : 0,
  animationName: gltf.animations?.[0]?.name,
};
console.log("EXPORTED_GLTF:", JSON.stringify(summary));

if (process.env.KEEP_JSON) {
  writeFileSync(outputPath + ".json", JSON.stringify(gltf, null, 1));
}

/* ------------- 6. the built-in mannequin exports too -------------- */

// Same code path, a different target: no skin, procedural bones with meshes.
// A user who never loads a character still has to be able to take something
// away, and it would be a shame if only the skinned case worked.
await page.click("#charReset");
await page.waitForFunction(
  () => document.getElementById("charInfo")?.dataset.state === "mannequin",
  undefined,
  { timeout: 15000 },
);
await page.click("#recBtn");
await page.waitForFunction(
  (target) => parseFloat(document.getElementById("statTake")?.textContent || "0") >= target,
  0.6,
  { timeout: 180000, polling: 500 },
);
await page.click("#recBtn");
await page.waitForFunction(() => window.skelo.state().take !== null, undefined, { timeout: 15000 });

const mannequinPath = join(here, "out", "exported-mannequin.glb");
const mannequinDownload = await Promise.all([
  page.waitForEvent("download", { timeout: 60000 }),
  page.click("#glbBtn"),
]).then(([d]) => d);
await mannequinDownload.saveAs(mannequinPath);
const mannequinGltf = readGlbJson(readFileSync(mannequinPath));
const mannequin = {
  meshes: (mannequinGltf.meshes || []).length,
  skins: (mannequinGltf.skins || []).length,
  animations: (mannequinGltf.animations || []).length,
  channels: (mannequinGltf.animations || []).reduce((n, a) => n + a.channels.length, 0),
  bones: mannequinGltf.animations?.length
    ? new Set(mannequinGltf.animations[0].channels.map((c) => c.target.node)).size
    : 0,
};
console.log("MANNEQUIN_GLTF:", JSON.stringify(mannequin));
if (mannequin.animations !== 1 || mannequin.bones < 16 || mannequin.meshes < 1) {
  failures.push(`mannequin export incomplete: ${JSON.stringify(mannequin)}`);
}

/* ---------------- 7. and the 3D view records as video -------------- */

// Through the real button, exactly as a user would: one click starts recording
// the live 3D view, the next stops it and saves the file. The button runs the
// app's own CanvasRecorder, so this covers the shipped export path, not a
// re-implementation of it.
const vidEnabled = await page.$eval("#vidBtn", (el) => !el.disabled);
if (!vidEnabled) failures.push("the .webm export button is disabled");

await page.click("#vidBtn");
await page.waitForTimeout(2500);
const videoDownload = await Promise.all([
  page.waitForEvent("download", { timeout: 60000 }),
  page.click("#vidBtn"),
]).then(([d]) => d);

const videoPath = join(here, "out", "exported-take.webm");
await videoDownload.saveAs(videoPath);
const videoBytes = readFileSync(videoPath);
const isWebm = videoBytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
console.log("EXPORTED_VIDEO:", videoDownload.suggestedFilename(), videoBytes.length, "bytes · webm:", isWebm);
if (!isWebm) failures.push("the exported video is not a WebM file");
if (videoBytes.length < 8192) failures.push(`the exported video is only ${videoBytes.length} bytes`);

// And it has to actually play, not just look like a WebM. Metadata alone would
// not prove there are decodable frames in it, so it is played until the clock
// moves. (A MediaRecorder WebM has no duration header — the element reports
// Infinity until the file has been read to the end — so progress, not length,
// is what gets checked.)
const playable = await page.evaluate(async (base64) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: "video/webm" }));
  const el = document.createElement("video");
  el.muted = true;
  try {
    await new Promise((res, rej) => {
      el.onloadedmetadata = res;
      el.onerror = () => rej(new Error("the exported video does not decode"));
      el.src = url;
    });
    await el.play();
    const reached = await new Promise((res) => {
      const deadline = performance.now() + 8000;
      (function tick() {
        if (el.currentTime > 0.2 || el.ended) return res(el.currentTime);
        if (performance.now() > deadline) return res(el.currentTime);
        setTimeout(tick, 50);
      })();
    });
    return {
      width: el.videoWidth,
      height: el.videoHeight,
      playedTo: Number(reached.toFixed(2)),
      duration: Number.isFinite(el.duration) ? Number(el.duration.toFixed(2)) : "streamed",
    };
  } catch (err) {
    return { error: String(err.message) };
  } finally {
    el.pause();
    URL.revokeObjectURL(url);
  }
}, videoBytes.toString("base64"));
console.log("EXPORTED_VIDEO_METADATA:", JSON.stringify(playable));
if (playable.error || !(playable.width > 0) || !(playable.playedTo > 0.2)) {
  failures.push(`the exported video does not play: ${JSON.stringify(playable)}`);
}

/* ---------- 8. a model with no skeleton fails politely ------------- */

const before = await page.evaluate(() => window.skelo.state().bones);
await page.setInputFiles("#charFile", join(here, "fixtures", "static-triangle.gltf"));
await page.waitForFunction(
  () => document.getElementById("charInfo")?.dataset.state === "error",
  undefined,
  { timeout: 30000 },
);
const rejection = await page.evaluate(() => ({
  message: document.getElementById("charDetail")?.textContent?.trim(),
  name: document.getElementById("charName")?.textContent?.trim(),
  bones: window.skelo.state().bones,
  frames: window.skelo.state().frames,
}));
console.log("REJECTED_MODEL:", JSON.stringify(rejection));
if (!/no skeleton|no humanoid/i.test(rejection.message || "")) {
  failures.push(`unhelpful message for an unrigged model: ${rejection.message}`);
}
// The failure must not take the app down with it.
if (rejection.bones !== before) failures.push("a rejected model changed the active character");
await waitForFreshFrame(120000);
console.log("STILL_RUNNING_AFTER_REJECTION: true");

/* --------- 9. a second, completely different rig, same pipeline ------ */

// Xbot is Mixamo, which is the shape most files take. This one is the robot
// from the three.js examples: dot-separated sides (`UpperLeg.L`), a different
// set of names, and a bind pose five times the height. If the name matching
// only ever worked on Mixamo, the first character would have passed and nothing
// here would have noticed.
await page.setInputFiles("#charFile", join(here, "fixtures", "RobotExpressive.glb"));
await page.waitForFunction(
  () => document.getElementById("charInfo")?.dataset.state === "loaded",
  undefined,
  { timeout: 60000 },
);
const second = await page.evaluate(() => ({
  name: document.getElementById("charName")?.textContent?.trim(),
  detail: document.getElementById("charDetail")?.textContent?.trim(),
  bones: window.skelo.state().bones,
  height: window.skelo.state().height,
  take: window.skelo.state().take,
}));
console.log("SECOND_CHARACTER:", JSON.stringify(second));

await waitForFreshFrame(120000);
const secondWorst = Math.max(...(await measure()).map((r) => r.angle ?? 180));
console.log("SECOND_CHARACTER_WORST_ANGLE:", Number(secondWorst.toFixed(2)));

if (!/^16\/16 bones/.test(second.detail || "")) {
  failures.push(`second character not fully mapped: ${second.detail}`);
}
if (second.bones < 16) failures.push(`second character drives only ${second.bones} bones`);
if (!(second.height > 1.5 && second.height < 2.4)) {
  failures.push(`second character renders ${second.height} m tall`);
}
if (second.take !== null) failures.push("the previous take survived a character swap");
if (secondWorst > 5) failures.push(`second character off by ${secondWorst.toFixed(2)}°`);

/* ------------------------------ verdict --------------------------- */

await browser.close();

if (!/^\d+\/16 bones/.test(report.detail || "")) {
  failures.push(`character not fully mapped: ${report.detail}`);
}
if (report.mode !== "character") failures.push(`did not switch to the character view: ${report.mode}`);
if (report.bones < 16) failures.push(`only ${report.bones} bones driven`);

// Framing: a centimetre-scale file that gets scaled wrongly still passes every
// direction check, so measure the thing on screen.
console.log("RENDERED_HEIGHT_METRES:", report.height);
if (!(report.height > 1.5 && report.height < 2.4)) {
  failures.push(`character renders ${report.height} m tall`);
}

if (personMoved < 3) {
  // With a clip of your own under test this can be the *source* at fault, not
  // the app — a person standing still, or moving so little that the samples
  // never catch a different instant — so name what was actually fed in.
  failures.push(
    `the source clip barely moved the person (${personMoved}°) — from ${source.name} (${source.origin})`,
  );
}
if (characterMoved < personMoved * 0.6) {
  failures.push(`character did not follow the movement: ${characterMoved}° vs ${personMoved}°`);
}

const measured = Object.entries(worstBySlot);
if (measured.length < CHECKED_SLOTS.length) {
  failures.push(`only ${measured.length}/${CHECKED_SLOTS.length} slots measurable`);
}
for (const [slot, angle] of measured) {
  // Both sides of this are read from the same processed frame — the pose the
  // app applied and the joints it was asked to follow — so there is no slack
  // for latency here. 5° is room for float noise, and nothing else: it used to
  // be 12°, which comfortably hid a frame bug that turned every bone sideways.
  if (angle > 5) failures.push(`${slot} off by ${angle}°`);
}
if (!takeState.take || takeState.take.bones < 16 || takeState.take.seconds < TAKE_SECONDS) {
  failures.push(`bad take: ${JSON.stringify(takeState.take)}`);
}
if (summary.animations !== 1) failures.push(`exported ${summary.animations} animations`);
if (summary.animatedNodes < 16) failures.push(`exported only ${summary.animatedNodes} animated nodes`);
if (summary.skins < 1) failures.push("exported file has no skin (character not rigged)");
if (errors.length) failures.push(`console errors: ${JSON.stringify(errors)}`);

if (failures.length) {
  console.error("CHARACTER_FAIL:\n - " + failures.join("\n - "));
  process.exit(2);
}
console.log("CHARACTER_OK");
