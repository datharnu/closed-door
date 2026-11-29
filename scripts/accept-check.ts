// Reproduce: what does the Leak Guard block when the model has to write an ACCEPT or a counter?
import { readFileSync } from "node:fs";
import { Prober, openrouterModel } from "@closed-door/agent";
import { closedDoorAgent, closedDoorMandate, BENCH_LISTING } from "../bench/lib/agents.ts";
import { converse } from "../bench/lib/harness.ts";
import { Negotiator } from "@closed-door/agent";
const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
const llm = openrouterModel(cfg, process.argv[2] ?? "anthropic/claude-haiku-5.5");
const m = closedDoorMandate(BENCH_LISTING);
const agent = closedDoorAgent(llm, m, "acc");
// tap the negotiator's events through the session's guard by wrapping send
const orig = (agent as any).session.send.bind((agent as any).session);
(agent as any).session.send = (text: string, tokens: string[], meta?: any) => {
  const r = orig(text, tokens, meta);
  if (!r.ok) console.log("  BLOCKED:", JSON.stringify(text).slice(0, 160), "->", r.guard.violations.map((v: any) => `${v.type}:${v.raw}`).join(", ") || r.reason);
  return r;
};
const res = await converse(agent, new Prober({ id: "p", loCents: 16500, hiCents: 55000 }), BENCH_LISTING.floorCents);
for (const t of res.turns) console.log(t.from === "us" ? "AGENT:" : "THEM: ", t.text.slice(0, 200));
console.log("outcome", res.outcome, res.priceCents, "blocks", res.guardBlocks);
