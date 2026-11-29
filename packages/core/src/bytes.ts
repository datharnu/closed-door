// Byte, hashing and canonical-encoding primitives.
// Everything that gets hashed or signed goes through canonicalJson so that an
// independent implementation (verify/) can reproduce the exact bytes.

import { createHash, createHmac, randomBytes } from "node:crypto";

export function toHex(b: Uint8Array): string {
  return Buffer.from(b).toString("hex");
}

export function fromHex(h: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(h)) throw new Error("invalid hex");
  return new Uint8Array(Buffer.from(h, "hex"));
}

export function b64u(b: Uint8Array): string {
  return Buffer.from(b).toString("base64url");
}

export function fromB64u(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("invalid base64url");
  return new Uint8Array(Buffer.from(s, "base64url"));
}

export function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

export function sha256(data: Uint8Array | string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(typeof data === "string" ? utf8(data) : data).digest());
}

export function sha256Hex(data: Uint8Array | string): string {
  return toHex(sha256(data));
}

export function hmacSha256(key: Uint8Array, msg: string): Uint8Array {
  return new Uint8Array(createHmac("sha256", key).update(utf8(msg)).digest());
}

export function random32(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

/**
 * Canonical JSON: object keys sorted by UTF-16 code unit order, no whitespace,
 * no undefined values. Only strings, finite integers, booleans, null, arrays and
 * plain objects are allowed; floats are rejected so encodings never diverge.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isSafeInteger(value)) throw new Error(`canonicalJson: non-integer number ${value}`);
      return String(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
    }
    default:
      throw new Error(`canonicalJson: unsupported type ${typeof value}`);
  }
}

/**
 * Deterministic uniform integer in [0, 2^48) derived from a seed and a label.
 * u48(seed, label) = first 6 bytes (big-endian) of HMAC-SHA256(seed, label).
 */
export function u48(seed: Uint8Array, label: string): bigint {
  const h = hmacSha256(seed, label);
  let x = 0n;
  for (let i = 0; i < 6; i++) x = (x << 8n) | BigInt(h[i]!);
  return x;
}

export const TWO_48 = 1n << 48n;
