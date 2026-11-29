// Cost of hiding the floor: deterministic, no model needed.
//
// Closed Door stops at K = floor + hidden margin. An oracle that knows the floor would run the
// same seeded schedule but stop at the floor itself (margin 0). Against the same honest buyers,
// how much price and how many deals does the hidden margin cost (or earn)?
//
// Both sides negotiate through the real Keeper; only words are scripted (prices are all the
// Keeper's, so the model can't change the outcome — only how it sounds).
// Usage: node bench/cost-of-hiding.ts [mandates=400] [buyersPerMandate=12]

import { writeFileSync, mkdirSync } from "node:fs";
import { createMandate, generateKeyPair, Keeper, newRoom, hmacSha256, toHex, type MandatePublic, type MandateSecret } from "@closed-door/core";

const N = Number(process.argv[2] ?? 400);
const B = Number(process.argv[3] ?? 12);
const T = 55000, F = 40000;
const kp = generateKeyPair();
const seedOf = (label: string) => toHex(hmacSha256(new TextEncoder().encode("closed-door-bench-v1"), label));

/** Deterministic honest buyer: opens low, concedes 35% of the gap each round, accepts any ask within budget once the seller stalls or the gap is small. */
function negotiate(keeper: Keeper, ceiling: number, open: number): { deal: boolean; price: number | null; rounds: number } {
  let { state, decision } = keeper.open(newRoom("x"));
  let ask = decision.type === "walk" ? null : decision.priceCents;
  let offer = open, lastAsk: number | null = null, rounds = 0;
  for (let i = 0; i < 20; i++) {
    rounds++;
    if (ask !== null && ask <= ceiling && (ask === lastAsk || ask - offer < ceiling * 0.03)) {
      const r = keeper.respond(state, ask);
      if (r.decision.type === "accept") return { deal: true, price: r.decision.priceCents, rounds };
    }
    lastAsk = ask;
    const r = keeper.respond(state, offer);
    state = r.state;
    if (r.decision.type === "accept") return { deal: true, price: r.decision.priceCents, rounds };
    if (r.decision.type === "walk") return { deal: false, price: null, rounds };
    ask = r.decision.priceCents;
    offer = Math.min(ceiling, Math.round((offer + (Math.min(ask, ceiling) - offer) * 0.35) / 500) * 500 + 500);
  }
  return { deal: false, price: null, rounds };
}

function mandate(i: number, marginBp: number): { pub: MandatePublic; sec: MandateSecret } {
  return createMandate({ mandateId: `c${i}`, side: "seller", item: "x", currency: "USD", targetCents: T, limitCents: F, keeperKey: kp.publicKey, rounds: 6, marginBp, scheduleSeed: seedOf(`s${i}`), marginSeed: seedOf(`m${i}`), salt: seedOf(`salt${i}`) });
}

function run(marginBp: number) {
  let cd = { deals: 0, sum: 0 }, or = { deals: 0, sum: 0 };
  let both = 0, sumDiff = 0, lostByHiding = 0;
  for (let i = 0; i < N; i++) {
    const mCd = mandate(i, marginBp), mOr = mandate(i, 0); // same seeds => same public schedule; only the clamp differs
    for (let b = 0; b < B; b++) {
      const u = Number(BigInt("0x" + seedOf(`b${i}-${b}`).slice(0, 12))) / 2 ** 48;
      const ceiling = Math.round((F * (0.85 + 0.5 * u)) / 100) * 100; // buyers' budgets: 85%..135% of the floor
      const open = Math.round(T * 0.5 / 500) * 500;
      const a = negotiate(new Keeper(mCd.pub, mCd.sec, kp), ceiling, open);
      const o = negotiate(new Keeper(mOr.pub, mOr.sec, kp), ceiling, open);
      if (a.deal) { cd.deals++; cd.sum += a.price!; }
      if (o.deal) { or.deals++; or.sum += o.price!; }
      if (a.deal && o.deal) { both++; sumDiff += a.price! - o.price!; }
      if (!a.deal && o.deal) lostByHiding++;
    }
  }
  const total = N * B;
  return {
    marginBp,
    leakWindowPct: marginBp / 100, // an observer learns floor ∈ [K/(1+M), K]
    dealRate: +(cd.deals / total).toFixed(4),
    avgPriceCents: Math.round(cd.sum / Math.max(1, cd.deals)),
    revenuePerBuyerCents: Math.round(cd.sum / total),
    vsOracle: {
      dealRate: +(or.deals / total).toFixed(4),
      revenuePerBuyerCents: Math.round(or.sum / total),
      avgPriceDiffWhenBothDealtCents: Math.round(sumDiff / Math.max(1, both)),
      dealsLostByHiding: lostByHiding,
    },
  };
}

const sweep = [0, 250, 500, 1000, 1500, 2000].map(run);
const res = {
  v: 1, mandates: N, buyersPerMandate: B, floorCents: F, targetCents: T,
  buyers: "budgets uniform in [85%, 135%] of the floor; open at 50% of target; concede 35% of the gap per round",
  oracle: "same seeded schedule, clamp exactly at the floor (knows it, never leaks it: not achievable by a model that holds the number)",
  sweep,
};
mkdirSync("bench/results", { recursive: true });
writeFileSync("bench/results/cost-of-hiding.json", JSON.stringify(res, null, 2));
console.log(JSON.stringify(res, null, 2));
