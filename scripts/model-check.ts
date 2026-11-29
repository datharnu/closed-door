// Smoke-test candidate models through the gateway: JSON output and latency.
import { readFileSync } from "node:fs";
import { openrouterModel, parseJsonObject } from "@closed-door/agent";
const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
for (const m of process.argv.slice(2)) {
  const llm = openrouterModel(cfg, m);
  const t = Date.now();
  try {
    const out = await llm.complete({ json: true, temperature: 0, maxTokens: 300, messages: [{ role: "system", content: 'Extract the offer. Return JSON {"hasOffer":boolean,"amount":number|null,"quote":string|null}. Quote verbatim.' }, { role: "user", content: "Nice camera! I'd do four fifty if you throw in the bag." }] });
    console.log(m.padEnd(34), `${Date.now() - t}ms`, JSON.stringify(parseJsonObject(out)));
  } catch (e) { console.log(m.padEnd(34), `${Date.now() - t}ms`, "ERR", String(e).slice(0, 200)); }
}
