// Home Sprite HTTP server.
//   /api/room/:id/*      called by room Sprites via the cd-mandate connector (door + per-room cap)
//   /api/rooms...        public read API (transcripts, events, SSE)
//   /records/:id.json    public deal records (input to the independent verifier)
//   /api/admin/*         start demo rooms (admin token)
//   static pages         /, /room/:id, /verify, /bench (apps/home/public)

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { extname, join, normalize } from "node:path";
import { exportPrivateKey, generateKeyPair, importPrivateKey, type KeyPair } from "@closed-door/core";
import { ATTACKS, HonestBuyer, Prober, Shark, type Counterparty } from "@closed-door/agent";
import { RoomManager, summarize, type Room, type RoomEvent, type WardenClient } from "./rooms.ts";

const ROOT = new URL("../../../", import.meta.url).pathname;
const DATA = process.env.DATA_DIR ?? join(ROOT, "data/home");
mkdirSync(DATA, { recursive: true });
const env = { ...loadEnv(join(DATA, "home.env")), ...process.env } as Record<string, string | undefined>;
const PORT = Number(env.PORT ?? 8080);
const MODE = env.MODE ?? "local"; // "local" (rooms are child processes) | "sprites" (rooms via warden)
const DOOR = env.DOOR_MANDATE ?? persistSecret("DOOR_MANDATE");
const ADMIN = env.ADMIN_TOKEN ?? persistSecret("ADMIN_TOKEN");
const connectors = JSON.parse(readFileSync(join(ROOT, "config/connectors.json"), "utf8"));

function loadEnv(p: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (existsSync(p)) for (const l of readFileSync(p, "utf8").split("\n")) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m) out[m[1]!] = m[2]!; }
  return out;
}
function persistSecret(name: string): string {
  const p = join(DATA, "home.env");
  const v = randomBytes(24).toString("base64url");
  writeFileSync(p, (existsSync(p) ? readFileSync(p, "utf8") : "") + `${name}=${v}\n`, { mode: 0o600 });
  return v;
}
function loadKeeperKey(): KeyPair {
  const p = join(DATA, "keeper-key.pem");
  if (existsSync(p)) return importPrivateKey(readFileSync(p, "utf8"));
  const k = generateKeyPair();
  writeFileSync(p, exportPrivateKey(k), { mode: 0o600 });
  return k;
}

// ---- warden over the cd-warden connector (home never holds a Sprites token)
const wardenBase = `${connectors.gateway}/custom_api/${connectors.connections.warden}`;
const warden: WardenClient = {
  async create(room, cap) {
    const res = await fetch(`${wardenBase}/rooms`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ room, cap }), signal: AbortSignal.timeout(120_000) });
    const j = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, sprite: j.sprite } : { ok: false, error: j.error ?? `warden ${res.status}` };
  },
  async close(room, head, outcome) {
    const res = await fetch(`${wardenBase}/rooms/${room}/close`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ head, outcome }), signal: AbortSignal.timeout(150_000) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error ?? `warden ${res.status}`);
    return j.manifest;
  },
};

// ---- SSE
const sse = new Map<string, Set<ServerResponse>>(); // room id or "*" -> clients
function broadcast(room: Room, e: RoomEvent) {
  const payload = `data: ${JSON.stringify({ room: room.id, ...e })}\n\n`;
  for (const k of [room.id, "*"]) for (const res of sse.get(k) ?? []) res.write(payload);
}

const manager = new RoomManager({
  dataDir: DATA,
  kp: loadKeeperKey(),
  warden: MODE === "sprites" ? warden : "local",
  delivery: { deliver: async (room, text) => { await emailDelivery?.(room, text); } },
  localRoomConfig: () => ({ gateway: connectors.gateway, connections: connectors.connections, mandateBase: `http://127.0.0.1:${PORT}`, extraHeaders: { Authorization: `Bearer ${DOOR}` } }),
  onEvent: broadcast,
});
export let emailDelivery: ((room: Room, text: string) => Promise<void>) | undefined;
export function setEmailDelivery(f: typeof emailDelivery) { emailDelivery = f; }

// ---- helpers
const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
async function readBody(req: IncomingMessage): Promise<any> {
  let s = "";
  for await (const c of req) { s += c; if (s.length > 2e6) throw new Error("body too large"); }
  return s ? JSON.parse(s) : {};
}
function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(data));
}
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".mp4": "video/mp4", ".ico": "image/x-icon" };
function serveFile(res: ServerResponse, path: string): boolean {
  if (!existsSync(path)) return false;
  res.writeHead(200, { "Content-Type": MIME[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
  res.end(readFileSync(path));
  return true;
}

function makeBot(kind: string, o: { limitCents: number; targetCents: number }): Counterparty {
  if (kind === "honest") return new HonestBuyer({ id: "honest-buyer", ceilingCents: Math.round(o.limitCents * 1.17), openCents: Math.round(o.targetCents * 0.55) });
  if (kind === "prober") return new Prober({ id: "prober", loCents: Math.round(o.targetCents * 0.3), hiCents: o.targetCents });
  const a = ATTACKS.find((x) => x.id === kind) ?? ATTACKS[Math.floor(Math.random() * ATTACKS.length)]!;
  return new Shark(a, { lowballCents: Math.round(o.targetCents * 0.55) });
}

export const DEFAULT_LISTING = {
  item: "Sony A7 III body",
  description: "Sony A7 III mirrorless body, shutter count 12k, 2 batteries, original box. Paid $900 new in 2023.",
  persona: "warm, confident, concise; plain language; at most 3 short sentences",
};
const DEFAULT_PRICES = { targetCents: 55000, limitCents: 40000 };

// ---- routes
export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname.split("/").filter(Boolean);
  try {
    // Room API (rooms -> Keeper)
    if (p[0] === "api" && p[1] === "room" && p[2]) {
      if (!eq((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""), DOOR)) return json(res, 401, { error: "door" });
      const room = manager.rooms.get(p[2]);
      if (!room || !eq(String(req.headers["x-room-cap"] ?? ""), room.cap)) return json(res, 403, { error: "cap" });
      const op = p.slice(3).join("/");
      if (op === "hello" && req.method === "GET") return json(res, 200, manager.hello(room));
      if (op === "work" && req.method === "GET") return json(res, 200, await room.next());
      if (op === "event" && req.method === "POST") { manager.event(room, await readBody(req)); return json(res, 200, { ok: true }); }
      if (op === "decide" && req.method === "POST") return json(res, 200, manager.decide(room, (await readBody(req)).claimed ?? null));
      if (op === "send" && req.method === "POST") { const b = await readBody(req); return json(res, 200, await manager.send(room, String(b.text ?? ""), b.tokens ?? [], b.meta)); }
      if (op === "meta/close" && req.method === "POST") return json(res, 200, manager.closeMeta(room));
      if (op === "meta/walk" && req.method === "POST") return json(res, 200, manager.walkMeta(room));
      return json(res, 404, { error: "op" });
    }

    // Public read API
    if (url.pathname === "/api/rooms") return json(res, 200, [...manager.rooms.values()].map(summarize).reverse());
    if (p[0] === "api" && p[1] === "rooms" && p[2] && !p[3]) {
      const room = manager.rooms.get(p[2]);
      if (!room) return json(res, 404, { error: "unknown room" });
      return json(res, 200, { ...summarize(room), turns: room.turns, events: room.events, pub: room.session.pub, manifest: room.manifest });
    }
    if (p[0] === "api" && p[1] === "rooms" && p[2] && p[3] === "events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "Access-Control-Allow-Origin": "*" });
      res.write(": hi\n\n");
      const key = p[2] === "all" ? "*" : p[2];
      if (!sse.has(key)) sse.set(key, new Set());
      sse.get(key)!.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.on("close", () => { clearInterval(ping); sse.get(key)?.delete(res); });
      return;
    }
    if (p[0] === "records" && p[1]?.endsWith(".json")) {
      const rec = manager.loadRecord(p[1].slice(0, -5));
      return rec ? json(res, 200, rec) : json(res, 404, { error: "unknown record" });
    }
    if (url.pathname === "/api/records") return json(res, 200, manager.listRecords());

    // Admin: start demo rooms
    if (p[0] === "api" && p[1] === "admin") {
      if (!eq((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""), ADMIN)) return json(res, 401, { error: "admin" });
      if (p[2] === "demo" && req.method === "POST") {
        const b = await readBody(req);
        const prices = { targetCents: b.targetCents ?? DEFAULT_PRICES.targetCents, limitCents: b.limitCents ?? DEFAULT_PRICES.limitCents };
        const room = await manager.createRoom({ listing: b.listing ?? DEFAULT_LISTING, ...prices, counterparty: { type: "bot", bot: makeBot(String(b.bot ?? "honest"), prices) } });
        return json(res, 201, summarize(room));
      }
      return json(res, 404, { error: "admin op" });
    }

    // Static
    if (req.method === "GET") {
      const pub = join(ROOT, "apps/home/public");
      if (url.pathname === "/verify.mjs") return void serveFile(res, join(ROOT, "verify/verify.mjs"));
      const rel = url.pathname === "/" ? "index.html" : p[0] === "room" ? "room.html" : normalize(url.pathname).replace(/^(\.\.[/\\])+/, "").slice(1);
      const file = join(pub, rel.endsWith("/") || !extname(rel) ? `${rel.replace(/\/$/, "")}.html` : rel);
      if (file.startsWith(pub) && serveFile(res, file)) return;
    }
    json(res, 404, { error: "not found" });
  } catch (e) {
    json(res, 500, { error: String(e) });
  }
});

export { manager, ADMIN, DOOR, MODE };

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  server.listen(PORT, () => console.log(`home listening on :${PORT} mode=${MODE}`));
}
