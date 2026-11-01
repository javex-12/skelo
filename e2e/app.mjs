/**
 * End-to-end: the things that make Skelo something a non-technical person can
 * keep, rather than a page they visit once.
 *
 *   1. the one-click sample really runs the pipeline (no file, no setup)
 *   2. the install manifest is valid and its icons exist
 *   3. a service worker takes control and the app boots again with the network
 *      switched off — pose runtime, model and sample included
 *
 * Point it at any deployment with URL=...; it writes nothing to the repo.
 */
import { chromium } from "playwright-core";

const url = process.env.URL || "http://127.0.0.1:4173/";
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const context = await browser.newContext();
const page = await context.newPage();
page.setDefaultTimeout(180000);
page.setDefaultNavigationTimeout(180000);

// The pose runtime phones home its own usage counters to an endpoint of its
// own (`odml.pa.googleapis.com`). Nothing in the app asks for it and it has no
// bearing on whether the offline build works, but it fails loudly once the
// network is cut — and which run it happens on depends on when the runtime's
// timer fires, so counting it as an app failure makes this check flaky rather
// than strict. Each telemetry failure excuses exactly one such console message,
// so a genuine missing app resource is still caught.
let telemetryFailures = 0;
page.on("requestfailed", (request) => {
  if (new URL(request.url()).host === "odml.pa.googleapis.com") telemetryFailures++;
});

const errors = [];
page.on("console", (m) => {
  if (m.type() !== "error" || /^INFO:/.test(m.text())) return;
  if (/ERR_INTERNET_DISCONNECTED/.test(m.text()) && telemetryFailures > 0) {
    telemetryFailures--;
    return;
  }
  errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));

const state = () =>
  page.evaluate(() => ({
    status: document.getElementById("statusText")?.textContent?.trim(),
    statusState: document.getElementById("status")?.dataset.state,
    mode: window.skelo?.state().mode,
    poses: Number(document.getElementById("statPoses")?.textContent || 0),
    tracked: Number(document.getElementById("statTracked")?.textContent || 0),
    videoTime: Number(document.getElementById("video")?.currentTime || 0),
    standalone: window.matchMedia("(display-mode: standalone)").matches,
    controlled: Boolean(navigator.serviceWorker?.controller),
  }));

/* ------------------------- 1. the sample clip ---------------------- */

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => document.getElementById("status")?.dataset.state === "ok", undefined, {
  timeout: 180000,
});

console.log("EMPTY_STATE_SAMPLE_BUTTON:", await page.$eval("#emptySample", (el) => !el.disabled));
await page.click("#emptySample");

// The clip has to decode, play, and produce landmarks — the same path a dropped
// file takes. A sample that only *loads* would still leave a new visitor staring
// at a mannequin that never moves.
try {
  await page.waitForFunction(
    () => {
      const poses = Number(document.getElementById("statPoses")?.textContent || 0);
      return poses >= 1 && Number(document.getElementById("video")?.currentTime || 0) > 0.2;
    },
    undefined,
    { timeout: 120000 },
  );
} catch (err) {
  console.error("SAMPLE_STATE:", JSON.stringify(await state()));
  throw err;
}

// `tracked` is only painted in the trace view, so look at it from there.
await page.click("#viewTrace");
await page.waitForFunction(
  () => Number(document.getElementById("statTracked")?.textContent || 0) >= 15,
  undefined,
  { timeout: 60000 },
);
const sample = await state();
console.log("SAMPLE:", JSON.stringify(sample));
await page.click("#viewChar");

/* ------------------------- 2. install manifest --------------------- */

const manifest = await page.evaluate(async () => {
  const href = document.querySelector('link[rel="manifest"]')?.getAttribute("href");
  if (!href) return { error: "no manifest link" };
  const res = await fetch(href);
  if (!res.ok) return { error: `manifest HTTP ${res.status}` };
  const json = await res.json();
  const icons = await Promise.all(
    (json.icons || []).map(async (icon) => {
      const response = await fetch(icon.src);
      return { src: icon.src, sizes: icon.sizes, purpose: icon.purpose, status: response.status };
    }),
  );
  return {
    name: json.name,
    short_name: json.short_name,
    display: json.display,
    start_url: json.start_url,
    theme_color: json.theme_color,
    icons,
  };
});

console.log("MANIFEST:", JSON.stringify(manifest, null, 2));

const iconProblems = (manifest.icons || []).filter((i) => i.status !== 200);
const hasMaskable = (manifest.icons || []).some((i) => i.purpose?.includes("maskable"));
if (manifest.error) throw new Error(`MANIFEST_FAIL: ${manifest.error}`);
if (iconProblems.length > 0) throw new Error(`MANIFEST_FAIL: icons missing ${JSON.stringify(iconProblems)}`);
if (!hasMaskable) throw new Error("MANIFEST_FAIL: no maskable icon");
if (manifest.display !== "standalone") throw new Error(`MANIFEST_FAIL: display is ${manifest.display}`);

/* -------------------------- 3. offline boot ------------------------ */

// The worker precaches the shell on install and the app hands it the exact
// wasm build and model it loaded. Wait for both before pulling the plug,
// otherwise the check would be timing, not capability.
const registration = await page.evaluate(async () => {
  const ready = await navigator.serviceWorker.ready;
  return { scope: ready.scope, active: Boolean(ready.active), controlled: Boolean(navigator.serviceWorker.controller) };
});

await page.waitForFunction(
  async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      const paths = (await cache.keys()).map((request) => new URL(request.url).pathname);
      const hasWasm = paths.some((p) => p.startsWith("/wasm/") && p.endsWith(".wasm"));
      const hasModel = paths.some((p) => p.startsWith("/models/"));
      const hasShell = paths.includes("/");
      if (hasWasm && hasModel && hasShell) return true;
    }
    return false;
  },
  undefined,
  { timeout: 180000 },
);

const cached = await page.evaluate(async () => {
  const out = [];
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    out.push(...(await cache.keys()).map((request) => new URL(request.url).pathname));
  }
  return out.sort();
});
console.log("SW:", JSON.stringify(registration));
console.log("OFFLINE_CACHE:", cached.length, "files ·", JSON.stringify(cached.filter((p) => !p.startsWith("/wasm/"))));

await context.setOffline(true);
const offlineErrors = errors.length;
await page.reload({ waitUntil: "load" });
await page.waitForFunction(() => document.getElementById("status")?.dataset.state === "ok", undefined, {
  timeout: 180000,
});
await page.waitForFunction(() => Boolean(window.skelo), undefined, { timeout: 60000 });

// And the sample still runs with no network underneath it.
await page.click("#emptySample");
await page.waitForFunction(
  () => Number(document.getElementById("statPoses")?.textContent || 0) >= 1,
  undefined,
  { timeout: 120000 },
);

const offline = await state();
console.log("OFFLINE:", JSON.stringify(offline));
await context.setOffline(false);

await browser.close();

if (offline.poses < 1) {
  console.error("APP_FAIL: offline boot found no poses");
  process.exit(2);
}
if (offline.statusState !== "ok") {
  console.error(`APP_FAIL: offline status is ${offline.statusState} (${offline.status})`);
  process.exit(3);
}
// The reload is the one place a failed cache lookup shows up as a console error
// rather than a visible failure, so it is counted rather than assumed.
const newErrors = errors.slice(offlineErrors);
if (newErrors.length > 0) {
  console.error("APP_FAIL: console errors while offline:", JSON.stringify(newErrors));
  process.exit(4);
}
if (sample.tracked < 15) {
  console.error(`APP_FAIL: the sample tracked only ${sample.tracked} landmarks`);
  process.exit(5);
}
console.log("APP_OK");
