import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { MOTIONS } from "./lib/make-video.mjs";
import { sourceVideo } from "./lib/source-video.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const url = process.env.URL || "http://127.0.0.1:4173/";
const imagePath =
  process.env.IMAGE || join(here, "fixtures", "person.jpg");

const launchArgs = process.env.NO_GL
  ? ["--no-sandbox", "--disable-gpu"]
  : ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"];
const browser = await chromium.launch({ args: launchArgs });
const page = await browser.newPage();
// Same reasoning as in character.mjs: wasm inference on the main thread makes a
// queued click look like a hung page to Playwright's 30s default.
page.setDefaultTimeout(180000);
const errors = [];
page.on("console", (m) => {
  // MediaPipe routes its own "INFO:" logs through console.error; not real errors.
  if (m.type() === "error" && !/^INFO:/.test(m.text())) errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(
  () => document.getElementById("status")?.dataset.state === "ok", undefined, { timeout: 120000 },
);

// 1. Get a person in front of the camera: a real recording if one was given,
//    otherwise a short clip built from the photo using the browser's own codecs.
const source = await sourceVideo(browser, {
  video: process.env.VIDEO,
  image: imagePath,
  ms: 2500,
  motion: MOTIONS.nudge,
});
console.log("GENERATED_VIDEO_BYTES:", source.bytes.length, "·", source.origin);

// 2. Feed it through the app's real file input.
await page.setInputFiles("#file", {
  name: source.name,
  mimeType: source.mime,
  buffer: source.bytes,
});

// 3. Wait for landmarks to be detected on a real human.
try {
  await page.waitForFunction(
    () => {
      const poses = Number(document.getElementById("statPoses")?.textContent || 0);
      const tracked = Number(document.getElementById("statTracked")?.textContent || 0);
      return poses >= 1 && tracked >= 15;
    },
    { timeout: 45000 },
  );
} catch {
  /* reported below */
}

const stats = await page.evaluate(() => ({
  poses: document.getElementById("statPoses")?.textContent?.trim(),
  tracked: document.getElementById("statTracked")?.textContent?.trim(),
  inference: document.getElementById("statInfer")?.textContent?.trim(),
  fps: document.getElementById("statFps")?.textContent?.trim(),
}));

// Let it run a while so the smoothed inference figure reflects steady state
// (the first frame includes shader/allocation warm-up).
await page.waitForTimeout(12000);
const settled = await page.evaluate(() => ({
  poses: document.getElementById("statPoses")?.textContent?.trim(),
  tracked: document.getElementById("statTracked")?.textContent?.trim(),
  inference: document.getElementById("statInfer")?.textContent?.trim(),
  fps: document.getElementById("statFps")?.textContent?.trim(),
}));
console.log("SETTLED_STATS:", JSON.stringify(settled));

// 4. And confirm the 3D character view still runs with real data.
await page.click("#viewChar");
await page.waitForTimeout(1500);
const threeOk = await page.evaluate(() => {
  const c = document.getElementById("scene3d");
  return getComputedStyle(c).display !== "none" && c.width > 0 && c.height > 0;
});
if (threeOk) await page.click("#viewTrace");

console.log("STATS:", JSON.stringify(stats));
console.log("THREE_RENDERS_WITH_DATA:", threeOk);
console.log("CONSOLE_ERRORS:", JSON.stringify(errors));

await browser.close();

const poses = Number(stats.poses || 0);
const tracked = Number(stats.tracked || 0);
if (!(poses >= 1 && tracked >= 15)) {
  console.error(`DETECT_FAIL: poses=${poses} tracked=${tracked}`);
  process.exit(2);
}
if (errors.length) {
  console.error("DETECT_FAIL: console errors present");
  process.exit(3);
}
console.log("DETECT_OK");
