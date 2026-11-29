// Minimal Sprites REST client (https://api.sprites.dev/v1), used only by the warden.
// The warden's token is restricted (name prefix "cd-room"), so it can touch room Sprites and nothing else.

export interface SpriteInfo {
  id: string;
  name: string;
  status?: string;
  url?: string;
  created_at?: string;
  labels?: string[];
}

export class SpritesApi {
  readonly #base: string;
  readonly #token: string;
  constructor(token: string, base = "https://api.sprites.dev/v1") {
    this.#token = token;
    this.#base = base.replace(/\/$/, "");
  }

  /** Retries transient upstream failures (5xx, network errors): every call we make is safe to repeat. */
  async #req(method: string, path: string, body?: BodyInit | object, headers: Record<string, string> = {}, timeoutMs = 60_000): Promise<Response> {
    const isRaw = typeof body === "string" || body instanceof Uint8Array || body instanceof ArrayBuffer;
    let last: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(this.#base + path, {
          method,
          headers: {
            Authorization: `Bearer ${this.#token}`,
            ...(body !== undefined && !isRaw ? { "Content-Type": "application/json" } : {}),
            ...headers,
          },
          body: body === undefined ? undefined : isRaw ? (body as BodyInit) : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status < 500 || attempt === 3) return res;
        last = new Error(`${method} ${path} -> ${res.status}`);
        await res.body?.cancel().catch(() => {});
      } catch (e) {
        last = e;
        if (attempt === 3) throw e;
      }
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  async #json<T>(method: string, path: string, body?: object): Promise<T> {
    const res = await this.#req(method, path, body);
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  /** Create; if a retried create finds the Sprite already there, that's success. */
  async create(name: string): Promise<SpriteInfo> {
    const res = await this.#req("POST", "/sprites", { name });
    const text = await res.text();
    if (res.status === 409 || (res.status === 400 && /exist/i.test(text))) return this.get(name);
    if (!res.ok) throw new Error(`POST /sprites -> ${res.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as SpriteInfo;
  }

  get(name: string): Promise<SpriteInfo> {
    return this.#json("GET", `/sprites/${encodeURIComponent(name)}`);
  }

  async list(prefix?: string): Promise<SpriteInfo[]> {
    const r = await this.#json<{ sprites?: SpriteInfo[] } | SpriteInfo[]>("GET", `/sprites${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ""}`);
    const xs = Array.isArray(r) ? r : (r.sprites ?? []);
    return prefix ? xs.filter((s) => s.name.startsWith(prefix)) : xs;
  }

  async destroy(name: string): Promise<void> {
    const res = await this.#req("DELETE", `/sprites/${encodeURIComponent(name)}`);
    if (!res.ok && res.status !== 404) throw new Error(`DELETE ${name} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  setNetworkPolicy(name: string, rules: Array<Record<string, string>>): Promise<unknown> {
    return this.#json("POST", `/sprites/${encodeURIComponent(name)}/policy/network`, { rules });
  }

  getNetworkPolicy(name: string): Promise<{ rules?: unknown[] }> {
    return this.#json("GET", `/sprites/${encodeURIComponent(name)}/policy/network`);
  }

  async writeFile(name: string, path: string, data: string | Uint8Array, mode = "0644"): Promise<void> {
    const q = new URLSearchParams({ path, mode, mkdir: "true" });
    const res = await this.#req("PUT", `/sprites/${encodeURIComponent(name)}/fs/write?${q}`, data, { "Content-Type": "application/octet-stream" });
    if (!res.ok) throw new Error(`write ${path} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  /** Non-TTY exec over plain HTTP; returns the raw response body (output stream). */
  async exec(name: string, cmd: string[], o: { dir?: string; env?: Record<string, string>; timeoutMs?: number } = {}): Promise<string> {
    const q = new URLSearchParams();
    for (const c of cmd) q.append("cmd", c);
    if (o.dir) q.set("dir", o.dir);
    for (const [k, v] of Object.entries(o.env ?? {})) q.append("env", `${k}=${v}`);
    const res = await this.#req("POST", `/sprites/${encodeURIComponent(name)}/exec?${q}`, undefined, {}, o.timeoutMs ?? 60_000);
    const text = await res.text();
    if (!res.ok) throw new Error(`exec -> ${res.status}: ${text.slice(0, 300)}`);
    return text;
  }

  /** Create/update a service. The response is an NDJSON progress stream (started, stdout..., complete); it also starts the service. */
  async putService(name: string, service: string, def: { cmd: string; args?: string[]; dir?: string; env?: Record<string, string>; http_port?: number }): Promise<string[]> {
    const res = await this.#req("PUT", `/sprites/${encodeURIComponent(name)}/services/${encodeURIComponent(service)}`, def, {}, 60_000);
    const text = await res.text();
    if (!res.ok) throw new Error(`service ${service} -> ${res.status}: ${text.slice(0, 300)}`);
    return text.split("\n").filter(Boolean);
  }

  /** Start a service; returns once the first progress line arrives (the stream itself is long-lived). */
  async startService(name: string, service: string): Promise<string> {
    const res = await this.#req("POST", `/sprites/${encodeURIComponent(name)}/services/${encodeURIComponent(service)}/start`, undefined, {}, 30_000);
    if (!res.ok) throw new Error(`start ${service} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const reader = res.body?.getReader();
    if (!reader) return "";
    const { value } = await reader.read();
    reader.cancel().catch(() => {});
    return value ? new TextDecoder().decode(value) : "";
  }

  /** Create a checkpoint; parses the NDJSON progress stream for the checkpoint id. */
  async checkpoint(name: string, comment: string): Promise<{ id: string | null; log: string[] }> {
    const res = await this.#req("POST", `/sprites/${encodeURIComponent(name)}/checkpoint`, { comment }, {}, 120_000);
    const text = await res.text();
    if (!res.ok) throw new Error(`checkpoint -> ${res.status}: ${text.slice(0, 300)}`);
    const log = text.split("\n").filter(Boolean);
    let id: string | null = null;
    for (const line of log) {
      try {
        const j = JSON.parse(line);
        id = j.id ?? j.checkpoint_id ?? j.checkpoint?.id ?? j.version ?? id;
        const m = /checkpoint(?: created)?:?\s*(v\d+)/i.exec(j.data ?? j.message ?? "");
        if (m) id = m[1]!;
      } catch {
        const m = /\b(v\d+)\b/.exec(line);
        if (m) id = m[1]!;
      }
    }
    return { id, log };
  }
}
