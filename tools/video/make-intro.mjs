// Renders intro.png (the 2-second title card, also the video poster) from intro.html.
import { chromium } from "playwright";
import path from "node:path";
const b = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await p.goto("file://" + path.join(import.meta.dirname, "intro.html"), { waitUntil: "networkidle" });
await p.evaluate(() => document.fonts.ready);
await p.screenshot({ path: path.join(import.meta.dirname, "intro.png") });
await b.close();
console.log("intro.png");
