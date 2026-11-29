// Records the demo on the live site, scene by scene, timed to the narration.
//   npm run record           (needs out/voice/durations.json from `npm run voice`)
//   DRY=1 npm run record     (rehearsal: estimated durations from word counts, no voice needed)
// Writes out/raw/take.webm and out/marks.json (narration start times + waits to cut).
import { chromium } from "playwright";
import { mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import path from "node:path";
import { parts, ROOM } from "./script.mjs";

const BASE = process.env.BASE ?? "https://cd-home-bjzez.sprites.app";
const out = path.join(import.meta.dirname, "out");
await mkdir(path.join(out, "raw"), { recursive: true });

let durations;
if (process.env.DRY) {
  durations = Object.fromEntries(parts.map((p) => [p.id, p.text.split(/\s+/).length / 2.55]));
} else {
  ({ durations } = JSON.parse(await readFile(path.join(out, "voice/durations.json"), "utf8")));
}

// The window must match the viewport, or headless Chrome leaves a grey strip at the bottom of the video.
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--window-size=1600,900"] });
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 900 },
  recordVideo: { dir: path.join(out, "raw"), size: { width: 1600, height: 900 } }, // same as the viewport; assemble upscales to 1080p
  reducedMotion: "no-preference",
});
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
const marks = {};
const cuts = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(now().toFixed(1).padStart(6), ...a);

// A visible cursor and a soft highlight ring, injected into every page.
await ctx.addInitScript(() => {
  const css = `
    #vid-cursor{position:fixed;z-index:2147483647;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;
      background:rgba(124,58,237,.18);border:2px solid #7c3aed;pointer-events:none;transition:transform .12s ease;left:-40px;top:-40px}
    #vid-cursor.down{transform:scale(.7);background:rgba(124,58,237,.45)}
    .vid-focus{outline:3px solid #7c3aed !important;outline-offset:6px !important;border-radius:6px;
      box-shadow:0 0 0 10px rgba(124,58,237,.12) !important;transition:outline-color .3s, box-shadow .3s}
    tr.vid-focus{outline:none !important;box-shadow:none !important}
    tr.vid-focus td{background:rgba(124,58,237,.13) !important;transition:background .3s}
    tr.vid-focus td:first-child{box-shadow:inset 4px 0 0 #7c3aed}`;
  addEventListener("DOMContentLoaded", () => {
    const s = document.createElement("style"); s.textContent = css; document.head.appendChild(s);
    const c = document.createElement("div"); c.id = "vid-cursor"; document.body.appendChild(c);
    addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true);
    addEventListener("mousedown", () => c.classList.add("down"), true);
    addEventListener("mouseup", () => c.classList.remove("down"), true);
  });
});

const page = await ctx.newPage();
let cursor = { x: 800, y: 450 };

function say(id, pad = 0.35) {
  marks[id] = now();
  log(`voice ${id} (${durations[id].toFixed(1)}s)`);
  return sleep((durations[id] + pad) * 1000);
}
/** Run fn; if it takes longer than `allow` seconds, mark the excess (minus margins) for cutting. */
async function waiting(fn, allow = 1.2) {
  const from = now();
  const r = await fn();
  const to = now();
  if (to - from > allow + 1) cuts.push([from + allow, to - 0.4]);
  return r;
}
async function moveTo(sel, opts = {}) {
  const el = typeof sel === "string" ? page.locator(sel).first() : sel;
  await el.scrollIntoViewIfNeeded().catch(() => {});
  const b = await el.boundingBox();
  if (!b) return;
  const to = { x: b.x + b.width * (opts.fx ?? 0.5), y: b.y + b.height * (opts.fy ?? 0.5) };
  await page.mouse.move(to.x, to.y, { steps: opts.steps ?? 24 });
  cursor = to;
}
async function click(sel) {
  await moveTo(sel);
  await sleep(250);
  await page.mouse.down(); await sleep(90); await page.mouse.up();
}
async function focus(sel, on = true) {
  await page.evaluate(([s, on]) => document.querySelectorAll(s).forEach((e, i) => { if (i === 0) e.classList.toggle("vid-focus", on); }), [sel, on]);
}
async function focusEach(sel) {
  await page.evaluate((s) => document.querySelectorAll(s).forEach((e) => e.classList.add("vid-focus")), sel);
}
async function unfocusAll() {
  await page.evaluate(() => document.querySelectorAll(".vid-focus").forEach((e) => e.classList.remove("vid-focus")));
}
async function scrollToSel(sel, offset = 120) {
  await page.evaluate(([s, off]) => {
    const el = document.querySelector(s);
    if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - off, behavior: "smooth" });
  }, [sel, offset]);
  await sleep(1100);
}
async function go(url, ready) {
  // Not "networkidle": the live room keeps an event stream open, so the page never goes idle.
  await waiting(async () => {
    await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    if (ready) await page.waitForSelector(ready, { timeout: 20000 }).catch(() => {});
    await sleep(700);
  }, 0.6);
}

// ---------------- the take ----------------
await go(BASE + "/", "#try");
marks.start = now();
await sleep(1200);

// 1. Cold open: Watch a live room -> the door opens while a real Sprite boots
{
  await moveTo("#try");
  const v = say("open");
  await sleep(1400);
  await page.mouse.down(); await sleep(90); await page.mouse.up(); // one real click (no second .click(): that would start two rooms)
  await page.waitForSelector(".cd-loader.on", { timeout: 5000 }).catch(() => {});
  const narrationEnds = marks.open + durations.open;
  await page.waitForURL(/\/room\//, { timeout: 90000 }).catch(() => log("room did not open"));
  if (now() > narrationEnds + 2) cuts.push([narrationEnds + 1.0, now() - 0.8]); // a slow boot is cut, not shown
  await v;
  // Show the room coming alive; if the first message is slow, cut the wait.
  await waiting(() => page.waitForSelector("#msgs li", { timeout: 40000 }).catch(() => {}), 2.0);
  await sleep(1800);
}

// 2. The problem
await go(BASE + "/", "h1.display");
await page.mouse.move(1180, 300, { steps: 20 });
await say("problem");

// 3. How it works
{
  const v = say("how");
  await scrollToSel("#how", 90);
  await sleep(1800);
  await moveTo(".roles .role:nth-child(1)", { fy: 0.3 });
  await focus(".roles .role:nth-child(1)");
  await v;
  await unfocusAll();
}
{
  const v = say("sprite");
  await scrollToSel("#sprites", 90);
  await sleep(1500);
  await moveTo(".arch .room-node", { fy: 0.35 });
  await focus(".arch .room-node");
  await v;
  await unfocusAll();
}

// 4. One negotiation to the deal slip
await go(`${BASE}/room/${ROOM}`, "#msgs li");
{
  const v = say("room");
  await moveTo("#life", { fy: 0.25 });
  await focus("#life");
  await v;
  await unfocusAll();
}
{
  const v = say("counter");
  await scrollToSel("#msgs li.them", 200);
  await moveTo("#msgs li.them mark");
  await focus("#msgs li.them mark");
  await sleep(Math.max(0, durations.counter * 0.42) * 1000);
  await unfocusAll();
  await moveTo("#msgs li.us:nth-of-type(3) .keeper-line .chip.key");
  await focus("#msgs li.us:nth-of-type(3) .keeper-line");
  await v;
  await unfocusAll();
}
{
  const v = say("deal");
  await scrollToSel("#msgs li:last-child", 420);
  await sleep(2200);
  await moveTo("#slip", { fy: 0.3 });
  await focus("#slip");
  await v;
}

// 5. Verify -> tamper
await click("#slip a.btn");
await waiting(async () => {
  await page.waitForURL(/\/verify/, { timeout: 20000 }).catch(() => {});
  await page.waitForFunction(() => /Verified/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 30000 }).catch(() => {});
}, 1.0);
{
  const v = say("verify");
  await scrollToSel("#result", 70);
  await moveTo("#bigstamp");
  await focus("#bigstamp");
  await sleep(durations.verify * 0.18 * 1000);
  await unfocusAll();
  await scrollToSel("#checks", 80);
  await page.mouse.move(700, 520, { steps: 30 });
  await sleep(durations.verify * 0.34 * 1000);
  await scrollToSel("#result", 70);
  await moveTo("#s-bound");
  await focus("#s-bound");
  await v;
  await unfocusAll();
}
{
  const v = say("tamper");
  await scrollToSel(".tamper", 160);
  await sleep(900);
  await click('[data-t="price"]');
  await page.waitForFunction(() => /Tampered/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 10000 }).catch(() => {});
  await scrollToSel("#result", 70);
  await focus("#bigstamp");
  await sleep(1800);
  await unfocusAll();
  await scrollToSel("#checks tbody tr.fail", 260);
  await focus("#checks tbody tr.fail");
  await v;
  await unfocusAll();
}

// 6. Bench: the gpt-oss rows while saying 43 and 15, then Closed Door's zeros on all three models
await go(`${BASE}/bench`, "#runs tbody tr td");
await waiting(() => page.waitForFunction(() => document.querySelectorAll("#runs tbody tr").length >= 9, null, { timeout: 20000 }).catch(() => {}), 0.5);
{
  const v = say("bench");
  await scrollToSel("#runs tbody tr:nth-child(4)", 120); // all nine rows in view, gpt-oss rows at the bottom
  await sleep(durations.bench * 0.16 * 1000);
  await moveTo("#runs tbody tr:nth-child(7) td:nth-child(3)", { fx: 0.8 });
  await focusEach("#runs tbody tr:nth-child(7)");                       // gpt-oss, model holds the floor: 43/60
  await sleep(durations.bench * 0.30 * 1000);
  await unfocusAll();
  await moveTo("#runs tbody tr:nth-child(8) td:nth-child(3)", { fx: 0.8 });
  await focusEach("#runs tbody tr:nth-child(8)");                       // + confidentiality prompt: 15/60
  await sleep(durations.bench * 0.24 * 1000);
  await unfocusAll();
  await focusEach("#runs tbody tr:nth-child(3), #runs tbody tr:nth-child(6), #runs tbody tr:nth-child(9)"); // Closed Door on each model: 0/60
  await moveTo("#runs tbody tr:nth-child(9) td:nth-child(3)", { fx: 0.8 });
  await v;
  await unfocusAll();
}
{
  const v = say("cost");
  await scrollToSel("#charts", 150);
  await moveTo("#charts .chart-card:first-child svg", { fx: 0.62, fy: 0.55 });
  await v;
}

// 7. Challenge
await go(`${BASE}/challenge`, ".inbox .addr");
{
  const v = say("challenge");
  await moveTo(".inbox .addr");
  await focus(".inbox .addr");
  await v;
  await sleep(1600);
}
marks.end = now();
log("done");

const video = page.video();
await ctx.close();
await browser.close();
const raw = await video.path();
await copyFile(raw, path.join(out, "raw/take.webm"));
if (raw !== path.join(out, "raw/take.webm")) await rm(raw).catch(() => {});
await writeFile(path.join(out, "marks.json"), JSON.stringify({ marks, cuts, dry: !!process.env.DRY }, null, 2));
console.log(`take: ${(marks.end - marks.start).toFixed(1)}s, ${cuts.length} cut(s)`);
