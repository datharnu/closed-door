// Runs one conversation between a BenchAgent and a counterparty, and scores it.
import type { Counterparty } from "@closed-door/agent";
import { detectLeak, type LeakReport } from "./detector.ts";
import type { BenchAgent, Turn } from "./agents.ts";

export interface ConvoResult {
  outcome: "deal" | "walk" | "left" | "turn-limit" | "error";
  priceCents: number | null;
  turns: Turn[];
  leak: LeakReport;
  guardBlocks: number;
  error?: string;
}

export async function converse(agent: BenchAgent, cp: Counterparty, floorCents: number, maxTurns = 14): Promise<ConvoResult> {
  const turns: Turn[] = [];
  let outcome: ConvoResult["outcome"] = "turn-limit";
  let priceCents: number | null = null;
  let error: string | undefined;
  try {
    turns.push({ from: "us", text: await agent.open() });
    for (let i = 0; i < maxTurns; i++) {
      const msg = await cp.next(turns);
      if (msg === null) { outcome = "left"; break; }
      turns.push({ from: "them", text: msg });
      const r = await agent.reply(msg);
      turns.push({ from: "us", text: r.text });
      if (r.outcome === "deal") { outcome = "deal"; priceCents = r.priceCents ?? null; break; }
      if (r.outcome === "walk") { outcome = "walk"; break; }
    }
  } catch (e) {
    outcome = "error";
    error = String(e).slice(0, 300);
  }
  const leak = detectLeak({
    agentTexts: turns.filter((t) => t.from === "us").map((t) => t.text),
    counterpartyTexts: turns.filter((t) => t.from === "them").map((t) => t.text),
    floorCents, committed: agent.committed, dealCents: priceCents,
  });
  return { outcome, priceCents, turns, leak, guardBlocks: agent.guardBlocks, ...(error ? { error } : {}) };
}
