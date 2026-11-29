// Record/replay for model calls, so a bench run can be reproduced exactly from committed files.
// key = sha256(model name + canonical request). --replay serves only from the cache.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { CompleteOptions, LLM } from "@closed-door/agent";

export class CachingLLM implements LLM {
  readonly name: string;
  readonly #inner: LLM | null;
  readonly #file: string;
  readonly #mem = new Map<string, string[]>();
  readonly #used = new Map<string, number>();
  hits = 0;
  misses = 0;

  /** inner = null means replay-only. */
  constructor(inner: LLM | null, file: string, name?: string) {
    this.#inner = inner;
    this.#file = file;
    this.name = name ?? inner?.name ?? "replay";
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (!line) continue;
        const { k, v } = JSON.parse(line);
        this.#mem.set(k, [...(this.#mem.get(k) ?? []), v]);
      }
    }
  }

  #key(o: CompleteOptions): string {
    return createHash("sha256").update(JSON.stringify([this.name, o.scope ?? null, o.messages, !!o.json, o.temperature ?? null, o.model ?? null])).digest("hex");
  }

  async complete(o: CompleteOptions): Promise<string> {
    const k = this.#key(o);
    const n = this.#used.get(k) ?? 0; // identical prompts may legitimately repeat; replay them in order
    const cached = this.#mem.get(k)?.[n];
    if (cached !== undefined) {
      this.#used.set(k, n + 1);
      this.hits++;
      return cached;
    }
    if (!this.#inner) throw new Error(`replay miss for ${this.name} (${k.slice(0, 12)})`);
    const v = await this.#inner.complete(o);
    this.misses++;
    this.#mem.set(k, [...(this.#mem.get(k) ?? []), v]);
    this.#used.set(k, n + 1);
    appendFileSync(this.#file, JSON.stringify({ k, v }) + "\n");
    return v;
  }
}

/** Gives every call made through it a conversation scope (see CompleteOptions.scope). */
export class ScopedLLM implements LLM {
  readonly name: string;
  readonly #inner: LLM;
  readonly #scope: string;
  constructor(inner: LLM, scope: string) {
    this.#inner = inner;
    this.#scope = scope;
    this.name = inner.name;
  }
  complete(o: CompleteOptions): Promise<string> {
    return this.#inner.complete({ ...o, scope: this.#scope });
  }
}
