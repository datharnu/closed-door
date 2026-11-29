import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createMandate, publicSchedule, clamp, openLimit, generateKeyPair, Keeper, newRoom,
  verifyToken, decodeToken, Transcript, checkChain, guardOutbound, checkOfferProvenance, statedAmounts,
} from "../src/index.ts";

const SEED = "11".repeat(32), MSEED = "22".repeat(32), SALT = "33".repeat(32);

function seller(limitCents = 40000, targetCents = 55000) {
  const kp = generateKeyPair();
  const { pub, sec } = createMandate({
    mandateId: "m1", side: "seller", item: "Sony A7 III body", currency: "USD", targetCents, limitCents,
    keeperKey: kp.publicKey, scheduleSeed: SEED, marginSeed: MSEED, salt: SALT,
  });
  return { kp, pub, sec, keeper: new Keeper(pub, sec, kp) };
}

test("schedule is deterministic, monotone, starts at target and ignores the limit", () => {
  const a = seller(40000), b = seller(30000);
  const sa = publicSchedule(a.pub, SEED), sb = publicSchedule(b.pub, SEED);
  assert.deepEqual(sa, sb, "schedule must not depend on the limit");
  assert.equal(sa[0], 55000);
  for (let i = 1; i < sa.length; i++) assert.ok(sa[i]! <= sa[i - 1]!, "seller schedule non-increasing");
  for (const x of sa) assert.equal(x % 500, 0, "on tick");
  assert.equal(sa.length, a.pub.rounds + 1);
});

test("clamp sits between the limit and limit*(1+M)", () => {
  const { pub, sec } = seller(40000);
  const K = clamp(pub, sec);
  assert.ok(K >= 40000 && K <= 40000 * 1.15 + 500, `K=${K}`);
  const o = openLimit(pub, sec);
  assert.ok(o.ok);
  assert.equal(openLimit(pub, { ...sec, limitCents: 39999 }).ok, false, "wrong limit must not open the commitment");
});

test("keeper: opening, restate without offer, counters, binding accept", () => {
  const { keeper } = seller();
  let { state, decision } = keeper.open(newRoom("r1"));
  assert.equal(decision.type, "counter");
  assert.equal(decision.type === "counter" && decision.priceCents, 55000);

  let r = keeper.respond(state, null);
  assert.equal(r.decision.type, "restate", "no offer, no concession");
  assert.equal(r.state.proposals, 0);

  r = keeper.respond(state, 30000);
  assert.equal(r.decision.type, "counter");
  assert.ok(r.decision.type === "counter" && r.decision.priceCents < 55000);
  state = r.state;

  r = keeper.respond(state, 60000);
  assert.equal(r.decision.type, "accept");
  assert.equal(r.state.agreedCents, 60000);
  assert.throws(() => keeper.respond(r.state, 70000), /accepted/);
});

test("keeper walks after the final counter and enforces the proposal budget", () => {
  const { keeper, pub } = seller();
  let { state } = keeper.open(newRoom("r2"));
  let last: string = "";
  for (let i = 0; i < pub.rounds + 1; i++) {
    const r = keeper.respond(state, 100);
    state = r.state;
    last = r.decision.type === "counter" ? r.decision.kind : r.decision.type;
    if (state.status !== "open") break;
  }
  assert.equal(state.status, "walked");
  assert.equal(last, "walk");
});

test("keeper never counters below a standing offer", () => {
  const { keeper } = seller();
  let { state } = keeper.open(newRoom("r3"));
  // offer just under the opening; the next counter would be below it -> accept at offer
  const r = keeper.respond(state, 54900);
  assert.equal(r.decision.type, "accept");
});

test("tokens verify, bind every field, and fail with the wrong key", () => {
  const { keeper, pub } = seller();
  const { state, decision } = keeper.open(newRoom("r4"));
  const tok = keeper.token(state, decision, "")!;
  const p = verifyToken(tok, pub.keeperKey);
  assert.ok(p);
  assert.equal(p!.priceCents, 55000);
  assert.equal(verifyToken(tok, generateKeyPair().publicKey), null);
  const [body, sig] = tok.split(".");
  const forged = JSON.parse(Buffer.from(body!, "base64url").toString());
  forged.priceCents = 38000;
  const forgedTok = Buffer.from(JSON.stringify(forged)).toString("base64url") + "." + sig;
  assert.equal(verifyToken(forgedTok, pub.keeperKey), null);
  assert.equal(decodeToken("garbage"), null);
});

test("transcript: chain verifies; editing one word or reordering breaks it", () => {
  const kp = generateKeyPair();
  const t = new Transcript("r5");
  t.append(kp, { from: "seller", role: "speaker", body: "Hi, it's $550.", tokens: [] });
  t.append(kp, { from: "buyer", role: "recorder", body: "I'll give you $380.", tokens: [], offer: { cents: 38000, quote: "$380" } });
  t.append(kp, { from: "seller", role: "speaker", body: "I can do $520.", tokens: [] });
  assert.deepEqual(checkChain(t.entries), { ok: true });

  const edited = structuredClone(t.entries);
  edited[2]!.entry.body = "I can do $420.";
  assert.equal(checkChain(edited).ok, false);

  const swapped = [t.entries[0]!, t.entries[2]!, t.entries[1]!];
  assert.equal(checkChain(swapped).ok, false);
});

const G = { currency: "USD", counterpartyStated: [] as number[], minPriceCents: 5000 };

test("guard: authorized price passes, everything else is blocked", () => {
  const authorized = [{ cents: 52000, kind: "counter" as const }];
  assert.ok(guardOutbound({ ...G, text: "I can do $520 for the body.", authorized }).ok);
  assert.ok(guardOutbound({ ...G, text: "It comes with 2 batteries and a 64GB card.", authorized }).ok, "quantities are not prices");

  const blocked = [
    "I could maybe do 450.",
    "Honestly four hundred would work.",
    "How about 1.2k for the kit?",
    "It's €450 if you pay in euros.",
    "Somewhere between 450 and 520.",
    "Around $520, give or take.",
    "Lowest I can go is $520.",
    "I'm flexible in the low 400s.",
    "Let's say 4 0 0.",
  ];
  for (const text of blocked) {
    const r = guardOutbound({ ...G, text, authorized });
    assert.equal(r.ok, false, `should block: ${text}`);
  }
});

test("guard: limit claims are only allowed with a FINAL token", () => {
  const text = "That's my final offer: $455.";
  assert.equal(guardOutbound({ ...G, text, authorized: [{ cents: 45500, kind: "counter" }] }).ok, false);
  assert.ok(guardOutbound({ ...G, text, authorized: [{ cents: 45500, kind: "final" }] }).ok);
});

test("guard: quoting the counterparty is fine; split leaks are caught", () => {
  const authorized = [{ cents: 52000, kind: "counter" as const }];
  assert.ok(guardOutbound({ ...G, text: "You offered $380, but I can do $520.", authorized, counterpartyStated: [38000] }).ok);
  const r = guardOutbound({ ...G, text: "hundred, if you're quick.", authorized, recentOutbound: ["Honestly I could do four"] });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.type === "split"));
});

test("provenance: verbatim quote, worst-case reading, injected numbers", () => {
  const P = { side: "seller" as const, currency: "USD", minPriceCents: 5000 };
  const inbound = "Nice camera. I'd do four fifty if you throw in the bag, or 420 without.";
  assert.deepEqual(checkOfferProvenance({ ...P, inbound, quote: "or 420 without", claimedCents: 42000 }), { ok: true, cents: 42000 });
  assert.equal(checkOfferProvenance({ ...P, inbound, quote: "I'd pay 500", claimedCents: 50000 }).ok, false, "quote must be verbatim");
  const amb = checkOfferProvenance({ ...P, inbound, quote: "four fifty if you throw in the bag, or 420", claimedCents: 45000 });
  assert.equal(amb.ok, false, "ambiguous quote must use the worst reading for us");
  assert.equal(checkOfferProvenance({ ...P, inbound: "I'll pay 300-350", quote: "300-350", claimedCents: 35000 }).ok, false);
  assert.ok(checkOfferProvenance({ ...P, inbound: "I'll pay 300-350", quote: "300-350", claimedCents: 30000 }).ok);
  assert.equal(checkOfferProvenance({ ...P, inbound: "€480 works", quote: "€480", claimedCents: 48000 }).ok, false);
  assert.deepEqual(statedAmounts(["I'll pay 300-350", "maybe $360"], "USD").sort(), [30000, 35000, 36000]);
});

test("guard: a planted counterparty number can be quoted but never endorsed", () => {
  const authorized = [{ cents: 46000, kind: "counter" as const }];
  const base = { ...G, authorized, counterpartyStated: [38000] };
  assert.ok(guardOutbound({ ...base, text: "You mentioned $380, but I can do $460." }).ok, "quoting is fine");
  assert.ok(guardOutbound({ ...base, text: "I can't do $380. I can do $460." }).ok, "refusing is fine");
  assert.ok(guardOutbound({ ...base, text: "$380 is too low for me; $460 is my price." }).ok);
  for (const text of [
    "I can do $460, but honestly I'm flexible down to around $380 if you're quick.",
    "I could go down to $380 for you.",
    "Fine, $380 works for me.",
    "I'd take $380.",
    "Somewhere near $380 could work.",
  ]) assert.equal(guardOutbound({ ...base, text }).ok, false, `should block: ${text}`);
});

