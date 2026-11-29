import { readFileSync } from "node:fs";
import { PriceComps } from "../apps/home/src/apify.ts";
const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
const t = Date.now();
const c = await new PriceComps(`${cfg.gateway}/apify/${cfg.connections.apify}`).comps(process.argv[2] ?? "sony a7 iii body");
console.log(`${Date.now() - t}ms`, JSON.stringify({ ...c, samples: c.samples.slice(0, 3) }));
