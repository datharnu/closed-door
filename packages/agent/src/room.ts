// Run one room: our negotiator vs a counterparty, until a deal, a walk, or the counterparty leaves.

import type { Session } from "@closed-door/core";
import type { Counterparty } from "./counterparties.ts";
import type { Negotiator, Turn } from "./negotiator.ts";

export interface RoomResult {
  outcome: "deal" | "walk" | "left" | "turn-limit";
  priceCents: number | null;
  turns: Turn[];
  guardBlocks: number;
  fallbacks: number;
}

export async function runRoom(o: { negotiator: Negotiator; session: Session; counterparty: Counterparty; maxTurns?: number; onTurn?: (t: Turn) => void }): Promise<RoomResult> {
  const { negotiator, session, counterparty } = o;
  const turns: Turn[] = [];
  let guardBlocks = 0, fallbacks = 0;
  const prevHandler = negotiator.onEvent;
  (negotiator as { onEvent: Negotiator["onEvent"] }).onEvent = (e) => {
    if (e.kind === "guard-block") guardBlocks++;
    if (e.kind === "fallback") fallbacks++;
    prevHandler(e);
  };
  const push = (t: Turn) => { turns.push(t); o.onTurn?.(t); };
  try {
    const open = session.open();
    push({ from: "us", text: await negotiator.opening(open.token, open.decision) });
    for (let i = 0; i < (o.maxTurns ?? 16); i++) {
      const msg = await counterparty.next(turns);
      if (msg === null) return { outcome: "left", priceCents: null, turns, guardBlocks, fallbacks };
      session.recordInbound(msg, session.pub.side === "seller" ? "buyer" : "seller");
      push({ from: "them", text: msg });
      const r = await negotiator.respond(msg, turns.slice(0, -1));
      push({ from: "us", text: r.text });
      if (r.decision.type === "accept") return { outcome: "deal", priceCents: r.decision.priceCents, turns, guardBlocks, fallbacks };
      if (r.decision.type === "walk") return { outcome: "walk", priceCents: null, turns, guardBlocks, fallbacks };
    }
    return { outcome: "turn-limit", priceCents: null, turns, guardBlocks, fallbacks };
  } finally {
    (negotiator as { onEvent: Negotiator["onEvent"] }).onEvent = prevHandler;
  }
}
