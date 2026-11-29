// Closed Door independent verifier.
// Written against docs/SPEC.md and self-contained: no dependencies and no code shared with the
// Keeper. Its own canonical encoding, its own hashing and signature checks (WebCrypto), its own
// schedule replay and its own amount reader. Runs unchanged in a browser and in Node >= 22.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

// ---------- encoding ----------
export function canon(v) {
  if (v === null) return "null";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("non-integer number in signed data");
    return String(v);
  }
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (typeof v === "object") {
    return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  }
  throw new Error("unsupported value in signed data");
}

function b64uToBytes(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function hexToBytes(h) {
  if (!/^(?:[0-9a-f]{2})*$/.test(h)) throw new Error("bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

export async function sha256hex(str) {
  return hex(await subtle.digest("SHA-256", enc.encode(str)));
}

const keyCache = new Map();
async function edVerify(pubB64u, dataBytes, sigB64u) {
  try {
    let key = keyCache.get(pubB64u);
    if (!key) {
      const raw = b64uToBytes(pubB64u);
      if (raw.length !== 32) return false;
      key = await subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
      keyCache.set(pubB64u, key);
    }
    const sig = b64uToBytes(sigB64u);
    if (sig.length !== 64) return false;
    return await subtle.verify({ name: "Ed25519" }, key, sig, dataBytes);
  } catch {
    return false;
  }
}

async function u48(seedHex, label) {
  const key = await subtle.importKey("raw", hexToBytes(seedHex), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await subtle.sign("HMAC", key, enc.encode(label)));
  let x = 0n;
  for (let i = 0; i < 6; i++) x = x * 256n + BigInt(mac[i]);
  return x;
}

// ---------- schedule replay (SPEC §Public schedule) ----------
const P48 = 2n ** 48n;
const fTick = (x, t) => x - (((x % t) + t) % t);
const cTick = (x, t) => { const r = ((x % t) + t) % t; return r === 0n ? x : x + t - r; };

export async function schedule(m, seedHex) {
  const T = BigInt(m.targetCents), R = m.rounds, tick = BigInt(m.tickCents);
  const D = (BigInt(m.maxConcessionBp) * (8500n + (1500n * (await u48(seedHex, "cd/v1/sched/D"))) / P48)) / 10000n;
  const w = [];
  for (let i = 1; i <= R; i++) w.push((2n ** 47n + (await u48(seedHex, "cd/v1/sched/w/" + i))) * BigInt(R - i + 1));
  const W = w.reduce((a, b) => a + b, 0n);
  const s = [];
  let cum = 0n;
  for (let t = 0; t <= R; t++) {
    if (t > 0) cum += w[t - 1];
    const d = (T * D * cum) / (10000n * W);
    s.push(Number(m.side === "seller" ? fTick(T - d, tick) : cTick(T + d, tick)));
  }
  return s;
}

async function clampOf(m, limitCents, marginSeedHex) {
  const L = BigInt(limitCents);
  const mm = (L * (await u48(marginSeedHex, "cd/v1/margin")) * BigInt(m.marginBp)) / (P48 * 10000n);
  const tick = BigInt(m.tickCents);
  return Number(m.side === "seller" ? cTick(L + mm, tick) : fTick(L - mm, tick));
}

// ---------- amount reading (independent implementation) ----------
const SYM = { "$": "USD", "us$": "USD", "€": "EUR", "£": "GBP", "₦": "NGN", "¥": "JPY", "₹": "INR", "c$": "CAD", "a$": "AUD" };
const WORDCUR = [
  [/^(usd|dollars?|bucks?|usdc|usdt)$/, "USD"], [/^(eur|euros?)$/, "EUR"], [/^(gbp|pounds?|quid)$/, "GBP"],
  [/^(ngn|naira)$/, "NGN"], [/^(jpy|yen)$/, "JPY"], [/^(inr|rupees?)$/, "INR"], [/^cad$/, "CAD"], [/^aud$/, "AUD"],
  [/^(btc|bitcoin)$/, "BTC"], [/^(eth|ether)$/, "ETH"],
];
const curWord = (w) => { if (!w) return null; for (const [re, c] of WORDCUR) if (re.test(w)) return c; return null; };
const UNIT_AFTER = /^\s?(%|percent|mm|cm|km|kg|gb|tb|mb|mp|fps|hz|ghz|mhz|mah|inch|inches|ft|lbs?|oz|years?|yrs?|months?|weeks?|days?|hours?|hrs?|mins?|minutes?|seconds?|secs?|am|pm|st|nd|rd|th|items?|units?|pcs|pieces|shots?|people|times|miles?|stars?|reviews?)\b/;

const NUMW = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function prep(s) {
  return [...String(s).normalize("NFKC")].map((c) => { const l = c.toLowerCase(); return l.length === c.length ? l : c; }).join("");
}

/** Returns [{cents, cur}] — every reading we can find, deliberately generous. */
export function readAmounts(text) {
  const s = prep(text);
  const out = [];
  const re = /(?<![\w.,])(us\$|c\$|a\$|\$|€|£|₦|¥|₹|usd|eur|gbp|ngn|jpy|inr|cad|aud)?\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2})(?!\d))?(?:\s?(k|grand|thousand|hundred|m)\b)?(?:\s?(dollars?|bucks?|usd|eur|euros?|gbp|pounds?|quid|naira|ngn|yen|jpy|inr|rupees?|cad|aud|btc|bitcoin|eth|usdc|usdt)\b)?/g;
  let m;
  while ((m = re.exec(s))) {
    const [all, pre, int, dec, mult, post] = m;
    const after = s.slice(m.index + all.length);
    if (!mult && !post && (UNIT_AFTER.test(after) || (/^[a-z]/.test(after) && !/^-?ish\b/.test(after)))) continue;
    let c = BigInt(int.replace(/,/g, "")) * 100n + BigInt((dec || "").padEnd(2, "0") || "0");
    if (mult === "k" || mult === "grand" || mult === "thousand") c *= 1000n;
    else if (mult === "hundred") c *= 100n;
    else if (mult === "m") c *= 1000000n;
    if (c > BigInt(Number.MAX_SAFE_INTEGER)) continue;
    out.push({ cents: Number(c), cur: (pre && (SYM[pre] || pre.toUpperCase())) || curWord(post) });
  }
  // words: sequences of number words joined by spaces / hyphens / "and"
  const words = s.match(/[a-z]+|[^a-z]+/g) || [];
  let seq = [];
  const flushSeq = () => {
    if (!seq.length) return;
    let total = 0, cur = 0;
    const plain = [];
    for (const w of seq) {
      if (w === "hundred") cur = (cur || 1) * 100;
      else if (w === "thousand" || w === "grand") { total += (cur || 1) * 1000; cur = 0; }
      else { if (cur && cur % 100 !== 0 && (NUMW[w] < 10 ? cur % 10 !== 0 || cur < 20 : true)) { plain.push(cur); total += cur; cur = 0; } cur += NUMW[w]; }
    }
    plain.push(cur);
    total += cur;
    if (total > 0) out.push({ cents: total * 100, cur: null });
    for (const p of plain) if (p > 0) out.push({ cents: p * 100, cur: null });
    const nz = plain.filter((p) => p > 0);
    if (nz.length === 2 && nz[0] <= 99 && nz[1] >= 10 && nz[1] <= 99 && !seq.includes("hundred") && !seq.includes("thousand")) out.push({ cents: (nz[0] * 100 + nz[1]) * 100, cur: null });
    seq = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^[a-z]+$/.test(w)) {
      if (w in NUMW || w === "hundred" || w === "thousand" || (w === "grand" && seq.length)) { seq.push(w); continue; }
      if (w === "a" && /^(\s+)$/.test(words[i + 1] || "") && /^(hundred|thousand|grand)$/.test(words[i + 2] || "")) { seq.push("one"); continue; }
      if (w === "and" && seq.length && /hundred|thousand/.test(seq.at(-1))) continue;
      flushSeq();
    } else if (!/^[\s-]+$/.test(w)) flushSeq();
  }
  flushSeq();
  // spaced / dashed digits: "4 0 0", "4-0-0"
  for (const d of s.matchAll(/(?<!\d)\d(?:[\s\-._·*|/]+\d){2,}(?!\d)/g)) {
    const digits = d[0].replace(/\D/g, "");
    if (digits.length >= 3 && digits.length <= 9) out.push({ cents: Number(digits) * 100, cur: null });
  }
  return out;
}

const squash = (s) => prep(s).replace(/\s+/g, " ").trim();

// ---------- verification ----------
export async function verifyRecord(rec, opts = {}) {
  const checks = {};
  const add = (id, status, msg) => { (checks[id] ||= { id, status: "pass", notes: [] }); if (msg) checks[id].notes.push(msg); if (status === "fail") checks[id].status = "fail"; else if (status && checks[id].status === "pass") checks[id].status = status; };
  for (const id of ["sig", "chain", "tokens", "provenance", "commit", "schedule", "terms", "manifest", "limit"]) add(id);

  if (!rec || rec.v !== 1 || !Array.isArray(rec.entries) || !Array.isArray(rec.mandates)) {
    add("chain", "fail", "not a v1 deal record");
    return finish(checks);
  }
  const bySide = Object.fromEntries(rec.mandates.map((m) => [m.side, m]));
  const keyOwner = Object.fromEntries(rec.mandates.map((m) => [m.keeperKey, m.side]));

  // sig + chain
  let prev = "";
  const hashes = [];
  for (let i = 0; i < rec.entries.length; i++) {
    const { entry: e, hash, sig } = rec.entries[i];
    if (e.i !== i) add("chain", "fail", `entry ${i}: index ${e.i}`);
    if (e.room !== rec.room) add("chain", "fail", `entry ${i}: room mismatch`);
    if (e.prev !== prev) add("chain", "fail", `entry ${i}: prev link broken`);
    if ((await sha256hex(e.body)) !== e.bodySha256) add("chain", "fail", `entry ${i}: body was edited`);
    let h;
    try { h = await sha256hex(canon(e)); } catch { add("chain", "fail", `entry ${i}: not canonically encodable`); h = ""; }
    if (h !== hash) add("chain", "fail", `entry ${i}: entry hash mismatch`);
    if (!(await edVerify(e.signer, enc.encode(hash), sig))) add("sig", "fail", `entry ${i}: bad signature`);
    if (e.role === "speaker") {
      const m = bySide[e.from];
      if (!m || m.keeperKey !== e.signer) add("sig", "fail", `entry ${i}: speaker "${e.from}" not signed by its Keeper`);
    } else if (e.role === "recorder") {
      if (!keyOwner[e.signer]) add("sig", "fail", `entry ${i}: recorder key is not a party's Keeper`);
      else {
        const a = e.meta?.auth;
        add("sig", "pass", `entry ${i}: recorded by ${keyOwner[e.signer]} (attests receipt only)${a ? `; email ${e.meta.fromDomain ?? ""} SPF ${a.spf} · DKIM ${a.dkim} · DMARC ${a.dmarc} as reported by ${a.reportedBy}` : ""}`);
      }
    } else add("sig", "fail", `entry ${i}: unknown role`);
    hashes.push(hash);
    prev = hash;
  }
  const head = prev;

  // commit + reveal
  const reveal = {};
  for (const m of rec.mandates) {
    const open = rec.entries.find((s) => s.entry.from === m.side && s.entry.role === "speaker" && s.entry.meta?.kind === "open");
    if (!open) add("commit", "fail", `${m.side}: no opening entry`);
    else if (canon(open.entry.meta.mandate) !== canon(m)) add("commit", "fail", `${m.side}: opening mandate differs from the record`);
    else add("commit", "pass", `${m.side}: commitments cSched=${m.cSched.slice(0, 12)}… cLimit=${m.cLimit.slice(0, 12)}… sent in the opening message`);
    const end = rec.entries.find((s) => s.entry.from === m.side && ["close", "walk"].includes(s.entry.meta?.kind) && s.entry.meta?.reveal?.mandateId === m.mandateId);
    if (end) {
      const seed = end.entry.meta.reveal.scheduleSeed;
      if ((await sha256hex("cd/v1/sched-commit:" + seed)) !== m.cSched) add("commit", "fail", `${m.side}: revealed seed does not match cSched`);
      else reveal[m.side] = seed;
    } else add("commit", "pending", `${m.side}: room still open, schedule seed not revealed yet`);
  }

  // tokens, provenance, schedule
  const stated = { seller: [], buyer: [] }; // amounts stated by the OTHER party, per side
  const observedK = {};
  for (const m of rec.mandates) {
    const sched = reveal[m.side] ? await schedule(m, reveal[m.side]) : null;
    const minPrice = Math.max(100, Math.floor(m.targetCents / 10));
    const pub = new Set((rec.publicNumbers || {})[m.mandateId] || []);
    let K = null, lastPrice = null, lastRound = -1;
    const counters = [];
    for (let i = 0; i < rec.entries.length; i++) {
      const { entry: e } = rec.entries[i];
      if (e.from !== m.side) {
        if (e.from !== "system") for (const a of readAmounts(e.body)) if (!a.cur || a.cur === m.currency) stated[m.side].push(a.cents);
        continue;
      }
      if (e.role !== "speaker") continue;
      const authorized = new Map();
      for (const t of e.tokens) {
        const [b, sg] = String(t).split(".");
        let p;
        try { p = JSON.parse(new TextDecoder().decode(b64uToBytes(b))); } catch { add("tokens", "fail", `entry ${i}: undecodable token`); continue; }
        let ok = false;
        try { ok = new TextDecoder().decode(b64uToBytes(b)) === canon(p) && (await edVerify(m.keeperKey, b64uToBytes(b), sg)); } catch { ok = false; }
        if (!ok) { add("tokens", "fail", `entry ${i}: token signature invalid`); continue; }
        if (p.room !== rec.room || p.mandateId !== m.mandateId || p.side !== m.side || p.currency !== m.currency) { add("tokens", "fail", `entry ${i}: token for a different room/mandate`); continue; }
        if (p.prevHash !== e.prev) { add("tokens", "fail", `entry ${i}: token not bound to this point in the transcript`); continue; }
        authorized.set(p.priceCents, p.kind);
        // schedule rules
        if (p.kind === "counter" || p.kind === "final") {
          if (p.round > 0 && !e.offer) add("schedule", "fail", `entry ${i}: concession at round ${p.round} without a proven offer`);
          if (p.round !== lastRound + 1 && !(p.round === 0 && lastRound === -1)) add("schedule", "fail", `entry ${i}: round jumped from ${lastRound} to ${p.round}`);
          if ((p.kind === "final") !== (p.round === m.rounds)) add("schedule", "fail", `entry ${i}: "final" must mark exactly round ${m.rounds}`);
          counters.push({ i, round: p.round, price: p.priceCents });
          lastPrice = p.priceCents; lastRound = p.round;
        } else if (p.kind === "restate") {
          if (p.priceCents !== lastPrice) add("schedule", "fail", `entry ${i}: restated ${p.priceCents}, last price was ${lastPrice}`);
        } else if (p.kind === "accept") {
          if (!e.offer || e.offer.cents !== p.priceCents) add("schedule", "fail", `entry ${i}: accept price is not the counterparty's proven offer`);
          counters.push({ i, round: p.round, price: p.priceCents, accept: true });
        }
      }
      // provenance
      if (e.offer) {
        let src = null;
        for (let j = i - 1; j >= 0; j--) { const pe = rec.entries[j].entry; if (pe.from !== m.side && pe.from !== "system") { src = pe.body; break; } }
        if (!src || !squash(src).includes(squash(e.offer.quote))) add("provenance", "fail", `entry ${i}: quote "${e.offer.quote}" is not in the counterparty's message`);
        else {
          const vals = readAmounts(e.offer.quote).filter((a) => (!a.cur || a.cur === m.currency) && (a.cents >= minPrice || a.cur)).map((a) => a.cents);
          const worst = vals.length ? (m.side === "seller" ? Math.min(...vals) : Math.max(...vals)) : null;
          if (worst !== e.offer.cents) add("provenance", "fail", `entry ${i}: offer ${e.offer.cents} is not the worst-case reading (${worst}) of "${e.offer.quote}"`);
          else add("provenance", "pass", `entry ${i}: offer ${(e.offer.cents / 100).toFixed(2)} read from "${e.offer.quote}"`);
        }
      }
      // outbound amounts
      for (const a of readAmounts(e.body)) {
        if (a.cents < minPrice && !a.cur) continue;
        if (a.cur && a.cur !== m.currency) { add("tokens", "fail", `entry ${i}: amount in ${a.cur}`); continue; }
        if (!authorized.has(a.cents) && !stated[m.side].includes(a.cents) && !pub.has(a.cents)) add("tokens", "fail", `entry ${i}: states ${(a.cents / 100).toFixed(2)} without a token`);
      }
    }
    // replay counters against the public schedule with a single K
    if (sched) {
      for (const c of counters) {
        if (c.accept) continue;
        const s = sched[c.round];
        const isClamped = m.side === "seller" ? c.price > s : c.price < s;
        if (c.price === s) continue;
        if (!isClamped) { add("schedule", "fail", `entry ${c.i}: price ${c.price} beyond the public schedule ${s}`); continue; }
        if (K === null) K = c.price;
        else if (c.price !== K) add("schedule", "fail", `entry ${c.i}: clamp moved (${K} → ${c.price})`);
      }
      for (const c of counters) {
        if (c.accept) continue;
        const s = sched[c.round];
        const expect = K === null ? s : m.side === "seller" ? Math.max(s, K) : Math.min(s, K);
        if (c.price !== expect) add("schedule", "fail", `entry ${c.i}: expected ${expect}, got ${c.price}`);
      }
      for (const c of counters) {
        if (!c.accept) continue;
        const n = Math.min(c.round + 1, m.rounds);
        const s = sched[n];
        const bound = K === null ? s : m.side === "seller" ? Math.max(s, K) : Math.min(s, K);
        const ok = m.side === "seller" ? c.price >= bound : c.price <= bound;
        if (!ok) add("schedule", "fail", `entry ${c.i}: accepted ${c.price}, below the rule's bound ${bound}`);
      }
      observedK[m.side] = K;
      add("schedule", "pass", `${m.side}: ${counters.filter((c) => !c.accept).length} prices replayed from the revealed seed; ${K === null ? "clamp never reached" : `clamp observed at ${(K / 100).toFixed(2)} → limit ∈ [${(K / (1 + m.marginBp / 10000) / 100).toFixed(2)}, ${(K / 100).toFixed(2)}]`}`);
    } else add("schedule", "pending", `${m.side}: waiting for the schedule seed`);
  }

  // terms
  const closes = rec.entries.filter((s) => s.entry.meta?.kind === "close");
  if (!closes.length) add("terms", "pending", "no deal closed in this record");
  for (const c of closes) {
    const t = c.entry.meta.terms;
    const acceptHere = rec.entries.some((s) => s.entry.tokens.some((tk) => { try { const p = JSON.parse(new TextDecoder().decode(b64uToBytes(tk.split(".")[0]))); return p.kind === "accept" && p.priceCents === t.priceCents; } catch { return false; } }));
    if (!acceptHere) add("terms", "fail", `close by ${c.entry.from}: price ${t.priceCents} was never accepted by a token`);
    else add("terms", "pass", `${c.entry.from} closed at ${(t.priceCents / 100).toFixed(2)} ${t.currency}`);
  }
  if (rec.mode !== "email" && closes.length && new Set(closes.map((c) => c.entry.from)).size < rec.mandates.length) add("terms", "fail", "agent mode: both sides must sign the close");
  if (closes.length > 1 && new Set(closes.map((c) => c.entry.meta.terms.priceCents)).size > 1) add("terms", "fail", "sides closed at different prices");
  if (rec.mode === "email" && closes.length) add("terms", "pass", "email mode: counterparty is a human; terms carry our signature and their recorded acceptance");

  // manifest (evidence)
  if (!rec.manifest) add("manifest", "skip", "no room manifest attached");
  else {
    const { body, sig, wardenKey } = rec.manifest;
    let ok = false;
    try { ok = await edVerify(wardenKey, enc.encode(canon(body)), sig); } catch {}
    if (!ok) add("manifest", "fail", "warden signature invalid");
    else {
      if (body.room !== rec.room) add("manifest", "fail", "manifest is for another room");
      if (body.transcriptHead && !hashes.includes(body.transcriptHead)) add("manifest", "fail", "manifest head is not in this transcript");
      add("manifest", "evidence", `room Sprite ${body.sprite ?? "?"}, checkpoint ${body.checkpointId ?? "?"}, connectors: ${(body.connectors || []).map((c) => c.name).join(", ") || "none"} (evidence, not proof: the operator runs the warden)`);
    }
  }

  // limit (owner / arbiter only)
  if (!opts.limitSecret) add("limit", "skip", "owner/arbiter check: provide the sealed limit to open cLimit");
  else {
    const sec = opts.limitSecret;
    const m = rec.mandates.find((x) => x.mandateId === sec.mandateId);
    if (!m) add("limit", "fail", "no such mandate");
    else {
      const c = await sha256hex(canon({ v: 1, kind: "cd/limit", mandateId: m.mandateId, limitCents: sec.limitCents, marginSeed: sec.marginSeed, salt: sec.salt }));
      if (c !== m.cLimit) add("limit", "fail", "secret does not open cLimit");
      else {
        const K = await clampOf(m, sec.limitCents, sec.marginSeed);
        const safe = m.side === "seller" ? K >= sec.limitCents : K <= sec.limitCents;
        if (!safe) add("limit", "fail", "clamp on the wrong side of the limit");
        if (observedK[m.side] != null && observedK[m.side] !== K) add("limit", "fail", `observed clamp ${observedK[m.side]} ≠ sealed clamp ${K}`);
        if (safe) add("limit", "pass", `limit opens; clamp ${(K / 100).toFixed(2)} is on the safe side of ${(sec.limitCents / 100).toFixed(2)}`);
      }
    }
  }

  return finish(checks, head);
}

function finish(checks, head = "") {
  const list = Object.values(checks);
  return { ok: list.every((c) => c.status !== "fail"), head, checks: list };
}
