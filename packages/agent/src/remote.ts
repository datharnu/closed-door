// KeeperClient over HTTP. In a room Sprite the base URL is the cd-mandate connector on the
// Sprites gateway; the gateway injects the home door secret, and the room adds its own
// capability token (written into the room by the warden), so one room can't drive another.

import type { Decision, MandatePublic } from "@closed-door/core";
import type { KeeperClient, KeeperDecision, KeeperSend, Listing, NegotiatorEvent, Turn } from "./negotiator.ts";

export type RoomJob =
  | { type: "open"; decision: Decision; token: string }
  | { type: "inbound"; text: string; history: Turn[] }
  | { type: "closed" }
  | { type: "idle" };

export class RemoteKeeper implements KeeperClient {
  readonly #base: string;
  readonly #headers: Record<string, string>;
  constructor(o: { base: string; cap: string; headers?: Record<string, string> }) {
    this.#base = o.base.replace(/\/$/, "");
    this.#headers = { "Content-Type": "application/json", "X-Room-Cap": o.cap, ...(o.headers ?? {}) };
  }

  async #call<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    let last = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(this.#base + path, { method, headers: this.#headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
        const text = await res.text();
        if (res.ok) return JSON.parse(text) as T;
        last = `${res.status}: ${text.slice(0, 200)}`;
        if (res.status < 500 && res.status !== 429) break;
      } catch (e) {
        last = String(e);
      }
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
    throw new Error(`keeper ${method} ${path}: ${last}`);
  }

  hello(): Promise<{ pub: MandatePublic; listing: Listing }> {
    return this.#call("GET", "/hello");
  }
  work(): Promise<RoomJob> {
    return this.#call("GET", "/work", undefined, 40_000);
  }
  event(e: NegotiatorEvent): Promise<unknown> {
    return this.#call("POST", "/event", e).catch(() => null);
  }
  decide(claimed: { cents: number; quote: string } | null): Promise<KeeperDecision> {
    return this.#call("POST", "/decide", { claimed });
  }
  send(text: string, tokens: string[], meta?: Record<string, unknown>): Promise<KeeperSend> {
    return this.#call("POST", "/send", { text, tokens, meta });
  }
  closeMeta(): Promise<Record<string, unknown>> {
    return this.#call("POST", "/meta/close");
  }
  walkMeta(): Promise<Record<string, unknown>> {
    return this.#call("POST", "/meta/walk");
  }
}
