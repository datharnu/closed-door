// Real mobile emulation: report horizontal overflow and the elements causing it, and save screenshots.
const { chromium, devices } = require("/tmp/pwcheck/node_modules/playwright");
(async () => {
  const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
  const ctx = await browser.newContext({ ...devices["iPhone 13"], reducedMotion: "reduce" });
  const page = await ctx.newPage();
  const base = process.argv[2] || "https://cd-home-bjzez.sprites.app";
  for (const path of (process.argv[3] || "/").split(",")) {
    await page.goto(base + path, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(1500);
    const r = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const wide = [];
      for (const el of document.querySelectorAll("body *")) {
        const b = el.getBoundingClientRect();
        if (b.right > vw + 1 && b.width > 0 && getComputedStyle(el).position !== "fixed") {
          const inScroller = el.closest(".ledger, .runs-wrap");
          if (!inScroller) wide.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(" ").join(".") : ""} right=${Math.round(b.right)}`);
        }
      }
      return { vw, scrollWidth: document.documentElement.scrollWidth, wide: [...new Set(wide)].slice(0, 12) };
    });
    console.log(`${path}  viewport ${r.vw}px  page ${r.scrollWidth}px  ${r.scrollWidth > r.vw ? "OVERFLOW" : "ok"}`);
    for (const w of r.wide) console.log("   wider than screen:", w);
    await page.screenshot({ path: `/tmp/cdshots/pw${path.replace(/\W/g, "_") || "_"}.png`, fullPage: false });
  }
  await browser.close();
})();
