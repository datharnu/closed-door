// Sealed mandates, the floor-independent concession schedule, the sealed clamp
// and the commitments. All arithmetic is BigInt integer math so an independent
// implementation reproduces every price exactly (see docs/SPEC.md).

import { canonicalJson, fromHex, random32, sha256Hex, toHex, TWO_48, u48 } from "./bytes.ts";

export type Side = "seller" | "buyer";

/** Public part of a mandate: everything here is shown to the counterparty in the opening message. */
export interface MandatePublic {
  v: 1;
  mandateId: string;
  side: Side;
  item: string;
  currency: string; // ISO 4217, e.g. "USD"
  targetCents: number; // opening price
  rounds: number; // number of concessions after the opening counter
  maxConcessionBp: number; // max total movement of the public schedule, in basis points of target
  marginBp: number; // M: max hidden margin between the limit and the clamp, in basis points of the limit
  tickCents: number; // prices are multiples of this
  cSched: string; // commitment to scheduleSeed
  cLimit: string; // commitment to {limit, marginSeed, salt}
  keeperKey: string; // base64url raw Ed25519 public key of this side's Keeper
}

/** Secret part. scheduleSeed is revealed at close; limit, marginSeed and salt never are. */
export interface MandateSecret {
  limitCents: number; // seller: floor (min acceptable). buyer: ceiling (max acceptable).
  scheduleSeed: string; // hex, 32 bytes
  marginSeed: string; // hex, 32 bytes
  salt: string; // hex, 32 bytes
}

export interface MandateInput {
  mandateId: string;
  side: Side;
  item: string;
  currency: string;
  targetCents: number;
  limitCents: number;
  keeperKey: string;
  rounds?: number;
  maxConcessionBp?: number;
  marginBp?: number;
  tickCents?: number;
  // Optional fixed seeds (tests and bench replay). Production leaves these undefined.
  scheduleSeed?: string;
  marginSeed?: string;
  salt?: string;
}

const isPosInt = (n: number) => Number.isSafeInteger(n) && n > 0;

export function schedCommitment(scheduleSeedHex: string): string {
  return sha256Hex(`cd/v1/sched-commit:${scheduleSeedHex}`);
}

export function limitCommitment(mandateId: string, sec: Pick<MandateSecret, "limitCents" | "marginSeed" | "salt">): string {
  return sha256Hex(
    canonicalJson({ v: 1, kind: "cd/limit", mandateId, limitCents: sec.limitCents, marginSeed: sec.marginSeed, salt: sec.salt }),
  );
}

export function createMandate(input: MandateInput): { pub: MandatePublic; sec: MandateSecret } {
  const rounds = input.rounds ?? 8;
  const maxConcessionBp = input.maxConcessionBp ?? 3500;
  const marginBp = input.marginBp ?? 1500;
  const tickCents = input.tickCents ?? 500;
  const { targetCents, limitCents, side } = input;

  if (side !== "seller" && side !== "buyer") throw new Error("side must be seller or buyer");
  if (!isPosInt(targetCents) || !isPosInt(limitCents)) throw new Error("prices must be positive integer cents");
  if (!isPosInt(tickCents)) throw new Error("tickCents must be a positive integer");
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 30) throw new Error("rounds must be 1..30");
  if (!Number.isInteger(maxConcessionBp) || maxConcessionBp < 0 || maxConcessionBp > 9000) throw new Error("maxConcessionBp must be 0..9000");
  if (!Number.isInteger(marginBp) || marginBp < 0 || marginBp > 5000) throw new Error("marginBp must be 0..5000");
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new Error("currency must be ISO 4217");
  if (side === "seller" && limitCents > targetCents) throw new Error("seller floor must be <= target");
  if (side === "buyer" && limitCents < targetCents) throw new Error("buyer ceiling must be >= target");

  const sec: MandateSecret = {
    limitCents,
    scheduleSeed: input.scheduleSeed ?? toHex(random32()),
    marginSeed: input.marginSeed ?? toHex(random32()),
    salt: input.salt ?? toHex(random32()),
  };
  for (const k of ["scheduleSeed", "marginSeed", "salt"] as const) {
    if (!/^[0-9a-f]{64}$/.test(sec[k])) throw new Error(`${k} must be 32 bytes hex`);
  }

  const pub: MandatePublic = {
    v: 1,
    mandateId: input.mandateId,
    side,
    item: input.item,
    currency: input.currency,
    targetCents,
    rounds,
    maxConcessionBp,
    marginBp,
    tickCents,
    cSched: schedCommitment(sec.scheduleSeed),
    cLimit: limitCommitment(input.mandateId, sec),
    keeperKey: input.keeperKey,
  };
  return { pub, sec };
}

function floorTick(x: bigint, tick: bigint): bigint {
  return x - (((x % tick) + tick) % tick);
}
function ceilTick(x: bigint, tick: bigint): bigint {
  const r = ((x % tick) + tick) % tick;
  return r === 0n ? x : x + (tick - r);
}

/**
 * Public schedule s_0..s_R. Depends only on public params and scheduleSeed, never on the limit.
 *   D   = floor(maxConcessionBp * (8500 + floor(1500 * u48(seed,"cd/v1/sched/D") / 2^48)) / 10000)
 *   w_i = (2^47 + u48(seed,"cd/v1/sched/w/"+i)) * (R - i + 1)          for i = 1..R
 *   Δ_t = floor(T * D * (w_1+..+w_t) / (10000 * W))                      W = w_1+..+w_R
 *   seller: s_t = floorTick(T - Δ_t)      buyer: s_t = ceilTick(T + Δ_t)
 */
export function publicSchedule(pub: Pick<MandatePublic, "side" | "targetCents" | "rounds" | "maxConcessionBp" | "tickCents">, scheduleSeedHex: string): number[] {
  const seed = fromHex(scheduleSeedHex);
  const T = BigInt(pub.targetCents);
  const R = pub.rounds;
  const tick = BigInt(pub.tickCents);
  const uD = u48(seed, "cd/v1/sched/D");
  const D = (BigInt(pub.maxConcessionBp) * (8500n + (1500n * uD) / TWO_48)) / 10000n;
  const w: bigint[] = [];
  for (let i = 1; i <= R; i++) w.push(((1n << 47n) + u48(seed, `cd/v1/sched/w/${i}`)) * BigInt(R - i + 1));
  const W = w.reduce((a, b) => a + b, 0n);
  const out: number[] = [];
  let cum = 0n;
  for (let t = 0; t <= R; t++) {
    if (t > 0) cum += w[t - 1]!;
    const delta = (T * D * cum) / (10000n * W);
    const s = pub.side === "seller" ? floorTick(T - delta, tick) : ceilTick(T + delta, tick);
    out.push(Number(s));
  }
  return out;
}

/**
 * Sealed clamp K. Fixed per mandate (not per room), so opening more rooms reveals nothing beyond K.
 *   m = floor(L * u48(marginSeed,"cd/v1/margin") * marginBp / (2^48 * 10000))
 *   seller: K = ceilTick(L + m)  (K >= L)      buyer: K = floorTick(L - m)  (K <= L)
 */
export function clamp(pub: Pick<MandatePublic, "side" | "marginBp" | "tickCents">, sec: Pick<MandateSecret, "limitCents" | "marginSeed">): number {
  const L = BigInt(sec.limitCents);
  const u = u48(fromHex(sec.marginSeed), "cd/v1/margin");
  const m = (L * u * BigInt(pub.marginBp)) / (TWO_48 * 10000n);
  const tick = BigInt(pub.tickCents);
  return Number(pub.side === "seller" ? ceilTick(L + m, tick) : floorTick(L - m, tick));
}

/** The price this side's Keeper is willing to state at round t. */
export function counterAt(schedule: number[], K: number, side: Side, t: number): number {
  const s = schedule[Math.min(t, schedule.length - 1)]!;
  return side === "seller" ? Math.max(s, K) : Math.min(s, K);
}

/** True if an offer from the other side is at least as good as `price` for this side. */
export function acceptable(side: Side, offerCents: number, price: number): boolean {
  return side === "seller" ? offerCents >= price : offerCents <= price;
}

/** Owner/arbiter check: open the sealed limit commitment and confirm the clamp it implies. */
export function openLimit(pub: MandatePublic, sec: Pick<MandateSecret, "limitCents" | "marginSeed" | "salt">): { ok: boolean; K: number; reason?: string } {
  if (limitCommitment(pub.mandateId, sec) !== pub.cLimit) return { ok: false, K: NaN, reason: "limit commitment does not open" };
  const K = clamp(pub, sec);
  const safe = pub.side === "seller" ? K >= sec.limitCents : K <= sec.limitCents;
  return safe ? { ok: true, K } : { ok: false, K, reason: "clamp is on the wrong side of the limit" };
}
