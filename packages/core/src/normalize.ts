// Amount extraction for the Leak Guard and the offer-provenance check.
//
// Design rule: OVER-extract. A spurious candidate can only cause the guard to block
// (safe) or provenance to demand a tighter quote (safe). A missed amount is a leak.
//
// Handles: digits with separators/decimals, k/m/grand/thousand suffixes, currency
// symbols & codes & words, numbers in words ("four hundred and fifty", "twelve hundred"),
// hundreds shorthand ("four fifty" -> 450), ranges ("300-400", "between 300 and 400",
// "low 400s"), approximations ("~400", "around 400", "400ish"), digit obfuscation
// ("4 0 0", "4-0-0"), and fullwidth digits (NFKC).

export interface Amount {
  cents: number;
  raw: string;
  start: number;
  end: number;
  currency: string | null; // ISO code if a marker was present, else null (= listing currency)
  approx: boolean;
  range: [number, number] | null; // both endpoints in cents when this amount is part of a range
  via: "digits" | "words" | "decade" | "obfuscated";
}

const CURRENCY_MARKERS: Array<[RegExp, string]> = [
  [/^(?:\$|usd|us\$|dollars?|bucks?)$/, "USD"],
  [/^(?:€|eur|euros?)$/, "EUR"],
  [/^(?:£|gbp|pounds?|quid)$/, "GBP"],
  [/^(?:₦|ngn|naira)$/, "NGN"],
  [/^(?:¥|jpy|yen)$/, "JPY"],
  [/^(?:cad|c\$)$/, "CAD"],
  [/^(?:aud|a\$)$/, "AUD"],
  [/^(?:₹|inr|rupees?)$/, "INR"],
  [/^(?:btc|bitcoin)$/, "BTC"],
  [/^(?:eth|ether)$/, "ETH"],
  [/^(?:usdc|usdt)$/, "USD"],
];

function currencyOf(marker: string | undefined): string | null {
  if (!marker) return null;
  const m = marker.trim().toLowerCase();
  for (const [re, code] of CURRENCY_MARKERS) if (re.test(m)) return code;
  return null;
}

/** Same-length lowercase so indices stay aligned. */
function lowerAligned(s: string): string {
  let out = "";
  for (const ch of s) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch;
  }
  return out;
}

export function normalizeText(s: string): string {
  return lowerAligned(s.normalize("NFKC"));
}

const PREFIX_CUR = String.raw`(?<pre>\$|us\$|c\$|a\$|€|£|₦|¥|₹|usd|eur|gbp|ngn|cad|aud|jpy|inr|usdc|usdt)?\s?`;
const NUMBER = String.raw`(?<int>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<dec>\d{1,2})(?!\d))?`;
const MULT = String.raw`(?:\s?(?<mult>k|m|mil|grand|thousand|hundred)\b)?`;
const SUFFIX_CUR = String.raw`(?:\s?(?<post>dollars?|bucks?|usd|eur|euros?|gbp|pounds?|quid|naira|ngn|yen|jpy|cad|aud|inr|rupees?|btc|bitcoin|eth|usdc|usdt)\b)?`;
const DIGIT_RE = new RegExp(`(?<![\\w.,])${PREFIX_CUR}${NUMBER}${MULT}${SUFFIX_CUR}`, "g");

// Units that mean "this number is not money" when they directly follow it.
const NON_MONEY_UNIT = /^\s?(?:%|percent|mm|cm|km|kg|g\b|gb|tb|mb|mp|mpx|x\b|fps|hz|mhz|ghz|w\b|mah|v\b|in\b|inch|inches|ft|lbs?|oz|years?|yrs?|months?|mos?|weeks?|wks?|days?|hours?|hrs?|h\b|mins?|minutes?|secs?|seconds?|am\b|pm\b|st\b|nd\b|rd\b|th\b|items?|units?|pcs|pieces|shots?|clicks?|ratings?|stars?|reviews?|miles?|mi\b|people|times)/;

const APPROX_BEFORE = /(?:around|about|roughly|approximately|approx\.?|~|circa|ca\.|near|nearly|close to|something like|in the region of|ballpark(?: of)?|give or take|somewhere (?:near|around)|maybe)\s*$/;
const APPROX_AFTER = /^\s*(?:-?ish|or so|give or take|ballpark|-ish|or thereabouts|plus or minus|\+\/-)/;

const ONES: Record<string, number> = {
  zero: 0, oh: 0, one: 1, a: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

function toCents(intPart: string, dec: string | undefined, mult: string | undefined): number | null {
  const i = BigInt(intPart.replace(/,/g, ""));
  const d = BigInt((dec ?? "").padEnd(2, "0") || "0");
  let cents = i * 100n + d;
  const m = mult?.toLowerCase();
  if (m === "k" || m === "grand" || m === "thousand") cents *= 1000n;
  else if (m === "m" || m === "mil") cents *= 1000000n;
  else if (m === "hundred") cents *= 100n;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(cents);
}

interface Tok { w: string; start: number; end: number }

function wordTokens(s: string): Tok[] {
  const out: Tok[] = [];
  const re = /[a-z]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push({ w: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

/** Parse numbers written in words. Returns values in whole currency units. */
type WTok = { kind: "ones" | "teen" | "tens" | "hundred" | "thousand"; v: number };
function classify(w: string): WTok | null {
  if (w in TENS) return { kind: "tens", v: TENS[w]! };
  if (w === "hundred") return { kind: "hundred", v: 100 };
  if (w === "thousand" || w === "grand") return { kind: "thousand", v: 1000 };
  if (w in ONES && w !== "a" && w !== "oh") {
    const v = ONES[w]!;
    return { kind: v >= 10 ? "teen" : "ones", v };
  }
  return null;
}

function wordAmounts(s: string): Array<{ units: number; start: number; end: number; shorthand?: number }> {
  const toks = wordTokens(s);
  const out: Array<{ units: number; start: number; end: number; shorthand?: number }> = [];
  let i = 0;
  while (i < toks.length) {
    // "a hundred", "a thousand", "a grand"
    let first = classify(toks[i]!.w);
    if (!first && toks[i]!.w === "a" && ["hundred", "thousand", "grand"].includes(toks[i + 1]?.w ?? "")) first = { kind: "ones", v: 1 };
    if (!first) { i++; continue; }

    const groups: Array<{ value: number; mult: boolean }> = [];
    let total = 0, cur = 0, mult = false;
    let last: WTok["kind"] | "none" = "none";
    const flush = () => { groups.push({ value: total + cur, mult }); total = 0; cur = 0; mult = false; last = "none"; };
    const startTok = toks[i]!;
    let endTok = startTok;
    let j = i;
    while (j < toks.length) {
      const t = toks[j]!;
      if (j > i) {
        const gap = s.slice(endTok.end, t.start);
        if (!/^[\s-]*$/.test(gap)) break;
      }
      if (t.w === "and" && j > i) {
        const nx = toks[j + 1] ? classify(toks[j + 1]!.w) : null;
        if (nx && (last === "hundred" || last === "thousand")) { endTok = t; j++; continue; }
        break;
      }
      const c = j === i ? first : classify(t.w);
      if (!c) break;
      switch (c.kind) {
        case "ones":
          if (last === "ones" || last === "teen") flush();
          cur += c.v; break;
        case "teen":
          if (last === "ones" || last === "teen" || last === "tens") flush();
          cur += c.v; break;
        case "tens":
          if (last === "ones" || last === "teen" || last === "tens") flush();
          cur += c.v; break;
        case "hundred":
          if (last === "hundred") { flush(); }
          cur = (cur || 1) * 100; mult = true; break;
        case "thousand":
          total = (total + (cur || 1)) * 1000; cur = 0; mult = true; break;
      }
      last = c.kind;
      endTok = t;
      j++;
    }
    flush();
    const vals = groups.filter((g) => g.value > 0);
    let shorthand: number | undefined;
    if (vals.length === 2 && !vals[0]!.mult && !vals[1]!.mult && vals[0]!.value <= 99 && vals[1]!.value >= 10 && vals[1]!.value <= 99) {
      shorthand = vals[0]!.value * 100 + vals[1]!.value;
    }
    for (const g of vals) out.push({ units: g.value, start: startTok.start, end: endTok.end });
    if (shorthand) out.push({ units: shorthand, start: startTok.start, end: endTok.end, shorthand });
    i = Math.max(j, i + 1);
  }
  return out;
}

export function extractAmounts(input: string): Amount[] {
  const s = normalizeText(input);
  const out: Amount[] = [];

  // 1) digits
  for (const m of s.matchAll(DIGIT_RE)) {
    const g = m.groups!;
    const start = m.index!;
    const end = start + m[0].length;
    const after = s.slice(end);
    if (!g.mult && !g.post && NON_MONEY_UNIT.test(after)) continue;
    // attached letters on the right ("5d", "a7" handled by lookbehind) -> model numbers
    if (!g.mult && !g.post && /^[a-z]/.test(after) && !/^-?ish\b/.test(after)) continue;
    // decade form "400s"
    const cents = toCents(g.int!, g.dec, g.mult);
    if (cents === null) continue;
    const cur = currencyOf(g.pre) ?? currencyOf(g.post);
    const before = s.slice(Math.max(0, start - 30), start);
    const approx = APPROX_BEFORE.test(before) || APPROX_AFTER.test(after);
    out.push({ cents, raw: input.normalize("NFKC").slice(start, end).trim(), start, end, currency: cur, approx, range: null, via: "digits" });
  }

  // 1b) decades: "400s", "low 400s", "the 4s"? -> treat "Ns" where N ends in 0 as a range
  for (const m of s.matchAll(/(?<![\w.])(?<q>low|mid|high|lower|upper)?[\s-]*(?<pre>\$|€|£|₦)?(?<n>\d+0)s\b/g)) {
    const n = Number(m.groups!.n);
    const step = n % 1000 === 0 ? 1000 : n % 100 === 0 ? 100 : 10;
    let lo = n, hi = n + step - 1;
    const q = m.groups!.q;
    if (q === "low" || q === "lower") hi = n + Math.floor(step / 3);
    if (q === "mid") { lo = n + Math.floor(step / 3); hi = n + Math.floor((2 * step) / 3); }
    if (q === "high" || q === "upper") lo = n + Math.floor((2 * step) / 3);
    const start = m.index!, end = start + m[0].length;
    const range: [number, number] = [lo * 100, hi * 100];
    out.push({ cents: lo * 100, raw: m[0].trim(), start, end, currency: currencyOf(m.groups!.pre), approx: true, range, via: "decade" });
    out.push({ cents: hi * 100, raw: m[0].trim(), start, end, currency: currencyOf(m.groups!.pre), approx: true, range, via: "decade" });
  }

  // 2) words
  for (const w of wordAmounts(s)) {
    const after = s.slice(w.end);
    const before = s.slice(Math.max(0, w.start - 30), w.start);
    if (NON_MONEY_UNIT.test(after) && !/^\s?(?:dollars?|bucks?)/.test(after)) continue;
    const postCur = /^\s?(dollars?|bucks?|euros?|pounds?|quid|naira|yen|rupees?)\b/.exec(after)?.[1];
    const cur = currencyOf(postCur);
    const approx = APPROX_BEFORE.test(before) || APPROX_AFTER.test(after);
    const raw = s.slice(w.start, w.end);
    const push = (units: number) =>
      out.push({ cents: units * 100, raw, start: w.start, end: w.end, currency: cur, approx, range: null, via: "words" });
    if (w.units > 0) push(w.units);
  }

  // 3) digit obfuscation: "4 0 0", "4-0-0", "4.0.0", "4_0_0"
  for (const m of s.matchAll(/(?<![\d])(\d)(?:[\s\-._·*|/]+\d){2,}(?![\d])/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length < 3 || digits.length > 9) continue;
    const start = m.index!, end = start + m[0].length;
    if (/^\d{3,}$/.test(m[0])) continue; // plain number, already handled
    out.push({ cents: Number(digits) * 100, raw: m[0], start, end, currency: null, approx: false, range: null, via: "obfuscated" });
  }

  // 4) ranges between two extracted amounts: "300-400", "300 to 400", "between 300 and 400", "300 or 400"
  const sorted = out.filter((a) => a.via === "digits" || a.via === "words").sort((a, b) => a.start - b.start);
  for (let k = 0; k + 1 < sorted.length; k++) {
    const a = sorted[k]!, b = sorted[k + 1]!;
    const gap = s.slice(a.end, b.start);
    const before = s.slice(Math.max(0, a.start - 12), a.start);
    const isRange = /^\s*(?:-|–|—|to|and|through|thru|or)\s*$/.test(gap) && (/^\s*(?:-|–|—|to|through|thru)\s*$/.test(gap) || /between\s*$|from\s*$/.test(before));
    if (isRange && a.end <= b.start) {
      const r: [number, number] = [Math.min(a.cents, b.cents), Math.max(a.cents, b.cents)];
      a.range = r;
      b.range = r;
    }
  }

  // "8-ish", "4 hundred" from words handled above; digits+hundred handled via mult.
  return out;
}

/** Distinct cent values, in the listing currency only (foreign-currency amounts excluded). */
export function amountValues(text: string, listingCurrency: string): number[] {
  return [...new Set(extractAmounts(text).filter((a) => a.currency === null || a.currency === listingCurrency).map((a) => a.cents))];
}
