import { chromium } from "playwright-core";

const base = process.env.URL || "http://127.0.0.1:4173/";

for (const delegate of ["CPU", "GPU"]) {
  const browser = await chromium.launch({
    args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`${base}bench.html?delegate=${delegate}`, { waitUntil: "load" });
  try {
    await page.waitForFunction(() => window.__bench, { timeout: 180000 });
  } catch {
    /* fall through */
  }
  const bench = await page.evaluate(() => window.__bench || null);
  console.log(delegate, JSON.stringify(bench), "errors:", JSON.stringify(errs));
  await browser.close();
}
