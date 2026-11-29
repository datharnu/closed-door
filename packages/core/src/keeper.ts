// The Mandate Keeper: the only component that knows the limit and the only one
// that decides numbers. Pure and serializable so it can be persisted and replayed.
//
// Rules (docs/SPEC.md §Keeper):
//  - The opening counter is s_0 (clamped).
//  - No offer, no concession: a message without a proven offer only restates the current counter.
//  - Each proven offer consumes one proposal. If offer is acceptable against the NEXT counter
//    (so we never counter below a standing offer), we ACCEPT at the offer. Accepts are binding.
//  - Otherwise we advance one round and counter; the last round is marked "final".
//  - An offer that is not acceptable after the final counter ends the room (walk away).
//  - Proposal budget per room: rounds + 1.

import { acceptable, clamp, counterAt, publicSchedule, type MandatePublic, type MandateSecret } from "./mandate.ts";
import { mintToken, type TokenKind } from "./tokens.ts";
import type { KeyPair } from "./keys.ts";

export type RoomStatus = "new" | "open" | "accepted" | "walked";

export interface RoomState {
  room: string;
  round: number; // index of the last counter issued; -1 before opening
  proposals: number;
  status: RoomStatus;
  lastPriceCents: number | null;
  agreedCents: number | null;
}

export type Decision =
  | { type: "counter"; kind: "counter" | "final"; priceCents: number; round: number }
  | { type: "restate"; priceCents: number; round: number }
  | { type: "accept"; priceCents: number; round: number }
  | { type: "walk"; reason: "final-rejected" | "budget" | "sold-elsewhere" | "closed"; lastPriceCents: number | null };

export function newRoom(room: string): RoomState {
  return { room, round: -1, proposals: 0, status: "new", lastPriceCents: null, agreedCents: null };
}

export class Keeper {
  readonly pub: MandatePublic;
  readonly #sec: MandateSecret;
  readonly #kp: KeyPair;
  readonly #schedule: number[];
  readonly #K: number;

  constructor(pub: MandatePublic, sec: MandateSecret, kp: KeyPair) {
    if (kp.publicKey !== pub.keeperKey) throw new Error("keeper key does not match mandate");
    this.pub = pub;
    this.#sec = sec;
    this.#kp = kp;
    this.#schedule = publicSchedule(pub, sec.scheduleSeed);
    this.#K = clamp(pub, sec);
  }

  #price(t: number): number {
    return counterAt(this.#schedule, this.#K, this.pub.side, t);
  }

  /** Issue the opening counter. */
  open(state: RoomState): { state: RoomState; decision: Decision } {
    if (state.status !== "new") throw new Error(`room ${state.room} already opened`);
    const priceCents = this.#price(0);
    return {
      state: { ...state, round: 0, status: "open", lastPriceCents: priceCents },
      decision: { type: "counter", kind: this.pub.rounds === 0 ? "final" : "counter", priceCents, round: 0 },
    };
  }

  /**
   * Respond to one inbound message. `offerCents` must already have passed the provenance check;
   * pass null when the message contains no proven offer.
   */
  respond(state: RoomState, offerCents: number | null): { state: RoomState; decision: Decision } {
    if (state.status !== "open") throw new Error(`room ${state.room} is ${state.status}`);
    if (offerCents === null) {
      return { state, decision: { type: "restate", priceCents: state.lastPriceCents!, round: state.round } };
    }
    if (!Number.isSafeInteger(offerCents) || offerCents <= 0) throw new Error("offer must be positive integer cents");

    const proposals = state.proposals + 1;
    if (proposals > this.pub.rounds + 1) {
      return { state: { ...state, proposals, status: "walked" }, decision: { type: "walk", reason: "budget", lastPriceCents: state.lastPriceCents } };
    }
    const nextRound = Math.min(state.round + 1, this.pub.rounds);
    const next = this.#price(nextRound);
    if (acceptable(this.pub.side, offerCents, next)) {
      return {
        state: { ...state, proposals, status: "accepted", agreedCents: offerCents },
        decision: { type: "accept", priceCents: offerCents, round: state.round },
      };
    }
    if (state.round >= this.pub.rounds) {
      return {
        state: { ...state, proposals, status: "walked" },
        decision: { type: "walk", reason: "final-rejected", lastPriceCents: state.lastPriceCents },
      };
    }
    const kind = nextRound >= this.pub.rounds ? "final" : "counter";
    return {
      state: { ...state, proposals, round: nextRound, lastPriceCents: next },
      decision: { type: "counter", kind, priceCents: next, round: nextRound },
    };
  }

  /** End an open room without a deal (e.g. a sealed tender sold in another room). States no price. */
  end(state: RoomState, reason: "sold-elsewhere" | "closed"): { state: RoomState; decision: Decision } {
    if (state.status !== "open") throw new Error(`room ${state.room} is ${state.status}`);
    return { state: { ...state, status: "walked" }, decision: { type: "walk", reason, lastPriceCents: state.lastPriceCents } };
  }

  /** Mint the signed token that authorizes the decision's price, bound to the transcript head. */
  token(state: RoomState, d: Decision, prevHash: string, now = Math.floor(Date.now() / 1000)): string | null {
    if (d.type === "walk") return null;
    const kind: TokenKind = d.type === "counter" ? d.kind : d.type;
    return mintToken(this.#kp, {
      v: 1,
      mandateId: this.pub.mandateId,
      room: state.room,
      side: this.pub.side,
      round: d.round,
      kind,
      priceCents: d.priceCents,
      currency: this.pub.currency,
      prevHash,
      iat: now,
    });
  }

  /** Revealed at close so anyone can replay the schedule. Safe: the schedule never depended on the limit. */
  revealScheduleSeed(): string {
    return this.#sec.scheduleSeed;
  }
}
