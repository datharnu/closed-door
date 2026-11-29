// Renders the README brand assets into docs/brand/ with the site's own fonts and colours:
//   logo-light.png (ink on transparent, for light mode), logo-dark.png (sand on transparent, for dark mode),
//   demo-cover.png (1280x720: a frame of the live room, "recorded live" pill, duration, play button, title).
// node tools/brand/make-brand.mjs
import { chromium } from "../video/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const outDir = path.join(here, "../../docs/brand");
const FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Inter:wght@500;600;700&family=JetBrains+Mono:wght@600&display=swap" rel="stylesheet">`;
const DOOR = (c) => `<svg viewBox="0 0 22 26" width="60" height="71"><rect x="1.5" y="1.5" width="19" height="23" rx="1.5" fill="none" stroke="${c}" stroke-width="2"/><circle cx="15" cy="13" r="1.7" fill="${c}"/><path d="M15 14.4v3" stroke="${c}" stroke-width="1.6" stroke-linecap="round"/></svg>`;

const logo = (ink) => `<!doctype html><html><head>${FONTS}<style>
  html,body{margin:0;background:transparent}
  .l{display:flex;align-items:center;justify-content:center;gap:22px;width:462px;height:140px;font:600 50px/1 Inter,sans-serif;letter-spacing:-.015em;color:${ink}}
</style></head><body><div class="l">${DOOR(ink)}<span>Closed Door</span></div></body></html>`;

const bg = "data:image/png;base64," + readFileSync(path.join(here, "cover-bg.png")).toString("base64");
const cover = `<!doctype html><html><head>${FONTS}<style>
  html,body{margin:0}
  .c{position:relative;width:1280px;height:720px;overflow:hidden;font-family:Inter,sans-serif;background:#050505}
  .bg{position:absolute;inset:0;background:url(${bg}) center/cover;filter:saturate(1.05)}
  .shade{position:absolute;inset:0;background:linear-gradient(180deg,rgba(5,5,5,.15) 0%,rgba(5,5,5,.05) 35%,rgba(5,5,5,.72) 70%,rgba(5,5,5,.94) 100%)}
  .pill{position:absolute;left:26px;top:24px;display:flex;align-items:center;gap:10px;background:#f4f1e6;color:#1b2130;font:600 19px/1 Inter;padding:13px 18px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.35)}
  .pill i{width:11px;height:11px;border-radius:50%;background:#1f7a52;box-shadow:0 0 0 4px rgba(31,122,82,.18)}
  .dur{position:absolute;right:26px;top:24px;background:#1b2130;color:#f4f1e6;font:600 20px/1 'JetBrains Mono',monospace;padding:12px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.15)}
  .play{position:absolute;left:50%;top:44%;width:128px;height:128px;margin:-64px 0 0 -64px;border-radius:50%;background:#f4f1e6;display:grid;place-items:center;box-shadow:0 18px 50px rgba(0,0,0,.55)}
  .play::after{content:"";margin-left:10px;border-style:solid;border-width:28px 0 28px 46px;border-color:transparent transparent transparent #1b2130}
  .t{position:absolute;left:0;right:0;bottom:92px;text-align:center;color:#fff;font:400 64px/1 'Instrument Serif',serif;letter-spacing:-.01em}
  .t em{color:#a79bff;font-style:italic}
  .s{position:absolute;left:0;right:0;bottom:46px;text-align:center;color:#e7e4da;font:500 21px/1.3 Inter}
</style></head><body><div class="c"><div class="bg"></div><div class="shade"></div>
  <div class="pill"><i></i>Recorded live on Fly.io Sprites</div>
  <div class="dur">▶ 2:42</div>
  <div class="play"></div>
  <div class="t">Watch the <em>Closed Door</em> demo</div>
  <div class="s">A fresh Sprite for one deal, a Keeper-signed price, and a verifier that breaks when you tamper</div>
</div></body></html>`;

const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
async function shot(html, file, w, h, dsf, transparent) {
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
  await p.setContent(html, { waitUntil: "networkidle" });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: path.join(outDir, file), omitBackground: transparent, clip: { x: 0, y: 0, width: w, height: h } });
  await p.close();
  console.log(file);
}
await shot(logo("#1b2130"), "logo-light.png", 462, 140, 2, true);
await shot(logo("#f1efe6"), "logo-dark.png", 462, 140, 2, true);
await shot(cover, "demo-cover.png", 1280, 720, 1, false);
await browser.close();
