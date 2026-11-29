// Ed25519 keys via node:crypto. Public keys travel as base64url raw 32 bytes,
// which WebCrypto can import directly (the independent verifier does exactly that).

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { b64u, fromB64u } from "./bytes.ts";

export interface KeyPair {
  publicKey: string; // base64url raw 32 bytes
  privateKey: KeyObject;
}

export function generateKeyPair(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { publicKey: publicKey.export({ format: "jwk" }).x as string, privateKey };
}

/** Persistable form: PKCS#8 PEM. */
export function exportPrivateKey(kp: KeyPair): string {
  return kp.privateKey.export({ format: "pem", type: "pkcs8" }) as string;
}

export function importPrivateKey(pem: string): KeyPair {
  const privateKey = createPrivateKey(pem);
  const publicKey = createPublicKey(privateKey).export({ format: "jwk" }).x as string;
  return { publicKey, privateKey };
}

export function signBytes(kp: KeyPair, data: Uint8Array): string {
  return b64u(new Uint8Array(sign(null, data, kp.privateKey)));
}

export function verifyBytes(publicKeyB64u: string, data: Uint8Array, sigB64u: string): boolean {
  try {
    const raw = fromB64u(publicKeyB64u);
    if (raw.length !== 32) return false;
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKeyB64u }, format: "jwk" });
    const sig = fromB64u(sigB64u);
    if (sig.length !== 64) return false;
    return verify(null, data, key, sig);
  } catch {
    return false;
  }
}
