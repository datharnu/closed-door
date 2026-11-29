// In-process KeeperClient over a core Session (tests, bench, local demo).
// In production the same interface is served by the home Sprite and reached from the
// room Sprite through the cd-mandate connector.

import type { Session } from "@closed-door/core";
import type { KeeperClient, KeeperDecision, KeeperSend } from "./negotiator.ts";

export class LocalKeeper implements KeeperClient {
  readonly session: Session;
  constructor(session: Session) {
    this.session = session;
  }
  async decide(claimed: { cents: number; quote: string } | null): Promise<KeeperDecision> {
    const r = this.session.decide(claimed);
    return { decision: r.decision, token: r.token, provenance: r.provenance };
  }
  async send(text: string, tokens: string[], meta?: Record<string, unknown>): Promise<KeeperSend> {
    const r = this.session.send(text, tokens, meta);
    return r.ok ? { ok: true } : { ok: false, violations: r.guard.violations, reason: r.reason };
  }
  async closeMeta() {
    return this.session.closeMeta();
  }
  async walkMeta() {
    return this.session.walkMeta();
  }
}
