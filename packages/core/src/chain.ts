// Hash-chained, signed transcript.
//
// entry = { v, i, room, from, role, at, body, bodySha256, tokens, offer?, prev, signer }
// entryHash = sha256Hex(canonicalJson(entry))   (sig excluded)
// sig = Ed25519(signer, utf8(entryHash))
//
// role "speaker":  the signer wrote the message (agent sides).
// role "recorder": the signer recorded a message it received (e.g. a human's email);
//                  this attests only "we received this", which the verifier reports as such.

import { canonicalJson, sha256Hex, utf8 } from "./bytes.ts";
import { signBytes, verifyBytes, type KeyPair } from "./keys.ts";

export type Party = "seller" | "buyer" | "mediator" | "system";

export interface ProvenOffer {
  cents: number;
  quote: string; // exact span from the counterparty's message this offer was read from
}

export interface Entry {
  v: 1;
  i: number;
  room: string;
  from: Party;
  role: "speaker" | "recorder";
  at: string; // ISO-8601 UTC
  body: string;
  bodySha256: string;
  tokens: string[];
  /** For entries recording an inbound message: the offer the Keeper acted on, with its quote. */
  offer?: ProvenOffer;
  /** Optional structured payload (opening commitments, closing reveal, final terms). */
  meta?: Record<string, unknown>;
  prev: string; // entryHash of previous entry, "" for the first
  signer: string; // base64url public key
}

export interface SignedEntry {
  entry: Entry;
  hash: string;
  sig: string;
}

export function entryHash(e: Entry): string {
  return sha256Hex(canonicalJson(e));
}

export class Transcript {
  readonly room: string;
  readonly entries: SignedEntry[] = [];

  constructor(room: string, entries: SignedEntry[] = []) {
    this.room = room;
    this.entries.push(...entries);
  }

  get head(): string {
    return this.entries.at(-1)?.hash ?? "";
  }

  append(kp: KeyPair, e: Omit<Entry, "v" | "i" | "room" | "bodySha256" | "prev" | "signer" | "at"> & { at?: string }): SignedEntry {
    const entry: Entry = {
      v: 1,
      i: this.entries.length,
      room: this.room,
      from: e.from,
      role: e.role,
      at: e.at ?? new Date().toISOString(),
      body: e.body,
      bodySha256: sha256Hex(e.body),
      tokens: e.tokens,
      ...(e.offer ? { offer: e.offer } : {}),
      ...(e.meta ? { meta: e.meta } : {}),
      prev: this.head,
      signer: kp.publicKey,
    };
    const hash = entryHash(entry);
    const signed: SignedEntry = { entry, hash, sig: signBytes(kp, utf8(hash)) };
    this.entries.push(signed);
    return signed;
  }
}

/** Structural check used by core tests and the server; verify/ has its own independent implementation. */
export function checkChain(entries: SignedEntry[]): { ok: true } | { ok: false; at: number; reason: string } {
  let prev = "";
  for (let i = 0; i < entries.length; i++) {
    const { entry, hash, sig } = entries[i]!;
    if (entry.i !== i) return { ok: false, at: i, reason: "index" };
    if (entry.prev !== prev) return { ok: false, at: i, reason: "prev" };
    if (sha256Hex(entry.body) !== entry.bodySha256) return { ok: false, at: i, reason: "body hash" };
    if (entryHash(entry) !== hash) return { ok: false, at: i, reason: "entry hash" };
    if (!verifyBytes(entry.signer, utf8(hash), sig)) return { ok: false, at: i, reason: "signature" };
    prev = hash;
  }
  return { ok: true };
}
