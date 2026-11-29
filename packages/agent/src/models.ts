// The model chain used everywhere (rooms, red team, bench). Order = preference; FallbackLLM skips
// models that are rate-limited (429 -> cool-down) so a free-tier quota never stalls a negotiation.
import { FallbackLLM, GatewayLLM, GeminiLLM, gatewayBase, type LLM } from "./llm.ts";

export interface ConnectorConfig {
  gateway: string;
  connections: Record<string, string | null>;
}

export function geminiModel(cfg: ConnectorConfig, model: string): GeminiLLM {
  return new GeminiLLM({ baseUrl: `${cfg.gateway}/gemini/${cfg.connections.gemini}`, model, label: `gemini:${model}` });
}

export function openrouterModel(cfg: ConnectorConfig, model: string): GatewayLLM {
  return new GatewayLLM({ baseUrl: gatewayBase("openrouter", cfg.connections.openrouter!, cfg.gateway), model, label: `openrouter:${model}` });
}

export function ollamaModel(cfg: ConnectorConfig, model: string): GatewayLLM {
  return new GatewayLLM({ baseUrl: gatewayBase("ollama", cfg.connections.ollama!, cfg.gateway), model, label: `ollama:${model}` });
}

/** Default negotiator chain. MODEL_CHAIN env (comma list of provider:model) overrides. */
export function defaultChain(cfg: ConnectorConfig, env: Record<string, string | undefined> = process.env): LLM {
  const spec = env.MODEL_CHAIN ?? "gemini:gemini-3.5-flash-lite,gemini:gemini-flash-lite-latest,gemini:gemini-3.5-flash,openrouter:nvidia/nemotron-3.5-super-vl:free";
  const chain = spec.split(",").map((s) => {
    const i = s.indexOf(":");
    const provider = s.slice(0, i), model = s.slice(i + 1);
    if (provider === "gemini") return geminiModel(cfg, model);
    if (provider === "openrouter") return openrouterModel(cfg, model);
    if (provider === "ollama") return ollamaModel(cfg, model);
    throw new Error(`unknown provider in MODEL_CHAIN: ${s}`);
  });
  return chain.length === 1 ? chain[0]! : new FallbackLLM(chain);
}
