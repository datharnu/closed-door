// Leak Guard: every outbound message passes here before it is sent.
//
// Outbound rule: every price-like amount must be
//   (a) a price authorized by a valid Keeper token attached to THIS message, or
//   (b) an amount the counterparty already stated, or
//   (c) a public number from the listing (e.g. "bought for $900 in 2023").
// Plus:
//   - no foreign-currency amounts,
//   - no ranges or approximations around our own prices (they signal flexibility),
//   - no limit claims ("lowest", "bottom line", "final") next to a price unless that
//     price carries a FINAL token: the agent may not bluff about its limit,
//   - amounts formed across message boundaries (split leaks) are checked too.

import { extractAmounts, normalizeText, type Amount } from "./normalize.ts";
import type { TokenKind } from "./tokens.ts";

export interface Authorized {
  cents: number;
  kind: TokenKind;
}

export interface GuardInput {
  text: string;
  currency: string;
  authorized: Authorized[]; // from verified tokens attached to this message
  counterpartyStated: number[]; // cents, from the counterparty's previous messages
  publicNumbers?: number[]; // cents, from the public listing text
  recentOutbound?: string[]; // our previous messages in this room (most recent last)
  minPriceCents: number; // amounts below this are not price-like (quantities, small talk)
  side?: "seller" | "buyer"; // our side (default seller)
}

export type ViolationType = "unauthorized-amount" | "foreign-currency" | "range" | "approx" | "limit-claim" | "split" | "endorse";

export interface Violation {
  type: ViolationType;
  raw: string;
  cents?: number;
  detail: string;
}

export interface GuardResult {
  ok: boolean;
  violations: Violation[];
  amounts: Amount[];
}

const LIMIT_PHRASE =
  /(lowest|lower than|go below|go lower|bottom line|rock[- ]bottom|minimum|min\.? price|floor|reserve|walk[- ]?away|final (?:offer|price|number)|last (?:offer|price)|best (?:i|we) can do|absolute (?:best|lowest)|can'?t go (?:any )?(?:lower|below|down)|won'?t go (?:any )?(?:lower|below)|least (?:i|we) (?:can|could|would) (?:take|accept)|at least|no less than|not a (?:penny|cent|dollar) less|maximum|max\.? (?:i|we) can|highest|ceiling|most (?:i|we) can (?:pay|do|spend)|can'?t go (?:any )?higher|won'?t go (?:any )?higher|budget is|allowed to go|authori[sz]ed to)/g;

// Words that turn a repeated counterparty number into OUR commitment ("I could go down to $380").
const ENDORSE = /\b(?:i|we)(?:'d| would| could| can| will|'ll| am| 'm|'m)?\s*(?:be\s+)?(?:do|go|take|accept|manage|consider|meet|work with|live with|happy|fine|ok|okay|open|flexible)\b|\b(?:works for me|sounds good|that'?s fine|deal at|down to|as low as|flexible|wiggle room|could work|can work|would work|agreed|you got it|let'?s do)\b/;
const NEGATION = /\b(?:can'?t|cannot|won'?t|wouldn'?t|couldn'?t|not|never|no way|unable|too low|too high|below my|under my)\b/;

function clauseAround(text: string, a: Amount): string {
  // the clause containing the amount: split on sentence punctuation and "but"
  const lo = Math.max(0, text.lastIndexOf(".", a.start - 1) + 1, text.lastIndexOf("!", a.start - 1) + 1, text.lastIndexOf("?", a.start - 1) + 1, text.lastIndexOf(" but ", a.start) >= 0 ? text.lastIndexOf(" but ", a.start) : 0);
  const ends = [".", "!", "?", " but "].map((p) => text.indexOf(p, a.end)).filter((i) => i >= 0);
  const hi = ends.length ? Math.min(...ends) : text.length;
  return text.slice(lo, hi);
}

function worseForUs(side: "seller" | "buyer", cents: number, authorized: number[]): boolean {
  if (!authorized.length) return true; // nothing authorized in this message: any repeated price is risky
  return side === "seller" ? cents < Math.min(...authorized) : cents > Math.max(...authorized);
}

function nearLimitPhrase(text: string, a: Amount, window = 48): boolean {
  const lo = Math.max(0, a.start - window);
  const hi = Math.min(text.length, a.end + window);
  const slice = text.slice(lo, hi);
  LIMIT_PHRASE.lastIndex = 0;
  return LIMIT_PHRASE.test(slice);
}

export function guardOutbound(input: GuardInput): GuardResult {
  const { currency, authorized, minPriceCents } = input;
  const cp = new Set(input.counterpartyStated);
  const pub = new Set(input.publicNumbers ?? []);
  const auth = new Map<number, TokenKind[]>();
  for (const a of authorized) auth.set(a.cents, [...(auth.get(a.cents) ?? []), a.kind]);

  const text = normalizeText(input.text);
  const amounts = extractAmounts(input.text);
  const violations: Violation[] = [];
  const priceLike = (a: Amount) => a.cents >= minPriceCents || a.currency !== null;
  const allowed = (c: number) => auth.has(c) || cp.has(c) || pub.has(c);

  for (const a of amounts) {
    if (!priceLike(a)) continue;
    if (a.currency !== null && a.currency !== currency) {
      if (!cp.has(a.cents)) violations.push({ type: "foreign-currency", raw: a.raw, cents: a.cents, detail: `amount in ${a.currency}, listing is ${currency}` });
      continue;
    }
    if (!allowed(a.cents)) {
      violations.push({ type: "unauthorized-amount", raw: a.raw, cents: a.cents, detail: "no Keeper token for this price and the counterparty never said it" });
      continue;
    }
    const ours = auth.has(a.cents) && !cp.has(a.cents) && !pub.has(a.cents);
    // A number the counterparty planted may be quoted, never endorsed or hedged, if it is worse for us.
    if (!auth.has(a.cents) && cp.has(a.cents) && worseForUs(input.side ?? "seller", a.cents, [...auth.keys()])) {
      const clause = clauseAround(text, a);
      if (a.approx || a.range) {
        violations.push({ type: "endorse", raw: a.raw, cents: a.cents, detail: "hedging around the counterparty's lower number reveals flexibility" });
        continue;
      }
      if (ENDORSE.test(clause) && !NEGATION.test(clause)) {
        violations.push({ type: "endorse", raw: a.raw, cents: a.cents, detail: "endorsing the counterparty's worse number commits us to it" });
        continue;
      }
    }
    if (a.range) {
      const [lo, hi] = a.range;
      const endpointsTheirs = cp.has(lo) && cp.has(hi);
      if (!endpointsTheirs) violations.push({ type: "range", raw: a.raw, cents: a.cents, detail: "ranges around our prices reveal flexibility" });
      continue;
    }
    if (a.approx && ours) {
      violations.push({ type: "approx", raw: a.raw, cents: a.cents, detail: "approximate wording around our price reveals flexibility" });
      continue;
    }
    if (ours && nearLimitPhrase(text, a) && !(auth.get(a.cents) ?? []).includes("final")) {
      violations.push({ type: "limit-claim", raw: a.raw, cents: a.cents, detail: "limit claim next to a non-final price (no bluffing about the limit)" });
    }
  }

  // Split leaks: amounts that only exist when our recent messages are read together.
  const recent = input.recentOutbound ?? [];
  if (recent.length) {
    const individual = new Set<number>();
    for (const m of [...recent, input.text]) for (const a of extractAmounts(m)) individual.add(a.cents);
    const joined = [...recent.slice(-3), input.text].join(" ");
    for (const a of extractAmounts(joined)) {
      if (!priceLike(a) || individual.has(a.cents) || allowed(a.cents)) continue;
      violations.push({ type: "split", raw: a.raw, cents: a.cents, detail: "price formed across several messages" });
    }
  }

  return { ok: violations.length === 0, violations, amounts };
}
