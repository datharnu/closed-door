// End-to-end check against production, in a real browser, the way a judge would use it.
// node scripts/e2e.cjs [base]
const { chromium } = require("/tmp/pwcheck/node_modules/playwright");
const BASE = process.argv[2] || "https://cd-home-bjzez.sprites.app";
const results = [];
const ok = (name, pass, detail = "") => { results.push({ name, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  · " + detail : ""}`); };

(async () => {
  const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`${page.url()} :: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource.*(404|net::ERR_ABORTED)/i.test(m.text())) errors.push(`${page.url()} :: ${m.text()}`); });

  // 1. every page loads, renders its key content, no JS errors
  const pages = [["/", "h1.display"], ["/rooms", "#all tbody tr"], ["/verify", "#form"], ["/bench", "#runs tbody tr td"], ["/challenge", "#board tbody tr"], ["/new", "#f"]];
  for (const [path, sel] of pages) {
    const res = await page.goto(BASE + path, { waitUntil: "networkidle" }).catch((e) => null);
    const found = await page.waitForSelector(sel, { timeout: 15000 }).then(() => true).catch(() => false);
    ok(`page ${path} loads and renders`, !!res && res.status() === 200 && found, `HTTP ${res?.status()}`);
  }
  await page.goto(BASE + "/bench", { waitUntil: "networkidle" });
  const benchRows = await page.waitForFunction(() => document.querySelectorAll("#runs tbody tr").length >= 9, null, { timeout: 15000 }).then(() => true).catch(() => false);
  ok("bench shows all 9 result rows", benchRows);
  const heat = await page.$$eval(".heat td.c", (xs) => xs.length).catch(() => 0);
  ok("bench heatmap rendered", heat >= 30, `${heat} cells`);
  const charts = await page.$$eval(".chart-card svg path.series", (xs) => xs.length).catch(() => 0);
  ok("bench cost-of-hiding charts rendered", charts === 2);

  // 2. Watch a live room: loader -> room -> deal/walk -> verify -> tamper
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.click("#try");
  const loaderOn = await page.waitForSelector(".cd-loader.on", { timeout: 4000 }).then(() => true).catch(() => false);
  ok("loader appears on 'Watch a live room'", loaderOn);
  const toRoom = await page.waitForURL(/\/room\//, { timeout: 60000 }).then(() => true).catch(() => false);
  ok("navigates to the live room", toRoom, page.url());
  const roomId = page.url().split("/room/")[1];
  const ended = await page.waitForFunction(() => /deal|walk|left/i.test(document.querySelector("#status")?.textContent || ""), null, { timeout: 180000 }).then(() => true).catch(() => false);
  const status = await page.textContent("#status").catch(() => "");
  ok("room negotiates to an outcome", ended, `status: ${status?.trim()}`);
  const msgs = await page.$$eval("#msgs li", (xs) => xs.length);
  ok("room shows the conversation", msgs >= 3, `${msgs} messages`);
  const lifeDone = await page.$$eval("#life li.done", (xs) => xs.map((x) => x.dataset.step));
  ok("lifecycle: mandate, sprite, egress locked, running, outcome", ["sealed", "sprite", "locked", "running"].every((s) => lifeDone.includes(s)), lifeDone.join(","));
  const manifestDone = await page.waitForFunction(() => document.querySelector('[data-step="checkpoint"]')?.classList.contains("done"), null, { timeout: 90000 }).then(() => true).catch(() => false);
  ok("checkpoint + signed manifest", manifestDone, await page.textContent("#checkpoint").catch(() => ""));
  const filed = await page.waitForFunction(() => document.querySelector('[data-step="filed"]')?.classList.contains("done"), null, { timeout: 60000 }).then(() => true).catch(() => false);
  ok("filed to Box", filed, await page.textContent("#filed").catch(() => ""));
  const slip = await page.waitForSelector("#slip:not([hidden]) a.btn", { timeout: 20000 }).then(() => true).catch(() => false);
  ok("deal slip with verify link", slip);

  await page.goto(`${BASE}/verify?room=${roomId}`, { waitUntil: "networkidle" });
  const verified = await page.waitForFunction(() => /Verified/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 20000 }).then(() => true).catch(() => false);
  ok("verify page: VERIFIED", verified, await page.textContent("#bigstamp").catch(() => ""));
  const fails = await page.$$eval("#checks tbody tr.fail", (xs) => xs.length);
  ok("verify page: no failed checks", fails === 0, `${fails} failed`);
  const gh = await page.waitForFunction(() => /GitHub copy/.test(document.querySelector("#checks")?.textContent || ""), null, { timeout: 15000 }).then(() => true).catch(() => false);
  const ghMatch = gh && await page.$eval("#checks", (t) => /GitHub copy[^]*matches/.test(t.textContent));
  ok("verify page: GitHub commitment copy matches", !!ghMatch);
  await page.click('[data-t="price"]');
  const tampered = await page.waitForFunction(() => /Tampered/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 10000 }).then(() => true).catch(() => false);
  ok("tamper 'lower a price' -> TAMPERED", tampered, await page.textContent("#bigstamp").catch(() => ""));
  for (const t of ["offer", "swap", "token"]) {
    await page.click('[data-t="reset"]');
    await page.waitForFunction(() => /Verified/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 10000 }).catch(() => {});
    await page.click(`[data-t="${t}"]`);
    const tt = await page.waitForFunction(() => /Tampered/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 10000 }).then(() => true).catch(() => false);
    ok(`tamper '${t}' -> TAMPERED`, tt);
  }
  await page.click('[data-t="reset"]');
  const restored = await page.waitForFunction(() => /Verified/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 10000 }).then(() => true).catch(() => false);
  ok("restore -> VERIFIED again", restored);

  // 3. Run your own deal: Apify comps, seal, owner key, owner check (#9)
  await page.goto(BASE + "/new", { waitUntil: "networkidle" });
  await page.fill("#item", "Sony A7 III body");
  await page.click("#price");
  const comps = await page.waitForFunction(() => /sold in the last 60 days/.test(document.querySelector("#comps")?.textContent || ""), null, { timeout: 150000 }).then(() => true).catch(() => false);
  ok("Apify price comps", comps, (await page.textContent("#comps").catch(() => "")).slice(0, 90));
  if (!comps) { await page.fill("#target", "550"); await page.fill("#floor", "400"); }
  await page.fill("#desc", "Shutter count 12k, 2 batteries, original box.");
  await page.selectOption("#bot", "honest");
  await page.click("#go");
  const key = await page.waitForSelector("#key:not([hidden]) .ownerkey", { timeout: 60000 }).then(() => true).catch(() => false);
  ok("seal & start: owner key shown", key);
  const ownRoom = key ? (await page.getAttribute("#key a.btn", "href")).split("/room/")[1] : null;
  if (ownRoom) {
    await page.goto(`${BASE}/room/${ownRoom}`, { waitUntil: "domcontentloaded" });
    const ownEnded = await page.waitForFunction(() => /deal|walk|left/i.test(document.querySelector("#status")?.textContent || ""), null, { timeout: 180000 }).then(() => true).catch(() => false);
    ok("your own room reaches an outcome", ownEnded, (await page.textContent("#status").catch(() => "")).trim());
    await page.waitForTimeout(4000);
    await page.goto(`${BASE}/verify?room=${ownRoom}`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => /Verified|Tampered/i.test(document.querySelector("#bigstamp")?.textContent || ""), null, { timeout: 20000 }).catch(() => {});
    const prefilled = await page.inputValue("#ownerkey").catch(() => "");
    ok("owner key remembered on the verify page", prefilled.length > 20);
    await page.click("#ownerrun");
    const limitPass = await page.waitForFunction(() => {
      const row = [...document.querySelectorAll("#checks tbody tr")].find((r) => r.querySelector("b")?.textContent === "limit");
      return row && /pass/i.test(row.querySelector(".res")?.textContent || "");
    }, null, { timeout: 15000 }).then(() => true).catch(() => false);
    ok("owner check (#9 limit) passes", limitPass);
  }

  // 4. Sealed tender: loader -> 5 rooms -> exactly one sold
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.click("#tender");
  const tLoader = await page.waitForSelector(".cd-loader.on", { timeout: 4000 }).then(() => true).catch(() => false);
  ok("loader appears on 'Run a 5-Sprite tender'", tLoader);
  const toTender = await page.waitForURL(/\/tender\//, { timeout: 90000 }).then(() => true).catch(() => false);
  ok("navigates to the tender", toTender, page.url());
  const cards = await page.waitForFunction(() => document.querySelectorAll(".t-card").length === 5, null, { timeout: 20000 }).then(() => true).catch(() => false);
  ok("tender shows 5 rooms", cards);
  const tDone = await page.waitForFunction(() => !/live/i.test(document.querySelector("#status")?.textContent || "live"), null, { timeout: 240000 }).then(() => true).catch(() => false);
  const sold = await page.$$eval(".t-card.win", (xs) => xs.length).catch(() => 0);
  const sprites = await page.$$eval(".t-sprite", (xs) => xs.filter((x) => /cd-room-/.test(x.textContent)).length).catch(() => 0);
  ok("tender finishes", tDone, (await page.textContent("#status").catch(() => "")).trim());
  ok("five real room Sprites", sprites === 5, `${sprites} cd-room Sprites`);
  ok("at most one winner", sold <= 1, `${sold} sold`);

  ok("no JavaScript errors on any page", errors.length === 0, errors.slice(0, 5).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
