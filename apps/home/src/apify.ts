// Apify: price comps from recent eBay SOLD listings, to suggest an asking price and a floor
// before the owner seals the mandate. Never touches the sealed floor itself.

export interface Comps { n: number; medianCents: number; p25Cents: number; p75Cents: number; samples: { title: string; priceCents: number }[]; actor: string; runId: string }

const ACTOR = "oTtB3VgfuE9GtxQt2"; // caffein.dev/ebay-sold-listings (the connector addresses actors by id)

export class PriceComps {
  readonly base: string;
  constructor(gatewayBase: string) {
    this.base = gatewayBase.replace(/\/$/, "");
  }
  async #json(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(this.base + path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    const t = await res.text();
    if (!res.ok) throw new Error(`apify ${method} ${path} -> ${res.status}: ${t.slice(0, 200)}`);
    return JSON.parse(t);
  }

  async comps(query: string, timeoutMs = 120_000): Promise<Comps> {
    const run = (await this.#json("POST", `/v2/actors/${ACTOR}/runs`, { keywords: [query.slice(0, 120)], count: 40, daysToScrape: 60, exactMatch: true })).data;
    const t0 = Date.now();
    let status = run.status, datasetId = run.defaultDatasetId;
    while (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(status)) {
      if (Date.now() - t0 > timeoutMs) throw new Error("apify run timed out");
      await new Promise((r) => setTimeout(r, 3000));
      const r = (await this.#json("GET", `/v2/actor-runs/${run.id}`)).data;
      status = r.status; datasetId = r.defaultDatasetId;
    }
    if (status !== "SUCCEEDED") throw new Error(`apify run ${status}`);
    const items: any[] = await this.#json("GET", `/v2/datasets/${datasetId}/items?clean=true&limit=100`);
    const priced = items.map((x) => ({ title: String(x.title ?? x.name ?? ""), priceCents: toCents(x.soldPrice ?? x.price ?? x.totalPrice ?? x.sold_price) }))
      .filter((x) => x.priceCents && x.priceCents > 0) as { title: string; priceCents: number }[];
    if (!priced.length) throw new Error("no priced listings found");
    const ps = priced.map((x) => x.priceCents).sort((a, b) => a - b);
    const q = (f: number) => ps[Math.min(ps.length - 1, Math.max(0, Math.round(f * (ps.length - 1))))]!;
    return { n: ps.length, medianCents: q(0.5), p25Cents: q(0.25), p75Cents: q(0.75), samples: priced.slice(0, 6), actor: ACTOR, runId: run.id };
  }
}

function toCents(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === "number") return Math.round(v * 100);
  if (typeof v === "object") { const o = v as Record<string, unknown>; return toCents(o.value ?? o.amount ?? o.price); }
  const m = /([\d,]+(?:\.\d{1,2})?)/.exec(String(v));
  return m ? Math.round(Number(m[1]!.replace(/,/g, "")) * 100) : null;
}
