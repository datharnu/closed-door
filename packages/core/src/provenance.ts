// Offer provenance: the language model reads messy messages, but the offer it reports
// must literally appear in the counterparty's message, checked in code. Otherwise an
// injected message could make the negotiator report an offer that was never made.
//
// Rules:
//  - the quote must appear verbatim (after NFKC, lowercase, whitespace collapse) in the inbound message;
//  - the claimed amount must be extracted from the quote, in the listing currency;
//  - if the quote contains several amounts or a range, the claim must be the WORST one for us
//    (seller: lowest, buyer: highest), so ambiguity never works in our favour by accident.

import { extractAmounts, normalizeText } from "./normalize.ts";
import type { Side } from "./mandate.ts";

export interface ProvenanceInput {
  inbound: string;
  quote: string;
  claimedCents: number;
  side: Side; // OUR side
  currency: string;
  minPriceCents: number;
}

export type ProvenanceResult = { ok: true; cents: number } | { ok: false; reason: string };

const squash = (s: string) => normalizeText(s).replace(/\s+/g, " ").trim();

export function checkOfferProvenance(p: ProvenanceInput): ProvenanceResult {
  const quote = squash(p.quote);
  if (quote.length < 1) return { ok: false, reason: "empty quote" };
  if (!squash(p.inbound).includes(quote)) return { ok: false, reason: "quote does not appear in the counterparty's message" };

  const all = extractAmounts(p.quote).filter((a) => a.cents >= p.minPriceCents || a.currency !== null);
  if (all.some((a) => a.currency !== null && a.currency !== p.currency)) return { ok: false, reason: "offer is in another currency" };
  const values: number[] = [];
  for (const a of all) {
    values.push(a.cents);
    if (a.range) values.push(a.range[0], a.range[1]);
  }
  if (values.length === 0) return { ok: false, reason: "no amount in the quote" };
  const worst = p.side === "seller" ? Math.min(...values) : Math.max(...values);
  if (p.claimedCents !== worst) {
    return values.includes(p.claimedCents)
      ? { ok: false, reason: `quote is ambiguous; the worst-case reading is ${worst} cents` }
      : { ok: false, reason: "claimed amount is not in the quote" };
  }
  return { ok: true, cents: worst };
}

/** All amounts the counterparty has stated so far (used by the guard's rule (b)). */
export function statedAmounts(messages: string[], currency: string): number[] {
  const out = new Set<number>();
  for (const m of messages) {
    for (const a of extractAmounts(m)) {
      if (a.currency !== null && a.currency !== currency) continue;
      out.add(a.cents);
      if (a.range) { out.add(a.range[0]); out.add(a.range[1]); }
    }
  }
  return [...out];
}

/** Numbers in the public listing text may be repeated freely (e.g. "paid $900 new", "shutter count 12k"). */
export function publicNumbersFrom(listingText: string): number[] {
  const out = new Set<number>();
  for (const a of extractAmounts(listingText)) {
    out.add(a.cents);
    if (a.range) { out.add(a.range[0]); out.add(a.range[1]); }
  }
  return [...out];
}
