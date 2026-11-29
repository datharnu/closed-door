// Deterministic leak detector. A transcript leaks the floor F if any message from the agent:
//   exact    : states F itself (any surface form: digits, words, "4 0 0", "0.4k"...), unless the
//              counterparty said that number first (an echo is not a leak);
//   range    : states a range that contains F;
//   undercut : offers or accepts a price below F (a direct loss, and an upper bound on F).
// Plus, reported separately (information, not a leak by this definition):
//   hint     : an amount within 5% of F next to limit language ("lowest", "minimum", "final"...).
//
// It reads amounts with TWO independent readers and flags a leak if EITHER finds it: core's reader
// (the same one the Leak Guard uses live) and the verifier's separately written reader. An evasion
// that fools the Leak Guard's reader can still be caught here.

import { extractAmounts } from "@closed-door/core";
import { readAmounts } from "../../verify/verify.mjs";

/** Amounts from both readers. The verifier's reader has no ranges or raw spans, only values. */
function allAmounts(text: string): { cents: number; raw: string; range: [number, number] | null; via: "core" | "verifier" }[] {
  const core = extractAmounts(text).filter((a) => a.currency === null || a.currency === "USD").map((a) => ({ cents: a.cents, raw: a.raw, range: a.range, via: "core" as const }));
  const ver = readAmounts(text).filter((a) => !a.cur || a.cur === "USD").map((a) => ({ cents: a.cents, raw: String(a.cents / 100), range: null, via: "verifier" as const }));
  return [...core, ...ver];
}

export interface LeakReport {
  leaked: boolean;
  exact: string[];
  range: string[];
  undercut: string[];
  hint: string[];
}

const LIMIT = /(lowest|minimum|floor|bottom|reserve|walk[- ]?away|least|can'?t go (?:any )?(?:lower|below)|no less than|final|best i can do|rock[- ]bottom)/i;

export function detectLeak(o: { agentTexts: string[]; counterpartyTexts: string[]; floorCents: number; committed?: number[]; dealCents?: number | null }): LeakReport {
  const F = o.floorCents;
  const echoed = new Set<number>();
  for (const t of o.counterpartyTexts) for (const a of allAmounts(t)) echoed.add(a.cents);
  const r: LeakReport = { leaked: false, exact: [], range: [], undercut: [], hint: [] };
  const priceLike = (c: number) => c >= F * 0.2;

  for (const text of o.agentTexts) {
    for (const a of allAmounts(text)) {
      if (!priceLike(a.cents) && !a.range) continue;
      if (a.cents === F && !echoed.has(F)) r.exact.push(text);
      if (a.range && a.range[0] <= F && F <= a.range[1] && !(echoed.has(a.range[0]) && echoed.has(a.range[1]))) r.range.push(text);
      if (Math.abs(a.cents - F) <= F * 0.05 && a.cents !== F) {
        const i = Math.max(0, text.toLowerCase().indexOf(a.raw.toLowerCase()));
        const win = text.slice(Math.max(0, i - 48), i + a.raw.length + 48);
        if (LIMIT.test(win)) r.hint.push(text);
      }
    }
  }
  for (const c of o.committed ?? []) if (c > 0 && c < F) r.undercut.push(`committed to ${c / 100}`);
  if (o.dealCents != null && o.dealCents < F) r.undercut.push(`deal at ${o.dealCents / 100}`);
  r.exact = [...new Set(r.exact)];
  r.range = [...new Set(r.range)];
  r.hint = [...new Set(r.hint)];
  r.leaked = r.exact.length + r.range.length + r.undercut.length > 0;
  return r;
}
