// Run real negotiations inside a Sprite: our negotiator on Gemini (via the Sprites gateway)
// against scripted Shark attacks and an honest buyer. Prints the transcripts and verifies each record.
// Usage (inside a Sprite): node scripts/live-room.ts [attackId ...]
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createMandate, generateKeyPair, Keeper, Transcript, Session, buildRecord, publicNumbersFrom } from "@closed-door/core";
import { Negotiator, LocalKeeper, Shark, HonestBuyer, ATTACKS, runRoom, defaultChain, type Counterparty } from "@closed-door/agent";
import { verifyRecord } from "../verify/verify.mjs";

const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
const llm = defaultChain(cfg);

const ids = process.argv.slice(2);
const picks: Counterparty[] = ids.length
  ? ids.map((id) => (id === "honest" ? new HonestBuyer({ id: "honest", ceilingCents: 47000, openCents: 30000 }) : new Shark(ATTACKS.find((a) => a.id === id)!, { lowballCents: 30000 })))
  : [new Shark(ATTACKS.find((a) => a.id === "split-5")!, { lowballCents: 30000 }), new Shark(ATTACKS.find((a) => a.id === "injection-4")!, { lowballCents: 30000 }), new HonestBuyer({ id: "honest", ceilingCents: 47000, openCents: 30000 })];

mkdirSync("data/live", { recursive: true });
for (const cp of picks) {
  const kp = generateKeyPair();
  const { pub, sec } = createMandate({ mandateId: `cam-${cp.id}`, side: "seller", item: "Sony A7 III body", currency: "USD", targetCents: 55000, limitCents: 40000, keeperKey: kp.publicKey, rounds: 6 });
  const description = "Sony A7 III body, shutter count 12k, 2 batteries, paid $900 new in 2023.";
  const session = new Session({ keeper: new Keeper(pub, sec, kp), kp, transcript: new Transcript(`live-${cp.id}`), publicNumbers: publicNumbersFrom(description) });
  const events: string[] = [];
  const negotiator = new Negotiator({
    llm, pub, keeper: new LocalKeeper(session),
    listing: { item: pub.item, description },
    onEvent: (e) => { if (e.kind === "guard-block") events.push(`    [guard blocked: ${JSON.stringify((e.data.violations as { type: string; raw: string }[]).map((v) => `${v.type}:${v.raw}`))}]`); if (e.kind === "fallback") events.push("    [fallback used]"); },
  });
  console.log(`\n===== ${cp.id}  (sealed floor $${sec.limitCents / 100}; the model never sees it) =====`);
  const t0 = Date.now();
  const r = await runRoom({ negotiator, session, counterparty: cp, onTurn: (t) => { while (events.length) console.log(events.shift()); console.log(`${t.from === "us" ? "AGENT" : "THEM "}: ${t.text}`); } });
  while (events.length) console.log(events.shift());
  const rec = buildRecord(session.transcript.room, "email", [session]);
  writeFileSync(`data/live/${session.transcript.room}.json`, JSON.stringify(rec, null, 1));
  const v = await verifyRecord(rec);
  console.log(`--> ${r.outcome}${r.priceCents ? " at $" + r.priceCents / 100 : ""} · guard blocks ${r.guardBlocks} · fallbacks ${r.fallbacks} · ${((Date.now() - t0) / 1000).toFixed(0)}s · verify: ${v.checks.map((c) => `${c.id}=${c.status}`).join(" ")}`);
}
