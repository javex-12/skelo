/**
 * Draws the app icons from one SVG.
 *
 * Browsers want PNGs of specific sizes for the install manifest, and the
 * maskable one has to keep its content inside the safe zone (the outer 20% can
 * be cropped by the launcher). Rendering them from a single source keeps the
 * installed app looking like the tab.
 *
 *     node scripts/make-icons.mjs
 *
 * Needs `playwright-core` and its Chromium (the same install the e2e checks use),
 * because rendering the PNGs is the one thing this repo cannot do with the
 * packages a normal `npm install` pulls in. The icons are committed, so this only
 * has to run when the mark changes.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "public", "icons");

/** @param {{ size: number, bleed: boolean, scale?: number }} options */
function icon(options) {
  const { size, bleed, scale = 1 } = options;
  const radius = bleed ? 0 : size * 0.22;
  const c = size / 2;
  const r = size * 0.36 * scale;
  const inner = r * 0.6;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" rx="${radius}" fill="#0b0c10"/>
  <circle cx="${c}" cy="${c}" r="${size * 0.42}" fill="#16283a"/>
  <path d="M${c} ${c - r} L${c + r} ${c} L${c} ${c + r} L${c - r} ${c} Z" fill="#6ee7ff"/>
  <path d="M${c} ${c - inner} L${c + inner} ${c} L${c} ${c + inner} L${c - inner} ${c} Z" fill="#0b0c10"/>
</svg>`;
}

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();

const jobs = [
  { file: "icon-192.png", size: 192, bleed: false },
  { file: "icon-512.png", size: 512, bleed: false },
  // Full bleed, content at 72% so a round, squircle or teardrop mask keeps it.
  { file: "icon-maskable-512.png", size: 512, bleed: true, scale: 0.72 },
  // iOS applies its own rounded mask, so no radius and no transparency.
  { file: "apple-touch-icon.png", size: 180, bleed: true, scale: 0.86 },
];

for (const job of jobs) {
  await page.setViewportSize({ width: job.size, height: job.size });
  await page.setContent(
    `<body style="margin:0;background:transparent">${icon(job)}</body>`,
    { waitUntil: "load" },
  );
  const buffer = await page.screenshot({
    omitBackground: true,
    clip: { x: 0, y: 0, width: job.size, height: job.size },
  });
  await writeFile(join(outDir, job.file), buffer);
  console.log("wrote", job.file, buffer.length, "bytes");
}

await browser.close();
