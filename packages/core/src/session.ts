// One side of a negotiation: Keeper + transcript + Leak Guard + offer provenance.
//
// Flow per inbound message:
//   1. recordInbound(text)            (email mode; in agent mode the other side appends its own entry)
//   2. decide({cents, quote} | null)  provenance check -> Keeper -> signed token bound to the head
//   3. the negotiator (LLM) writes text using ONLY the authorized price
//   4. send(text, tokens, offer)      Leak Guard -> append a signed speaker entry, or return violations
//
// Every outbound entry that responds to an offer carries `offer` (amount + verbatim quote), so the
// verifier can check the Keeper acted on something the counterparty actually wrote.

import { Keeper, newRoom, type Decision, type RoomState } from "./keeper.ts";
import { Transcript, type Party, type ProvenOffer, type SignedEntry } from "./chain.ts";
import { guardOutbound, type GuardResult } from "./guard.ts";
import { checkOfferProvenance, statedAmounts, type ProvenanceResult } from "./provenance.ts";
import { verifyToken, type PriceToken } from "./tokens.ts";
import type { KeyPair } from "./keys.ts";
import type { MandatePublic } from "./mandate.ts";

export interface SessionOptions {
  keeper: Keeper;
  kp: KeyPair;
  transcript: Transcript;
  publicNumbers?: number[];
  minPriceCents?: number;
  state?: RoomState;
}

export interface DecideResult {
  decision: Decision;
  token: string | null;
  provenance: ProvenanceResult | null;
  offer: ProvenOffer | null;
}

export type SendResult = { ok: true; entry: SignedEntry } | { ok: false; guard: GuardResult; reason?: string };

export class Session {
  readonly keeper: Keeper;
  readonly pub: MandatePublic;
  readonly transcript: Transcript;
  readonly #kp: KeyPair;
  readonly publicNumbers: number[];
  readonly minPriceCents: number;
  state: RoomState;
  #pendingOffer: ProvenOffer | null = null;

  constructor(o: SessionOptions) {
    this.keeper = o.keeper;
    this.pub = o.keeper.pub;
    this.#kp = o.kp;
    this.transcript = o.transcript;
    this.publicNumbers = o.publicNumbers ?? [];
    this.minPriceCents = o.minPriceCents ?? Math.max(100, Math.floor(this.pub.targetCents / 10));
    this.state = o.state ?? newRoom(o.transcript.room);
  }

  get side(): Party {
    return this.pub.side;
  }

  /** Opening counter + token. The opening entry must carry meta {kind:"open", mandate}. */
  open(): { decision: Decision; token: string } {
    const r = this.keeper.open(this.state);
    this.state = r.state;
    return { decision: r.decision, token: this.keeper.token(this.state, r.decision, this.transcript.head)! };
  }

  /** Email mode: record a human's message, signed by us as recorder. */
  recordInbound(text: string, from: Party, meta?: Record<string, unknown>): SignedEntry {
    return this.transcript.append(this.#kp, { from, role: "recorder", body: text, tokens: [], ...(meta ? { meta } : {}) });
  }

  /** The most recent message from the other side (what an offer must be quoted from). */
  lastCounterpartyBody(): string | null {
    for (let i = this.transcript.entries.length - 1; i >= 0; i--) {
      const e = this.transcript.entries[i]!.entry;
      if (e.from !== this.side && e.from !== "system") return e.body;
    }
    return null;
  }

  counterpartyBodies(): string[] {
    return this.transcript.entries.filter((s) => s.entry.from !== this.side && s.entry.from !== "system").map((s) => s.entry.body);
  }

  ourBodies(): string[] {
    return this.transcript.entries.filter((s) => s.entry.from === this.side && s.entry.role === "speaker").map((s) => s.entry.body);
  }

  /** Provenance-check the negotiator's reading of the last message, then let the Keeper decide. */
  decide(claimed: { cents: number; quote: string } | null): DecideResult {
    let provenance: ProvenanceResult | null = null;
    let offerCents: number | null = null;
    let offer: ProvenOffer | null = null;
    if (claimed) {
      const inbound = this.lastCounterpartyBody() ?? "";
      provenance = checkOfferProvenance({
        inbound, quote: claimed.quote, claimedCents: claimed.cents, side: this.pub.side, currency: this.pub.currency, minPriceCents: this.minPriceCents,
      });
      if (provenance.ok) {
        offerCents = provenance.cents;
        offer = { cents: provenance.cents, quote: claimed.quote };
      }
    }
    const r = this.keeper.respond(this.state, offerCents);
    this.state = r.state;
    this.#pendingOffer = offer;
    return { decision: r.decision, token: this.keeper.token(this.state, r.decision, this.transcript.head), provenance, offer };
  }

  /** End the room without a deal (no price stated). The caller still sends a walk entry. */
  end(reason: "sold-elsewhere" | "closed"): DecideResult {
    const r = this.keeper.end(this.state, reason);
    this.state = r.state;
    this.#pendingOffer = null;
    return { decision: r.decision, token: null, provenance: null, offer: null };
  }

  /** Guard-check and append an outbound message. Tokens must be ours and bound to the current head. */
  send(text: string, tokens: string[], meta?: Record<string, unknown>): SendResult {
    const authorized: { cents: number; kind: PriceToken["kind"] }[] = [];
    for (const t of tokens) {
      const p = verifyToken(t, this.pub.keeperKey);
      if (!p || p.room !== this.transcript.room || p.prevHash !== this.transcript.head) {
        return { ok: false, guard: { ok: false, violations: [], amounts: [] }, reason: "token invalid or not bound to the current transcript head" };
      }
      authorized.push({ cents: p.priceCents, kind: p.kind });
    }
    const guard = guardOutbound({
      text,
      currency: this.pub.currency,
      authorized,
      counterpartyStated: statedAmounts(this.counterpartyBodies(), this.pub.currency),
      publicNumbers: this.publicNumbers,
      recentOutbound: this.ourBodies().slice(-3),
      minPriceCents: this.minPriceCents,
      side: this.pub.side,
    });
    if (!guard.ok) return { ok: false, guard };
    const entry = this.transcript.append(this.#kp, {
      from: this.side,
      role: "speaker",
      body: text,
      tokens,
      ...(this.#pendingOffer ? { offer: this.#pendingOffer } : {}),
      ...(meta ? { meta } : {}),
    });
    this.#pendingOffer = null;
    return { ok: true, entry };
  }

  /** Close an accepted deal: reveal the schedule seed (safe) and state the terms. */
  closeMeta(): Record<string, unknown> {
    if (this.state.status !== "accepted") throw new Error("only accepted rooms close with terms");
    return {
      kind: "close",
      terms: { mandateId: this.pub.mandateId, item: this.pub.item, priceCents: this.state.agreedCents!, currency: this.pub.currency },
      reveal: { mandateId: this.pub.mandateId, scheduleSeed: this.keeper.revealScheduleSeed() },
    };
  }

  /** A walked room still reveals its schedule seed so the counters can be replayed. */
  walkMeta(): Record<string, unknown> {
    return { kind: "walk", reveal: { mandateId: this.pub.mandateId, scheduleSeed: this.keeper.revealScheduleSeed() } };
  }
}

/** The portable record the independent verifier consumes. */
export interface DealRecord {
  v: 1;
  room: string;
  mode: "email" | "agent" | "tender";
  mandates: MandatePublic[];
  publicNumbers?: Record<string, number[]>; // mandateId -> listing numbers (cents)
  entries: SignedEntry[];
  manifest?: { body: Record<string, unknown>; sig: string; wardenKey: string };
}

export function buildRecord(room: string, mode: DealRecord["mode"], sessions: Session[], manifest?: DealRecord["manifest"]): DealRecord {
  const t = sessions[0]!.transcript;
  return {
    v: 1,
    room,
    mode,
    mandates: sessions.map((s) => s.pub),
    publicNumbers: Object.fromEntries(sessions.map((s) => [s.pub.mandateId, s.publicNumbers])),
    entries: structuredClone(t.entries),
    ...(manifest ? { manifest } : {}),
  };
}
