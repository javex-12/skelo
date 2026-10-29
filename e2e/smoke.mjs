import { chromium } from "playwright-core";

const url = process.env.URL || "http://127.0.0.1:4173/";

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage();

const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));

await page.goto(url, { waitUntil: "load" });

await page.waitForFunction(
  () => document.getElementById("status")?.dataset.state === "ok", undefined, { timeout: 120000 },
);

const status = await page.$eval("#statusText", (el) => el.textContent?.trim());
const sourceEnabled = await page.$eval("#file", (el) => !el.disabled);
const charEnabled = await page.$eval("#viewChar", (el) => !el.disabled);

let threeOk = "skipped";
if (charEnabled) {
  await page.click("#viewChar");
  await page.waitForTimeout(1200);
  threeOk = await page.evaluate(() => {
    const canvas = document.getElementById("scene3d");
    const shown = getComputedStyle(canvas).display !== "none";
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    return shown && canvas.width > 0 && canvas.height > 0 ? (gl ? "rendering" : "no-gl") : "hidden";
  });
  await page.click("#viewTrace");
}

console.log("STATUS_TEXT:", status);
console.log("SOURCE_CONTROLS_ENABLED:", sourceEnabled);
console.log("CHARACTER_VIEW_ENABLED:", charEnabled);
console.log("THREE_VIEW:", threeOk);
console.log("CONSOLE_ERRORS:", JSON.stringify(errors));

await browser.close();

if (!sourceEnabled) {
  console.error("SMOKE_FAIL: model never initialized");
  process.exit(2);
}
if (errors.length) {
  console.error("SMOKE_FAIL: console errors present");
  process.exit(3);
}
console.log("SMOKE_OK");
