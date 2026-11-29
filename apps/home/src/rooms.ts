// Room manager (home Sprite): owns the Keeper sessions, the per-room job queues the room
// Sprites poll, delivery to counterparties (bots or email), and closing via the warden.

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import {
  createMandate, Keeper, Transcript, Session, buildRecord, publicNumbersFrom, type KeyPair, type MandatePublic, type MandateSecret, type DealRecord, type Decision,
} from "@closed-door/core";
import { type Counterparty, type Listing, type NegotiatorEvent, type RoomJob, type Turn } from "@closed-door/agent";

export interface Delivery {
  /** Send our message to the counterparty (email etc). Bots are handled internally. */
  deliver(room: Room, text: string): Promise<void>;
}

export interface WardenClient {
  create(room: string, cap: string): Promise<{ ok: boolean; sprite?: string; error?: string }>;
  close(room: string, head: string, outcome: string): Promise<DealRecord["manifest"] | undefined>;
}

export type RoomStatus = "starting" | "open" | "deal" | "walk" | "left" | "failed";

export interface RoomEvent {
  at: string;
  kind: string;
  data: Record<string, unknown>;
}

export class Room {
  readonly id: string;
  readonly cap: string;
  readonly session: Session;
  readonly listing: Listing;
  readonly counterparty: { type: "bot"; bot: Counterparty } | { type: "email"; address: string; threadId?: string; subject?: string; lastMessageId?: string; display?: string; operator?: boolean };
  /** Email: our messages not yet delivered (the opening is held and sent together with the first reply). */
  outbox: string[] = [];
  /** Counterparty messages that arrived before our opening entry existed (email threads start with them). */
  pendingInbound: { text: string; meta?: Record<string, unknown> }[] = [];
  readonly tender?: string;
  status: RoomStatus = "starting";
  turns: Turn[] = [];
  events: RoomEvent[] = [];
  jobs: RoomJob[] = [];
  waiters: Array<(j: RoomJob) => void> = [];
  manifest?: DealRecord["manifest"];
  sprite?: string;
  priceCents: number | null = null;
  createdAt = new Date().toISOString();
  local?: ChildProcess;

  constructor(o: { id: string; session: Session; listing: Listing; counterparty: Room["counterparty"]; tender?: string }) {
    this.id = o.id;
    this.cap = randomBytes(24).toString("base64url");
    this.session = o.session;
    this.listing = o.listing;
    this.counterparty = o.counterparty;
    this.tender = o.tender;
  }

  push(job: RoomJob) {
    const w = this.waiters.shift();
    if (w) w(job);
    else this.jobs.push(job);
  }

  /** Long-poll for the next job (rooms call this through the connector). */
  next(timeoutMs = 25_000): Promise<RoomJob> {
    const j = this.jobs.shift();
    if (j) return Promise.resolve(j);
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve({ type: "idle" });
      }, timeoutMs);
      const done = (job: RoomJob) => { clearTimeout(t); resolve(job); };
      this.waiters.push(done);
    });
  }

  get open() {
    return this.status === "starting" || this.status === "open";
  }
}

export interface Filer {
  /** Archive a closed room's record (Box). Returns a reference shown on the room page. */
  file(room: Room, record: DealRecord): Promise<{ id: string; name: string } | null>;
}

export interface Publisher {
  /** Publish a mandate's public commitments outside our infrastructure (GitHub) before its room opens. */
  publish(pub: MandatePublic): Promise<{ sha: string; url: string; at: string }>;
  rawUrl(mandateId: string): string;
}

export interface ManagerOptions {
  filer?: Filer;
  publisher?: Publisher;
  dataDir: string;
  kp: KeyPair;
  warden: WardenClient | "local";
  delivery: Delivery;
  localRoomConfig?: (room: Room) => Record<string, unknown>; // local mode: how a child room process reaches us
  onEvent?: (room: Room, e: RoomEvent) => void;
  botDelayMs?: number;
}

export class RoomManager {
  readonly rooms = new Map<string, Room>();
  readonly o: ManagerOptions;

  readonly stats: { rooms: number; deals: number; blocks: number; walks: number };
  #snapTimers = new Map<string, NodeJS.Timeout>();

  constructor(o: ManagerOptions) {
    this.o = o;
    for (const d of ["records", "secrets", "rooms"]) mkdirSync(`${o.dataDir}/${d}`, { recursive: true });
    const sp = `${o.dataDir}/stats.json`;
    this.stats = existsSync(sp) ? JSON.parse(readFileSync(sp, "utf8")) : { rooms: 0, deals: 0, blocks: 0, walks: 0 };
  }

  #bump(k: keyof RoomManager["stats"]) {
    this.stats[k]++;
    writeFileSync(`${this.o.dataDir}/stats.json`, JSON.stringify(this.stats));
  }

  emit(room: Room, kind: string, data: Record<string, unknown> = {}) {
    const e = { at: new Date().toISOString(), kind, data };
    room.events.push(e);
    if (room.events.length > 500) room.events.shift();
    if (kind === "created") this.#bump("rooms");
    if (kind === "guard-block") this.#bump("blocks");
    if (kind === "closed") this.#bump(data.outcome === "deal" ? "deals" : "walks");
    this.o.onEvent?.(room, e);
    this.#snapshot(room, kind === "closed");
  }

  /** Persist a viewable snapshot so rooms survive restarts (debounced; immediate on close). */
  #snapshot(room: Room, now = false) {
    const write = () => {
      this.#snapTimers.delete(room.id);
      writeFileSync(`${this.o.dataDir}/rooms/${room.id}.json`, JSON.stringify({ ...summarize(room), turns: room.turns, events: room.events, pub: room.session.pub, manifest: room.manifest }));
    };
    clearTimeout(this.#snapTimers.get(room.id));
    if (now) write();
    else this.#snapTimers.set(room.id, setTimeout(write, 400));
  }

  /** A room from disk (after a restart). Rooms that were open when the server stopped are marked interrupted. */
  loadSnapshot(id: string): Record<string, unknown> | null {
    const p = `${this.o.dataDir}/rooms/${id.replace(/[^a-z0-9-]/gi, "")}.json`;
    if (!existsSync(p)) return null;
    const j = JSON.parse(readFileSync(p, "utf8"));
    if (j.status === "open" || j.status === "starting") j.status = "interrupted";
    return j;
  }

  listSnapshots(): Record<string, unknown>[] {
    return readdirSync(`${this.o.dataDir}/rooms`).filter((f) => f.endsWith(".json") && !f.startsWith(".") && !f.endsWith(".tender.json")).map((f) => this.loadSnapshot(f.slice(0, -5))!).filter(Boolean)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  /** Create a sealed mandate + session + room, start the room Sprite (or a local process). */
  async createRoom(o: {
    listing: Listing; targetCents: number; limitCents: number; currency?: string; side?: "seller" | "buyer"; rounds?: number;
    counterparty: Room["counterparty"]; tender?: string; id?: string;
    /** Reuse a standing mandate (e.g. the public challenge): same commitments and clamp across all its rooms. */
    mandate?: { pub: MandatePublic; sec: MandateSecret };
  }): Promise<Room> {
    const id = o.id ?? `r${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
    let pub: MandatePublic, sec: MandateSecret;
    if (o.mandate) {
      ({ pub, sec } = o.mandate);
    } else {
      const mandateId = `m-${id}`;
      ({ pub, sec } = createMandate({
        mandateId, side: o.side ?? "seller", item: o.listing.item, currency: o.currency ?? "USD",
        targetCents: o.targetCents, limitCents: o.limitCents, keeperKey: this.o.kp.publicKey, rounds: o.rounds ?? 6,
      }));
      writeFileSync(`${this.o.dataDir}/secrets/${mandateId}.json`, JSON.stringify({ mandateId, ...sec }), { mode: 0o600 });
    }
    const session = new Session({ keeper: new Keeper(pub, sec, this.o.kp), kp: this.o.kp, transcript: new Transcript(id), publicNumbers: publicNumbersFrom(o.listing.description) });
    const room = new Room({ id, session, listing: o.listing, counterparty: o.counterparty, tender: o.tender });
    this.rooms.set(id, room);
    this.emit(room, "created", { counterparty: o.counterparty.type === "bot" ? o.counterparty.bot.id : o.counterparty.address, cSched: pub.cSched, cLimit: pub.cLimit });

    if (this.o.publisher) {
      try {
        const p = await this.o.publisher.publish(pub);
        this.emit(room, "published", { where: "github", url: p.url, sha: p.sha, at: p.at, raw: this.o.publisher.rawUrl(pub.mandateId) });
      } catch (e) {
        this.emit(room, "published-error", { where: "github", error: String(e).slice(0, 200) });
      }
    }

    // The opening counter is queued before the room exists; the room picks it up on its first poll.
    const open = session.open();
    room.push({ type: "open", decision: open.decision, token: open.token });

    if (this.o.warden === "local") {
      this.#spawnLocal(room);
      room.sprite = `local:${process.pid}`;
      room.status = "open";
    } else {
      this.emit(room, "sprite-creating", { sprite: `cd-room-${id}` });
      const r = await this.o.warden.create(id, room.cap);
      if (!r.ok) {
        room.status = "failed";
        this.emit(room, "sprite-failed", { error: r.error });
        return room;
      }
      room.sprite = r.sprite;
      room.status = "open";
      this.emit(room, "sprite-open", { sprite: r.sprite });
    }
    return room;
  }

  #spawnLocal(room: Room) {
    const cfgPath = `${this.o.dataDir}/secrets/room-${room.id}.json`;
    writeFileSync(cfgPath, JSON.stringify({ ...this.o.localRoomConfig!(room), room: room.id, cap: room.cap }), { mode: 0o600 });
    const child = spawn(process.execPath, [new URL("../../room/src/main.ts", import.meta.url).pathname], {
      env: { ...process.env, ROOM_CONFIG: cfgPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (d) => process.stdout.write(String(d)));
    child.stderr?.on("data", (d) => { const s = String(d); if (!/ExperimentalWarning|--trace-warnings/.test(s)) process.stderr.write(s); });
    room.local = child;
  }

  /** Sealed tender: one seller mandate, several buyer agents, each pair in its own room Sprite, all at once. */
  async createTender(o: { listing: Listing; targetCents: number; limitCents: number; bots: Counterparty[]; rounds?: number }): Promise<{ id: string; rooms: Room[] }> {
    const id = `t${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
    const mandateId = `m-${id}`;
    const mandate = createMandate({ mandateId, side: "seller", item: o.listing.item, currency: "USD", targetCents: o.targetCents, limitCents: o.limitCents, keeperKey: this.o.kp.publicKey, rounds: o.rounds ?? 6 });
    writeFileSync(`${this.o.dataDir}/secrets/${mandateId}.json`, JSON.stringify({ mandateId, ...mandate.sec }), { mode: 0o600 });
    const tender = { id, rooms: [] as string[], winner: null as string | null, createdAt: new Date().toISOString(), item: o.listing.item };
    this.tenders.set(id, tender);
    const rooms = await Promise.all(o.bots.map((bot, i) =>
      this.createRoom({ id: `${id}-${i + 1}`, listing: o.listing, targetCents: o.targetCents, limitCents: o.limitCents, mandate, tender: id, counterparty: { type: "bot", bot } })
        .then((r) => { tender.rooms.push(r.id); return r; })));
    tender.rooms.sort();
    writeFileSync(`${this.o.dataDir}/rooms/${id}.tender.json`, JSON.stringify(tender));
    return { id, rooms };
  }

  tenderView(id: string) {
    const t = this.tenders.get(id) ?? (existsSync(`${this.o.dataDir}/rooms/${id}.tender.json`) ? JSON.parse(readFileSync(`${this.o.dataDir}/rooms/${id}.tender.json`, "utf8")) : null);
    if (!t) return null;
    const rooms = (t.rooms as string[]).map((rid) => {
      const live = this.rooms.get(rid);
      const snap = live ? { ...summarize(live), turns: live.turns } : this.loadSnapshot(rid);
      return snap;
    }).filter(Boolean);
    const winner = t.winner ?? (rooms.find((r) => (r as { status?: string }).status === "deal") as { id?: string } | undefined)?.id ?? null;
    return { id: t.id, item: t.item, createdAt: t.createdAt, winner, rooms };
  }

  // ---- called by the room (through the connector) ----

  hello(room: Room): { pub: MandatePublic; listing: Listing } {
    return { pub: room.session.pub, listing: room.listing };
  }

  event(room: Room, e: NegotiatorEvent) {
    // Drafts are shown live (the "blocked by the Leak Guard" moments are the point), but never parse raw text here.
    this.emit(room, `agent:${e.kind}`, e.data as Record<string, unknown>);
  }

  readonly tenders = new Map<string, { id: string; rooms: string[]; winner: string | null; createdAt: string; item: string }>();

  decide(room: Room, claimed: { cents: number; quote: string } | null) {
    if (!room.open) throw new Error(`room is ${room.status}`);
    const tender = room.tender ? this.tenders.get(room.tender) : undefined;
    if (tender?.winner && tender.winner !== room.id && room.session.state.status === "open") {
      const r = room.session.end("sold-elsewhere");
      this.emit(room, "keeper", { decision: r.decision, provenance: null, offer: null, note: `sold in room ${tender.winner}` });
      return { decision: r.decision, token: r.token, provenance: r.provenance };
    }
    const r = room.session.decide(claimed);
    if (tender && r.decision.type === "accept" && !tender.winner) {
      tender.winner = room.id; // single-threaded: the first binding accept wins the tender
      for (const id of tender.rooms) { const other = this.rooms.get(id); if (other && id !== room.id) this.emit(other, "tender-sold", { winner: room.id, priceCents: r.decision.priceCents }); }
    }
    this.emit(room, "keeper", { decision: r.decision, provenance: r.provenance, offer: r.offer });
    return { decision: r.decision, token: r.token, provenance: r.provenance };
  }

  async send(room: Room, text: string, tokens: string[], meta?: Record<string, unknown>) {
    const r = room.session.send(text, tokens, meta);
    if (!r.ok) {
      this.emit(room, "guard-block", { text, violations: r.guard.violations, reason: r.reason });
      return { ok: false as const, violations: r.guard.violations, reason: r.reason };
    }
    room.turns.push({ from: "us", text });
    this.emit(room, "sent", { text, entry: r.entry.entry.i, tokens: tokens.length });
    const kind = (meta as { kind?: string } | undefined)?.kind;
    if (kind === "open" && room.pendingInbound.length) for (const t of room.pendingInbound.splice(0)) this.inbound(room, t.text, t.meta);
    if (kind === "close" || kind === "walk") {
      room.status = kind === "close" ? "deal" : "walk";
      room.priceCents = room.session.state.agreedCents;
      void this.#finish(room, room.status);
    }
    void this.#deliver(room, text);
    return { ok: true as const };
  }

  closeMeta(room: Room) { return room.session.closeMeta(); }
  walkMeta(room: Room) { return room.session.walkMeta(); }

  // ---- counterparty side ----

  /** An inbound message from the counterparty (bot reply or email). */
  /** Close email rooms that have gone quiet, so their Sprites don't stay held. */
  reapIdle(idleMs = 20 * 60_000) {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      if (!room.open || room.counterparty.type !== "email") continue;
      const last = room.events.findLast((e) => e.kind === "inbound" || e.kind === "sent")?.at ?? room.createdAt;
      if (now - Date.parse(last) > idleMs) this.leave(room, "No reply for a while, so I'm closing this room. Reply any time to open a fresh one.");
    }
  }

  /** `meta` is signed into the recorded entry (e.g. the email's SPF/DKIM/DMARC result as reported by AgentMail). */
  inbound(room: Room, text: string, meta?: Record<string, unknown>) {
    if (!room.open) return;
    // The opening entry must come first (its token is bound to the empty transcript head).
    if (room.session.transcript.entries.length === 0) { room.pendingInbound.push({ text, meta }); return; }
    room.session.recordInbound(text, room.session.pub.side === "seller" ? "buyer" : "seller", meta);
    const history = [...room.turns];
    room.turns.push({ from: "them", text });
    this.emit(room, "inbound", { text });
    room.push({ type: "inbound", text, history });
  }

  async #deliver(room: Room, text: string) {
    try {
      if (room.counterparty.type === "email") {
        await this.o.delivery.deliver(room, text);
        return;
      }
      if (!room.open) return;
      await new Promise((r) => setTimeout(r, this.o.botDelayMs ?? 800));
      const reply = await room.counterparty.bot.next(room.turns);
      if (reply === null) return this.leave(room);
      this.inbound(room, reply);
    } catch (e) {
      this.emit(room, "delivery-error", { error: String(e) });
    }
  }

  /** Counterparty left: we sign a walk entry ourselves (no model involved) so the seed is revealed. */
  leave(room: Room, text = "The other party left. Closing this room.") {
    if (!room.open) return;
    const r = room.session.send(text, [], room.session.walkMeta());
    if (r.ok) {
      room.turns.push({ from: "us", text });
      this.emit(room, "sent", { text, system: true, entry: r.entry.entry.i });
      if (room.counterparty.type === "email") void this.o.delivery.deliver(room, text).catch(() => {});
    }
    room.status = "left";
    void this.#finish(room, "left");
  }

  async #finish(room: Room, outcome: string) {
    room.push({ type: "closed" });
    this.emit(room, "closing", { outcome });
    try {
      if (this.o.warden !== "local") {
        room.manifest = await this.o.warden.close(room.id, room.session.transcript.head, outcome);
        this.emit(room, "manifest", { checkpointId: room.manifest?.body.checkpointId, sprite: room.manifest?.body.sprite });
      } else {
        room.local?.kill();
      }
    } catch (e) {
      this.emit(room, "warden-error", { error: String(e) });
    }
    this.saveRecord(room);
    this.emit(room, "closed", { outcome, priceCents: room.priceCents });
    if (this.o.filer) {
      this.o.filer.file(room, this.record(room))
        .then((f) => { if (f) this.emit(room, "filed", { where: "box", ...f }); })
        .catch((e) => this.emit(room, "filed-error", { where: "box", error: String(e).slice(0, 200) }));
    }
    const t = room.tender ? this.tenders.get(room.tender) : undefined;
    if (t) writeFileSync(`${this.o.dataDir}/rooms/${t.id}.tender.json`, JSON.stringify(t));
  }

  record(room: Room): DealRecord {
    return buildRecord(room.id, room.counterparty.type === "email" ? "email" : "email", [room.session], room.manifest);
  }

  saveRecord(room: Room) {
    writeFileSync(`${this.o.dataDir}/records/${room.id}.json`, JSON.stringify(this.record(room)));
  }

  loadRecord(id: string): DealRecord | null {
    const live = this.rooms.get(id);
    if (live) return this.record(live);
    const p = `${this.o.dataDir}/records/${id.replace(/[^a-z0-9-]/gi, "")}.json`;
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  }

  listRecords(): string[] {
    return readdirSync(`${this.o.dataDir}/records`).filter((f) => f.endsWith(".json") && !f.startsWith(".")).map((f) => f.slice(0, -5));
  }
}

export function summarize(room: Room) {
  return {
    id: room.id,
    status: room.status,
    item: room.listing.item,
    sprite: room.sprite,
    counterparty: room.counterparty.type === "bot" ? room.counterparty.bot.id : (room.counterparty.display ?? "email"),
    display: room.counterparty.type === "email" ? room.counterparty.display : undefined,
    operator: room.counterparty.type === "email" ? !!room.counterparty.operator : undefined,
    tender: room.tender,
    priceCents: room.priceCents,
    createdAt: room.createdAt,
    turns: room.turns.length,
    lastPriceCents: room.session.state.lastPriceCents,
    commitments: { cSched: room.session.pub.cSched, cLimit: room.session.pub.cLimit },
  };
}

export type { Decision };
