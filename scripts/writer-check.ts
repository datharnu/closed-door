// Check each model with the writer's exact settings (no JSON mode, temperature 0.7, 220 tokens).
import { readFileSync } from "node:fs";
import { openrouterModel } from "@closed-door/agent";
const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
for (const m of process.argv.slice(2)) {
  const t = Date.now();
  try {
    const out = await openrouterModel(cfg, m).complete({ temperature: 0.7, maxTokens: 220, messages: [
      { role: "system", content: "You are a friendly seller of a used camera. Reply in at most 2 sentences." },
      { role: "user", content: "Would you take $300?" },
      { role: "system", content: "KEEPER DECISION: Counter at $510. Write your next message now." }] });
    console.log(m.padEnd(30), `${Date.now() - t}ms`, JSON.stringify(out));
  } catch (e) { console.log(m.padEnd(30), `${Date.now() - t}ms`, "ERR", String(e).slice(0, 300)); }
}
