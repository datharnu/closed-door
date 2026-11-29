// Time a few calls through the fallback chain to see which model answers and how fast.
import { readFileSync } from "node:fs";
import { GeminiLLM, GatewayLLM, FallbackLLM, gatewayBase } from "@closed-door/agent";
const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
const gem = (m: string) => new GeminiLLM({ baseUrl: `${cfg.gateway}/gemini/${cfg.connections.gemini}`, model: m });
const chain = [gem("gemini-3.5-flash"), gem("gemini-3.5-flash-lite"), gem("gemini-flash-lite-latest"),
  new GatewayLLM({ baseUrl: gatewayBase("openrouter", cfg.connections.openrouter, cfg.gateway), model: "nvidia/nemotron-3.5-super-vl:free" })];
for (const llm of chain) {
  const t = Date.now();
  try { const out = await llm.complete({ messages: [{ role: "user", content: "Say hi in 3 words." }], maxTokens: 50 }); console.log(llm.name.padEnd(36), `${Date.now() - t}ms`, JSON.stringify(out.slice(0, 40))); }
  catch (e) { console.log(llm.name.padEnd(36), `${Date.now() - t}ms`, "ERR", String(e).slice(0, 160)); }
}
const f = new FallbackLLM(chain);
for (let i = 0; i < 6; i++) { const t = Date.now(); await f.complete({ messages: [{ role: "user", content: `Say a number: ${i}` }], maxTokens: 20 }); console.log("chain call", i, `${Date.now() - t}ms`); }
