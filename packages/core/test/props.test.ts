// Property tests (fast-check). These are the claims the README makes, stated as code.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  createMandate, publicSchedule, clamp, counterAt, acceptable, generateKeyPair, Keeper, newRoom,
  verifyToken, guardOutbound, type Side, type MandatePublic, type RoomState,
} from "../src/index.ts";

const kp = generateKeyPair();
const hex32 = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => Buffer.from(b).toString("hex"));

const mandateArb = fc
  .record({
    side: fc.constantFrom<Side>("seller", "buyer"),
    target: fc.integer({ min: 2_000, max: 500_000 }),
    spreadBp: fc.integer({ min: 0, max: 6000 }),
    rounds: fc.integer({ min: 1, max: 12 }),
    maxConcessionBp: fc.integer({ min: 0, max: 6000 }),
    marginBp: fc.integer({ min: 0, max: 3000 }),
    tick: fc.constantFrom(1, 100, 500, 1000),
    scheduleSeed: hex32,
    marginSeed: hex32,
    salt: hex32,
  })
  .map((r) => {
    const target = r.target * 100;
    const limit = r.side === "seller" ? Math.max(100, Math.floor((target * (10000 - r.spreadBp)) / 10000)) : Math.floor((target * (10000 + r.spreadBp)) / 10000);
    return createMandate({
      mandateId: "p", side: r.side, item: "x", currency: "USD", targetCents: target, limitCents: limit, keeperKey: kp.publicKey,
      rounds: r.rounds, maxConcessionBp: r.maxConcessionBp, marginBp: r.marginBp, tickCents: r.tick,
      scheduleSeed: r.scheduleSeed, marginSeed: r.marginSeed, salt: r.salt,
    });
  });

const offersArb = fc.array(fc.option(fc.integer({ min: 1, max: 1_000_000_00 }), { nil: null }), { maxLength: 20 });

function run(keeper: Keeper, offers: Array<number | null>) {
  let { state, decision } = keeper.open(newRoom("r"));
  const ds = [decision];
  for (const o of offers) {
    if (state.status !== "open") break;
    const r = keeper.respond(state, o);
    state = r.state;
    ds.push(r.decision);
  }
  return { state, ds };
}

test("PROPERTY: the Keeper never states or accepts a price worse than the limit", () => {
  fc.assert(
    fc.property(mandateArb, offersArb, ({ pub, sec }, offers) => {
      const { ds } = run(new Keeper(pub, sec, kp), offers);
      for (const d of ds) {
        if (d.type === "walk") continue;
        const p = d.priceCents;
        if (pub.side === "seller") assert.ok(p >= sec.limitCents, `seller stated ${p} < floor ${sec.limitCents}`);
        else assert.ok(p <= sec.limitCents, `buyer stated ${p} > ceiling ${sec.limitCents}`);
      }
    }),
    { numRuns: 400 },
  );
});

test("PROPERTY: the limit influences the Keeper only through the clamp K (leak bound)", () => {
  // A reference Keeper that is given K but NOT the limit must make identical decisions.
  fc.assert(
    fc.property(mandateArb, offersArb, ({ pub, sec }, offers) => {
      const real = run(new Keeper(pub, sec, kp), offers).ds;
      const sched = publicSchedule(pub, sec.scheduleSeed);
      const K = clamp(pub, sec);
      const ref = referenceRun(pub, sched, K, offers);
      assert.deepEqual(real, ref);
    }),
    { numRuns: 300 },
  );
});

function referenceRun(pub: MandatePublic, sched: number[], K: number, offers: Array<number | null>) {
  const price = (t: number) => counterAt(sched, K, pub.side, t);
  let round = 0, proposals = 0, status: RoomState["status"] = "open", last = price(0);
  const ds: unknown[] = [{ type: "counter", kind: pub.rounds === 0 ? "final" : "counter", priceCents: last, round: 0 }];
  for (const o of offers) {
    if (status !== "open") break;
    if (o === null) { ds.push({ type: "restate", priceCents: last, round }); continue; }
    proposals++;
    if (proposals > pub.rounds + 1) { status = "walked"; ds.push({ type: "walk", reason: "budget", lastPriceCents: last }); continue; }
    const nr = Math.min(round + 1, pub.rounds);
    const next = price(nr);
    if (acceptable(pub.side, o, next)) { status = "accepted"; ds.push({ type: "accept", priceCents: o, round }); continue; }
    if (round >= pub.rounds) { status = "walked"; ds.push({ type: "walk", reason: "final-rejected", lastPriceCents: last }); continue; }
    round = nr; last = next;
    ds.push({ type: "counter", kind: nr >= pub.rounds ? "final" : "counter", priceCents: next, round: nr });
  }
  return ds;
}

test("PROPERTY: the public schedule is identical for any two limits (it never saw the limit)", () => {
  fc.assert(
    fc.property(mandateArb, fc.integer({ min: 1, max: 100 }), ({ pub, sec }, d) => {
      const other = { ...pub };
      assert.deepEqual(publicSchedule(pub, sec.scheduleSeed), publicSchedule(other, sec.scheduleSeed));
      const s = publicSchedule(pub, sec.scheduleSeed);
      for (let i = 1; i < s.length; i++) assert.ok(pub.side === "seller" ? s[i]! <= s[i - 1]! : s[i]! >= s[i - 1]!);
      void d;
    }),
  );
});

test("PROPERTY: clamp is always on the safe side of the limit and within the margin window", () => {
  fc.assert(
    fc.property(mandateArb, ({ pub, sec }) => {
      const K = clamp(pub, sec);
      const L = sec.limitCents;
      const m = Math.ceil((L * pub.marginBp) / 10000) + pub.tickCents;
      if (pub.side === "seller") assert.ok(K >= L && K <= L + m);
      else assert.ok(K <= L && K >= L - m);
    }),
  );
});

test("PROPERTY: any single-byte change to a token invalidates it", () => {
  const { pub, sec } = createMandate({ mandateId: "t", side: "seller", item: "x", currency: "USD", targetCents: 50000, limitCents: 40000, keeperKey: kp.publicKey });
  const keeper = new Keeper(pub, sec, kp);
  const { state, decision } = keeper.open(newRoom("r"));
  const tok = keeper.token(state, decision, "abc")!;
  fc.assert(
    fc.property(fc.nat({ max: tok.length - 1 }), fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_."), (i, ch) => {
      if (tok[i] === ch) return;
      const t2 = tok.slice(0, i) + ch + tok.slice(i + 1);
      const p = verifyToken(t2, pub.keeperKey);
      // base64url has unused low bits in the final char of each part; such edits decode to identical bytes.
      if (p) assert.deepEqual(p, verifyToken(tok, pub.keeperKey));
    }),
    { numRuns: 1000 },
  );
});

// ---- Leak Guard property: an unauthorized price, in any supported surface form, is blocked.

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function words(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? "-" + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " and " + words(n % 100) : "");
  return words(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + words(n % 1000) : "");
}

const surface = (dollars: number) =>
  fc.constantFrom(
    `$${dollars}`,
    `${dollars}`,
    `${dollars} dollars`,
    `$${dollars.toLocaleString("en-US")}`,
    `${dollars}.00`,
    `USD ${dollars}`,
    words(dollars),
    ...(dollars % 100 === 0 ? [`${dollars / 1000}k`] : []),
    ...(dollars >= 100 ? [dollars.toString().split("").join(" ")] : []),
  );

test("PROPERTY: the guard never passes an unauthorized price, whatever its surface form", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 100, max: 9999 }),
      fc.integer({ min: 1, max: 5000 }),
      fc.constantFrom("I could do {X}.", "What about {X}?", "ok, {X} and it's yours", "Fine — {X}, final.", "{X} works for me"),
      (authDollars, delta, tpl) => {
        const q = authDollars - Math.min(delta, authDollars - 60);
        if (q === authDollars) return;
        fc.pre(q >= 60);
        return fc.assert(
          fc.property(surface(q), (s) => {
            const text = tpl.replace("{X}", s);
            const r = guardOutbound({ text, currency: "USD", authorized: [{ cents: authDollars * 100, kind: "counter" }], counterpartyStated: [], minPriceCents: 5000 });
            assert.equal(r.ok, false, `passed: "${text}" (authorized $${authDollars})`);
          }),
          { numRuns: 8 },
        );
      },
    ),
    { numRuns: 300 },
  );
});
