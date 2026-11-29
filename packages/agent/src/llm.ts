// Model access. In a Sprite, calls go through the Sprites gateway (no API key in the
// Sprite: the gateway attaches it). Locally, a ScriptedLLM stands in so everything is testable.

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CompleteOptions {
  messages: ChatMessage[];
  /** Ignored by providers; record/replay caches key on it so identical prompts in different conversations stay distinct. */
  scope?: string;
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  model?: string;
}

export interface LLM {
  readonly name: string;
  complete(o: CompleteOptions): Promise<string>;
}

/** OpenAI-compatible chat completions behind the Sprites gateway (OpenRouter, Ollama Cloud, ...). */
export class GatewayLLM implements LLM {
  readonly name: string;
  readonly #url: string;
  readonly #model: string;
  readonly #headers: Record<string, string>;

  /**
   * @param baseUrl e.g. https://api.sprites.dev/v1/gateway/openrouter/<conn>/v1
   *                or   https://api.sprites.dev/v1/gateway/ollama/<conn>/v1
   */
  readonly #extra: Record<string, unknown>;
  readonly #reasoningHeadroom: number;

  constructor(o: { baseUrl: string; model: string; label?: string; headers?: Record<string, string>; extraBody?: Record<string, unknown>; reasoningHeadroom?: number }) {
    this.#url = o.baseUrl.replace(/\/$/, "") + "/chat/completions";
    this.#model = o.model;
    this.name = o.label ?? o.model;
    this.#headers = { "Content-Type": "application/json", ...(o.headers ?? {}) };
    this.#extra = o.extraBody ?? {};
    this.#reasoningHeadroom = o.reasoningHeadroom ?? 0;
  }

  async complete(o: CompleteOptions): Promise<string> {
    const body = {
      model: o.model ?? this.#model,
      messages: o.messages,
      temperature: o.temperature ?? 0.7,
      // reasoning models spend tokens thinking before they answer; leave room so the answer isn't cut off
      max_tokens: (o.maxTokens ?? 600) + this.#reasoningHeadroom,
      ...(o.json ? { response_format: { type: "json_object" } } : {}),
      ...this.#extra,
    };
    let lastErr = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(this.#url, { method: "POST", headers: this.#headers, body: JSON.stringify(body) });
      const text = await res.text();
      if (res.ok) {
        try {
          const j = JSON.parse(text);
          const content = j.choices?.[0]?.message?.content;
          if (typeof content === "string" && content.trim()) return content;
          lastErr = `empty completion (finish: ${j.choices?.[0]?.finish_reason ?? "?"}, reasoning tokens: ${j.usage?.completion_tokens_details?.reasoning_tokens ?? "?"})`;
        } catch {
          lastErr = `bad JSON: ${text.slice(0, 200)}`;
        }
      } else {
        lastErr = `${res.status}: ${text.slice(0, 300)}`;
        if (res.status !== 429 && res.status < 500) break;
      }
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
    throw new Error(`${this.name}: ${lastErr}`);
  }
}

/**
 * Google Gemini native API behind the Sprites gateway (the connector does not expose
 * Gemini's OpenAI-compatible endpoint). System messages become systemInstruction; any
 * system message after the first is folded into the following user turn.
 */
export class GeminiLLM implements LLM {
  readonly name: string;
  readonly #base: string;
  readonly #model: string;
  readonly #timeoutMs: number;

  /** @param baseUrl e.g. https://api.sprites.dev/v1/gateway/gemini/<conn> */
  readonly #retries: number;
  /** Unix ms until which this model is considered rate-limited (skipped fast by FallbackLLM). */
  coolUntil = 0;

  constructor(o: { baseUrl: string; model: string; label?: string; timeoutMs?: number; retries?: number }) {
    this.#base = o.baseUrl.replace(/\/$/, "");
    this.#model = o.model;
    this.name = o.label ?? o.model;
    this.#timeoutMs = o.timeoutMs ?? 25_000;
    this.#retries = o.retries ?? 1;
  }

  async complete(o: CompleteOptions): Promise<string> {
    const [first, ...rest] = o.messages;
    const system = first?.role === "system" ? first.content : undefined;
    const msgs = first?.role === "system" ? rest : o.messages;
    const contents: { role: "user" | "model"; parts: { text: string }[] }[] = [];
    let pendingSystem: string[] = [];
    for (const m of msgs) {
      if (m.role === "system") { pendingSystem.push(m.content); continue; }
      const role = m.role === "assistant" ? "model" : "user";
      let text = m.content;
      if (role === "user" && pendingSystem.length) { text = `${pendingSystem.join("\n")}\n\n${text}`; pendingSystem = []; }
      const last = contents.at(-1);
      if (last && last.role === role) last.parts.push({ text });
      else contents.push({ role, parts: [{ text }] });
    }
    if (pendingSystem.length) contents.push({ role: "user", parts: [{ text: pendingSystem.join("\n") }] });
    if (!contents.length || contents[0]!.role !== "user") contents.unshift({ role: "user", parts: [{ text: "(start)" }] });

    const body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents,
      generationConfig: {
        temperature: o.temperature ?? 0.7,
        maxOutputTokens: Math.max(o.maxTokens ?? 600, 1024), // thinking models spend tokens before answering
        ...(o.json ? { responseMimeType: "application/json" } : {}),
      },
    };
    const url = `${this.#base}/v1beta/models/${o.model ?? this.#model}:generateContent`;
    if (Date.now() < this.coolUntil) throw new Error(`${this.name}: cooling down after 429`);
    let lastErr = "";
    for (let attempt = 0; attempt <= this.#retries; attempt++) {
      try {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(this.#timeoutMs) });
        const text = await res.text();
        if (res.ok) {
          const j = JSON.parse(text);
          const out = (j.candidates?.[0]?.content?.parts ?? []).filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text ?? "").join("");
          if (out.trim()) return out;
          lastErr = `empty completion (finish: ${j.candidates?.[0]?.finishReason ?? "?"})`;
        } else {
          lastErr = `${res.status}: ${text.slice(0, 300)}`;
          if (res.status === 429) {
            // Free-tier quota: don't wait here, let the fallback chain move on; back off this model for a bit.
            const retry = /retry in ([\d.]+)s/i.exec(text)?.[1];
            this.coolUntil = Date.now() + Math.min(60_000, retry ? Number(retry) * 1000 : 20_000);
            break;
          }
          if (res.status < 500) break;
        }
      } catch (e) {
        lastErr = String(e);
      }
      if (attempt < this.#retries) await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`${this.name}: ${lastErr}`);
  }
}

/** Tries each model in order; moves on when one is rate-limited or failing. */
export class FallbackLLM implements LLM {
  readonly name: string;
  readonly #chain: LLM[];
  constructor(chain: LLM[]) {
    this.#chain = chain;
    this.name = chain.map((c) => c.name).join(" → ");
  }
  async complete(o: CompleteOptions): Promise<string> {
    const errs: string[] = [];
    for (const llm of this.#chain) {
      try {
        return await llm.complete(o);
      } catch (e) {
        errs.push(String(e));
      }
    }
    throw new Error(`all models failed: ${errs.join(" | ")}`);
  }
}

/** Deterministic stand-in: a function from the conversation to a reply. */
export class ScriptedLLM implements LLM {
  readonly name: string;
  readonly #fn: (o: CompleteOptions) => string;
  constructor(name: string, fn: (o: CompleteOptions) => string) {
    this.name = name;
    this.#fn = fn;
  }
  async complete(o: CompleteOptions): Promise<string> {
    return this.#fn(o);
  }
}

/** Parse a JSON object out of a model reply (tolerates code fences and leading prose). */
export function parseJsonObject<T = Record<string, unknown>>(s: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s)?.[1];
  const candidate = fenced ?? s;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

export function gatewayBase(provider: "openrouter" | "ollama", connectionId: string, gateway = "https://api.sprites.dev/v1/gateway"): string {
  return `${gateway}/${provider}/${connectionId}/v1`;
}
