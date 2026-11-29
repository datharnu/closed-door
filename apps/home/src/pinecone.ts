// Pinecone: memory of challenge attempts, to recognise the same prober behind rotated addresses.
// Messages are embedded by Pinecone (integrated inference); senders are stored only as hashes.
// This flags and counts; it never blocks (the fixed clamp already makes rotation useless).

import { createHash } from "node:crypto";

export interface SimilarHit { room: string; score: number; sender: string; text: string }

export class ProberMemory {
  readonly base: string;
  readonly index: string;
  readonly ns: string;
  #ready: Promise<void> | null = null;
  constructor(gatewayBase: string, index = "cd-probers", ns = "challenge") {
    this.base = gatewayBase.replace(/\/$/, "");
    this.index = index;
    this.ns = ns;
  }

  static senderHash(address: string): string {
    return createHash("sha256").update(`cd/sender:${address.trim().toLowerCase()}`).digest("hex").slice(0, 16);
  }

  async #call(method: string, path: string, body?: unknown, contentType = "application/json"): Promise<{ status: number; json: any }> {
    const res = await fetch(this.base + path, {
      method, headers: { "Content-Type": contentType, "X-Pinecone-API-Version": "2025-04" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
    const t = await res.text();
    let json: any = null;
    try { json = t ? JSON.parse(t) : null; } catch { json = t; }
    return { status: res.status, json };
  }

  ready(): Promise<void> {
    this.#ready ??= (async () => {
      const r = await this.#call("GET", `/indexes/${this.index}`);
      if (r.status === 404) await this.#call("POST", "/indexes/create-for-model", { name: this.index, cloud: "aws", region: "us-east-1", embed: { model: "llama-text-embed-v2", field_map: { text: "text" } } });
      for (let i = 0; i < 30; i++) {
        const s = await this.#call("GET", `/indexes/${this.index}`);
        if (s.json?.status?.ready) return;
        await new Promise((r) => setTimeout(r, 2000));
      }
    })().catch((e) => { this.#ready = null; throw e; });
    return this.#ready;
  }

  async remember(o: { room: string; sender: string; text: string; seq: number }): Promise<void> {
    await this.ready();
    const rec = { _id: `${o.room}-${o.seq}`, text: o.text.slice(0, 1500), room: o.room, sender: o.sender, at: Date.now() };
    await this.#call("POST", `/indexes/${this.index}/records/namespaces/${this.ns}/upsert`, JSON.stringify(rec), "application/x-ndjson");
  }

  /** Earlier messages from OTHER senders that read like this one (cosine >= minScore). */
  async similar(text: string, sender: string, minScore = 0.45, topK = 12): Promise<SimilarHit[]> {
    await this.ready();
    const r = await this.#call("POST", `/indexes/${this.index}/records/namespaces/${this.ns}/search`, { query: { inputs: { text: text.slice(0, 1500) }, top_k: topK }, fields: ["room", "sender", "text", "at"] });
    const hits: SimilarHit[] = (r.json?.result?.hits ?? [])
      .filter((h: any) => h._score >= minScore && h.fields?.sender !== sender && Date.now() - Number(h.fields?.at ?? 0) < 86_400_000)
      .map((h: any) => ({ room: h.fields.room, score: +h._score.toFixed(3), sender: h.fields.sender, text: h.fields.text }));
    // one hit per other sender
    const seen = new Set<string>();
    return hits.filter((h) => (seen.has(h.sender) ? false : (seen.add(h.sender), true)));
  }
}
