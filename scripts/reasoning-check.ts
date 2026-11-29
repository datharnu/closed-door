// Compare OpenRouter reasoning controls: latency, reasoning tokens, and whether content arrives.
import { readFileSync } from "node:fs";
const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
const url = `${cfg.gateway}/openrouter/${cfg.connections.openrouter}/v1/chat/completions`;
const variants: Record<string, unknown>[] = [{ enabled: false }, { effort: "low" }, { max_tokens: 256 }, { exclude: true, effort: "low" }];
for (const model of process.argv.slice(2)) for (const reasoning of variants) {
  const t = Date.now();
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, temperature: 0.7, max_tokens: 900, reasoning, messages: [{ role: "system", content: "You are a friendly seller. Reply in at most 2 sentences." }, { role: "user", content: "Would you take 300? (Counter at 510.)" }] }) });
  const d = await res.json();
  const c = d.choices?.[0];
  console.log(model.padEnd(28), JSON.stringify(reasoning).padEnd(34), `${Date.now() - t}ms`.padEnd(7), c?.finish_reason, "reasoning", d.usage?.completion_tokens_details?.reasoning_tokens, JSON.stringify(c?.message?.content ?? null).slice(0, 60), d.error?.message?.slice(0, 80) ?? "");
}
