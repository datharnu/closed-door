// The warden: the ONLY holder of a Sprites API token, and that token is restricted to
// Sprites named cd-room*. Home reaches the warden through a Custom API connector, so the
// home Sprite never holds any Sprites credential.
//
//   POST /rooms               {room}          -> create cd-room-<room>, install the runtime, lock egress, start
//   POST /rooms/:room/close   {head, outcome} -> checkpoint, sign the manifest, retain (or destroy)
//   DELETE /rooms/:room                       -> destroy now
//   GET  /rooms                               -> rooms the warden knows about
//   GET  /key                                 -> warden public key (manifests are signed with it)
//   GET  /health
//
// Every request except /key and /health must carry the door secret (the connector injects it).

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { canonicalJson, exportPrivateKey, generateKeyPair, importPrivateKey, signBytes, utf8, type KeyPair } from "@closed-door/core";
import { SpritesApi } from "./sprites.ts";

const HOME = process.env.WARDEN_HOME ?? "/home/sprite/warden";
mkdirSync(HOME, { recursive: true });
const env = loadEnv(`${HOME}/warden.env`);
const ROOM_TOKEN = need("ROOM_TOKEN");
const DOOR = need("DOOR");
const ROOM_CONFIG = JSON.parse(need("ROOM_CONFIG")) as Record<string, unknown>; // gateway + connector ids for rooms
const BUNDLE_PATH = env.ROOM_BUNDLE ?? new URL("../../../dist/room.mjs", import.meta.url).pathname;
const RETAIN = Number(env.RETAIN_CLOSED ?? 3); // closed rooms kept (cold, free) so their checkpoints stay inspectable
const OPEN_TTL_MS = Number(env.OPEN_TTL_MIN ?? 90) * 60_000; // home closes quiet email rooms after 20 min
const PORT = Number(env.PORT ?? 8080);

const api = new SpritesApi(ROOM_TOKEN);
const kp: KeyPair = loadKey();

// Rooms may reach only the Sprites gateway (for their two connectors). Nothing else resolves.
const ROOM_POLICY = [{ domain: "api.sprites.dev", action: "allow" }];

interface RoomRec {
  room: string;
  sprite: string;
  status: "creating" | "open" | "closed" | "destroyed" | "failed";
  createdAt: string;
  closedAt?: string;
  bundleSha256: string;
  policyAtCreate?: unknown;
  manifest?: { body: Record<string, unknown>; sig: string; wardenKey: string };
  error?: string;
}
const statePath = `${HOME}/state.json`;
const rooms = new Map<string, RoomRec>(existsSync(statePath) ? Object.entries(JSON.parse(readFileSync(statePath, "utf8"))) : []);
const save = () => writeFileSync(statePath, JSON.stringify(Object.fromEntries(rooms), null, 1));

function loadEnv(path: string): Record<string, string> {
  const out: Record<string, string> = { ...(process.env as Record<string, string>) };
  if (existsSync(path)) {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (m) out[m[1]!] = m[2]!;
    }
  }
  return out;
}
function need(k: string): string {
  const v = env[k];
  if (!v) throw new Error(`warden: missing ${k}`);
  return v;
}
function loadKey(): KeyPair {
  const p = `${HOME}/warden-key.pem`;
  if (existsSync(p)) return importPrivateKey(readFileSync(p, "utf8"));
  const k = generateKeyPair();
  writeFileSync(p, exportPrivateKey(k), { mode: 0o600 });
  return k;
}

const roomName = (room: string) => `cd-room-${room}`;
const validRoom = (r: unknown): r is string => typeof r === "string" && /^[a-z0-9-]{3,40}$/.test(r);

async function createRoom(room: string, cap: string): Promise<RoomRec> {
  const sprite = roomName(room);
  const bundle = readFileSync(BUNDLE_PATH);
  const rec: RoomRec = { room, sprite, status: "creating", createdAt: new Date().toISOString(), bundleSha256: createHash("sha256").update(bundle).digest("hex") };
  rooms.set(room, rec);
  save();
  try {
    await api.create(sprite);
    // Install the runtime and the room's own config (incl. its capability token) BEFORE locking egress.
    await api.writeFile(sprite, "/home/sprite/room.mjs", new Uint8Array(bundle));
    await api.writeFile(sprite, "/home/sprite/room.json", JSON.stringify({ ...ROOM_CONFIG, room, cap }), "0600");
    await api.setNetworkPolicy(sprite, ROOM_POLICY);
    rec.policyAtCreate = await api.getNetworkPolicy(sprite).catch((e) => ({ error: String(e) }));
    await api.putService(sprite, "negotiator", { cmd: "node", args: ["/home/sprite/room.mjs"], dir: "/home/sprite" }); // also starts it
    rec.status = "open";
  } catch (e) {
    rec.status = "failed";
    rec.error = String(e);
    await api.destroy(sprite).catch(() => {});
  }
  save();
  return rec;
}

async function closeRoom(room: string, head: string, outcome: string): Promise<RoomRec> {
  const rec = rooms.get(room);
  if (!rec) throw new Error("unknown room");
  if (rec.manifest) return rec;
  const policyAtClose = await api.getNetworkPolicy(rec.sprite).catch((e) => ({ error: String(e) }));
  const cp = await api.checkpoint(rec.sprite, `closed-door room ${room} outcome=${outcome} head=${head.slice(0, 16)}`).catch((e) => ({ id: null, log: [String(e)] }));
  rec.closedAt = new Date().toISOString();
  const body = {
    v: 1,
    kind: "cd/room-manifest",
    room,
    sprite: rec.sprite,
    outcome,
    transcriptHead: head,
    checkpointId: cp.id ?? "unavailable",
    runtimeSha256: rec.bundleSha256,
    networkPolicy: { atCreate: rec.policyAtCreate ?? null, atClose: policyAtClose },
    connectors: ROOM_CONFIG.connectorsGranted ?? [],
    createdAt: rec.createdAt,
    closedAt: rec.closedAt,
    retention: `kept cold for inspection; the newest ${RETAIN} closed rooms are retained`,
    wardenKey: kp.publicKey,
  };
  rec.manifest = { body, sig: signBytes(kp, utf8(canonicalJson(body))), wardenKey: kp.publicKey };
  rec.status = "closed";
  save();
  void enforceRetention();
  return rec;
}

async function enforceRetention(): Promise<void> {
  const closed = [...rooms.values()].filter((r) => r.status === "closed").sort((a, b) => (a.closedAt! < b.closedAt! ? 1 : -1));
  for (const r of closed.slice(RETAIN)) {
    await api.destroy(r.sprite).catch(() => {});
    r.status = "destroyed";
  }
  const now = Date.now();
  for (const r of rooms.values()) {
    if ((r.status === "open" || r.status === "creating") && now - Date.parse(r.createdAt) > OPEN_TTL_MS) {
      await api.destroy(r.sprite).catch(() => {});
      r.status = "destroyed";
      r.error = "expired while open";
    }
  }
  save();
}
setInterval(() => void enforceRetention().catch(() => {}), 60_000).unref();

// Stay awake: a paused warden answered a room-close with a gateway 502 while waking.
// Same heartbeat as home: a 5-minute task hold refreshed every minute (expires on its own if we crash).
function holdAwake() {
  if (!existsSync("/.sprite/api.sock")) return;
  const r = httpRequest({ socketPath: "/.sprite/api.sock", host: "sprite", path: "/v1/tasks/warden", method: "PUT", headers: { "Content-Type": "application/json" } }, (res) => res.resume());
  r.on("error", () => {});
  r.end(JSON.stringify({ expire: "5m" }));
}
holdAwake();
setInterval(holdAwake, 60_000).unref();

// ---- HTTP

function authorized(req: IncomingMessage): boolean {
  const h = req.headers.authorization ?? "";
  const got = Buffer.from(h.replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(DOOR);
  return got.length === want.length && timingSafeEqual(got, want);
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let s = "";
  for await (const c of req) { s += c; if (s.length > 1e6) throw new Error("body too large"); }
  return s ? JSON.parse(s) : {};
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

const publicRec = (r: RoomRec) => ({ room: r.room, sprite: r.sprite, status: r.status, createdAt: r.createdAt, closedAt: r.closedAt, error: r.error, manifest: r.manifest });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x");
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/health") return send(res, 200, { ok: true, rooms: rooms.size });
    if (url.pathname === "/key") return send(res, 200, { wardenKey: kp.publicKey, roomPolicy: ROOM_POLICY });
    if (!authorized(req)) return send(res, 401, { error: "unauthorized" });

    if (req.method === "GET" && url.pathname === "/rooms") return send(res, 200, [...rooms.values()].map(publicRec));
    if (req.method === "POST" && url.pathname === "/rooms") {
      const b = await body(req);
      if (!validRoom(b.room) || typeof b.cap !== "string" || b.cap.length < 32) return send(res, 400, { error: "room and cap required" });
      const existing = rooms.get(b.room);
      if (existing) return send(res, existing.status === "open" ? 200 : 409, existing.status === "open" ? publicRec(existing) : { error: `room is ${existing.status}` }); // idempotent retries
      const rec = await createRoom(b.room, b.cap);
      return send(res, rec.status === "open" ? 201 : 502, publicRec(rec));
    }
    if (parts[0] === "rooms" && validRoom(parts[1])) {
      if (req.method === "POST" && parts[2] === "close") {
        const b = await body(req);
        const rec = await closeRoom(parts[1], String(b.head ?? ""), String(b.outcome ?? "unknown"));
        return send(res, 200, publicRec(rec));
      }
      if (req.method === "DELETE") {
        const rec = rooms.get(parts[1]);
        await api.destroy(roomName(parts[1])).catch(() => {});
        if (rec) { rec.status = "destroyed"; save(); }
        return send(res, 200, { ok: true });
      }
      if (req.method === "GET") {
        const rec = rooms.get(parts[1]);
        return rec ? send(res, 200, publicRec(rec)) : send(res, 404, { error: "unknown room" });
      }
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 500, { error: String(e) });
  }
}).listen(PORT, () => console.log(`warden listening on ${PORT}, key ${kp.publicKey}`));
