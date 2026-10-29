/**
 * Records the demo in the README, from the app itself.
 *
 * It drives the same buttons a visitor would: the empty state, **Play the
 * sample**, the trace view over the real footage, then the character view. No
 * mock-ups — if the app regresses, the recording shows it.
 *
 *     npx vite preview --port 4173 --strictPort --host 127.0.0.1   # in one shell
 *     node scripts/record-demo.mjs
 *
 * Needs `playwright-core` and its Chromium (same install as the e2e checks).
 * Writes a raw WebM plus stills into `docs/raw/`; `ffmpeg` turns the WebM into
 * the `.mp4` and `.gif` that are checked in:
 *
 *     ffmpeg -i docs/raw/demo.webm -vf scale=1280:-2 -c:v libx264 -crf 26 \
 *       -pix_fmt yuv420p -movflags +faststart docs/demo.mp4
 */
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const docs = join(here, "..", "docs");
const raw = join(docs, "raw");
// CPU inference is the faster backend on a machine with no real GPU, which is
// what this recording is made on — the demo should show the app at its best.
const url = process.env.URL || "http://127.0.0.1:4173/?delegate=cpu";

await rm(raw, { recursive: true, force: true });
await mkdir(raw, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: raw, size: { width: 1280, height: 800 } },
});
const page = await context.newPage();
page.setDefaultTimeout(180000);

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => document.getElementById("status")?.dataset.state === "ok", undefined, {
  timeout: 180000,
});
await page.waitForTimeout(2200);
await page.screenshot({ path: join(docs, "screenshot-empty.png") });

// The one-click demo, exactly as a visitor would start it.
const clickedAt = Date.now();
console.log("CLICK_AT:", clickedAt);
await page.click("#emptySample");
await page.waitForFunction(() => Number(document.getElementById("statPoses")?.textContent || 0) >= 2, undefined, {
  timeout: 120000,
});
await page.click("#viewTrace");
await page.waitForTimeout(5200);
await page.screenshot({ path: join(docs, "screenshot-trace.png") });

await page.click("#viewChar");
await page.waitForTimeout(8000);
await page.screenshot({ path: join(docs, "screenshot.png") });

const closedAt = Date.now();
await context.close();
console.log("CLOSE_AT:", closedAt, "· tail second(s):", ((closedAt - clickedAt) / 1000).toFixed(1));
console.log("VIDEO:", await page.video().path());
await browser.close();
