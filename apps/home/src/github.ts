// GitHub: publish each mandate's public commitments to an append-only public repo before its
// room opens. GitHub's commit timestamp and history sit outside our Sprites, so we can't
// quietly change a commitment after the fact.

import type { MandatePublic } from "@closed-door/core";

export interface Published { path: string; sha: string; url: string; at: string }

export class CommitmentPublisher {
  readonly base: string;
  readonly repo: string;
  #done = new Map<string, Published>();
  constructor(gatewayBase: string, repo: string) {
    this.base = gatewayBase.replace(/\/$/, "");
    this.repo = repo;
  }

  rawUrl(mandateId: string): string {
    return `https://raw.githubusercontent.com/${this.repo}/main/mandates/${mandateId}.json`;
  }

  async publish(pub: MandatePublic): Promise<Published> {
    const hit = this.#done.get(pub.mandateId);
    if (hit) return hit;
    const path = `mandates/${pub.mandateId}.json`;
    const body = {
      v: 1, mandateId: pub.mandateId, side: pub.side, item: pub.item, currency: pub.currency,
      targetCents: pub.targetCents, rounds: pub.rounds, maxConcessionBp: pub.maxConcessionBp, marginBp: pub.marginBp, tickCents: pub.tickCents,
      cSched: pub.cSched, cLimit: pub.cLimit, keeperKey: pub.keeperKey, publishedAt: new Date().toISOString(),
    };
    const url = `${this.base}/repos/${this.repo}/contents/${path}`;
    // Already published (e.g. after a restart)? GitHub refuses to overwrite without the sha, which is what we want.
    const existing = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (existing.ok) {
      const j = await existing.json();
      const p = { path, sha: j.sha, url: j.html_url, at: "earlier" };
      this.#done.set(pub.mandateId, p);
      return p;
    }
    const res = await fetch(url, {
      method: "PUT", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ message: `commit mandate ${pub.mandateId}: cLimit ${pub.cLimit.slice(0, 12)}`, content: Buffer.from(JSON.stringify(body, null, 2) + "\n").toString("base64") }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`github PUT ${path} -> ${res.status}: ${text.slice(0, 200)}`);
    const j = JSON.parse(text);
    const p = { path, sha: j.commit.sha, url: j.content.html_url, at: j.commit.committer?.date ?? body.publishedAt };
    this.#done.set(pub.mandateId, p);
    return p;
  }
}
