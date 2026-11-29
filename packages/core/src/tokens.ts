// Signed price tokens. Only the Keeper can mint one; a message may state a price
// only if it carries a valid token for exactly that price.
//
// token = base64url(canonicalJson(payload)) + "." + base64url(Ed25519(payload bytes))

import { b64u, canonicalJson, fromB64u, utf8 } from "./bytes.ts";
import { signBytes, verifyBytes, type KeyPair } from "./keys.ts";
import type { Side } from "./mandate.ts";

export type TokenKind = "counter" | "final" | "accept" | "restate";

export interface PriceToken {
  v: 1;
  mandateId: string;
  room: string;
  side: Side;
  round: number;
  kind: TokenKind;
  priceCents: number;
  currency: string;
  /** Hash of the transcript head when the price was authorized ("" before the first entry). */
  prevHash: string;
  iat: number; // unix seconds
}

export function mintToken(kp: KeyPair, payload: PriceToken): string {
  const body = canonicalJson(payload);
  return `${b64u(utf8(body))}.${signBytes(kp, utf8(body))}`;
}

export function decodeToken(token: string): PriceToken | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(fromB64u(parts[0]!))) as PriceToken;
    return p && p.v === 1 ? p : null;
  } catch {
    return null;
  }
}

/** Verify signature and that the payload re-encodes canonically (no malleable encodings). */
export function verifyToken(token: string, keeperKey: string): PriceToken | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const p = decodeToken(token);
  if (!p) return null;
  let bodyBytes: Uint8Array;
  try {
    bodyBytes = fromB64u(parts[0]!);
  } catch {
    return null;
  }
  let canonical: string;
  try {
    canonical = canonicalJson(p);
  } catch {
    return null; // non-canonical types (floats, etc.) can never be a Keeper-minted payload
  }
  if (new TextDecoder().decode(bodyBytes) !== canonical) return null;
  return verifyBytes(keeperKey, bodyBytes, parts[1]!) ? p : null;
}
