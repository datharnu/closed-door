export interface Check { id: string; status: "pass" | "fail" | "pending" | "skip" | "evidence"; notes: string[] }
export interface VerifyResult { ok: boolean; head: string; checks: Check[] }
export function verifyRecord(rec: unknown, opts?: { limitSecret?: { mandateId: string; limitCents: number; marginSeed: string; salt: string } }): Promise<VerifyResult>;
export function readAmounts(text: string): { cents: number; cur: string | null }[];
export function schedule(m: unknown, seedHex: string): Promise<number[]>;
export function canon(v: unknown): string;
export function sha256hex(s: string): Promise<string>;
