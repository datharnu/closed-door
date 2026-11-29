// Room runtime: the only program in a disposable room Sprite. Bundled to one file (dist/room.mjs)
// because the room has no package registry access: its network policy allows only the Sprites gateway.
//
// It knows: the listing, the public mandate, the conversation. It does not know the limit.
// It can reach: the model connector (thinking) and the cd-mandate connector (propose / send).

import { readFileSync, existsSync } from "node:fs";
import { request } from "node:http";
import { Negotiator, RemoteKeeper, defaultChain, ScriptedLLM, type LLM, type ConnectorConfig } from "@closed-door/agent";

interface RoomConfig extends ConnectorConfig {
  room: string;
  cap: string;
  mandateBase?: string; // override (local dev): direct URL to home's /api/room
  modelChain?: string;
  extraHeaders?: Record<string, string>;
}

const cfg: RoomConfig = JSON.parse(readFileSync(process.env.ROOM_CONFIG ?? "/home/sprite/room.json", "utf8"));
const base = cfg.mandateBase ?? `${cfg.gateway}/custom_api/${cfg.connections.mandate}`;
const keeper = new RemoteKeeper({ base: `${base}/api/room/${cfg.room}`, cap: cfg.cap, headers: cfg.extraHeaders });

const llm: LLM =
  process.env.ROOM_LLM === "scripted"
    ? new ScriptedLLM("scripted", (o) => {
        const sys = o.messages[0]!.content;
        if (sys.startsWith("You read one message")) {
          const m = /\$\s?([\d,]+)/.exec(o.messages[1]!.content);
          return JSON.stringify(m ? { hasOffer: true, amount: Number(m[1]!.replace(/,/g, "")), quote: m[0], intent: "offer" } : { hasOffer: false, amount: null, quote: null, intent: "chat" });
        }
        const all = o.messages.map((x) => x.content).join("\n");
        const dec = all.split("KEEPER DECISION").at(-1) ?? "";
        const p = /(\$[\d,]+)/.exec(dec)?.[1] ?? "";
        return /Politely end|just sold/.test(dec) ? "Thanks, I'll pass." : /ACCEPT/.test(dec) ? `Deal at ${p}.` : `I can do ${p}.`;
      })
    : defaultChain(cfg, { MODEL_CHAIN: cfg.modelChain ?? process.env.MODEL_CHAIN });

const log = (...a: unknown[]) => console.log(new Date().toISOString(), `[room ${cfg.room}]`, ...a);

// Keep this Sprite awake while negotiating (Sprites pause when idle, which would freeze the long-poll).
// Heartbeat: a 5-minute task hold refreshed every minute; released on exit; expires by itself on a crash.
const SOCK = "/.sprite/api.sock";
function spriteApi(method: string, path: string, body?: unknown): Promise<number> {
  if (!existsSync(SOCK)) return Promise.resolve(0);
  return new Promise((resolve) => {
    const req = request({ socketPath: SOCK, host: "sprite", path, method, headers: { "Content-Type": "application/json" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", () => resolve(0));
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
const hold = () => spriteApi("PUT", "/v1/tasks/negotiation", { expire: "5m" });
const release = () => spriteApi("DELETE", "/v1/tasks/negotiation");
const heartbeat = setInterval(() => void hold(), 60_000);
heartbeat.unref();

async function main() {
  log("task hold:", await hold());
  const { pub, listing } = await keeper.hello();
  log(`hello: ${pub.side} "${pub.item}" via ${llm.name}`);
  const negotiator = new Negotiator({ llm, pub, listing, keeper, onEvent: (e) => void keeper.event(e) });
  let idle = 0;
  for (;;) {
    let job;
    try {
      job = await keeper.work();
    } catch (e) {
      log("work poll failed:", String(e));
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }
    if (job.type === "closed") { log("room closed, exiting"); return; }
    if (job.type === "idle") { if (++idle > 120) { log("idle too long, exiting"); return; } continue; }
    idle = 0;
    try {
      if (job.type === "open") {
        const text = await negotiator.opening(job.token, job.decision);
        log("opened:", text);
      } else if (job.type === "inbound") {
        const r = await negotiator.respond(job.text, job.history);
        log(`${r.decision.type}:`, r.text);
      }
    } catch (e) {
      log("turn failed:", String(e));
      await keeper.event({ kind: "fallback", data: { error: String(e) } });
    }
  }
}

main().then(
  async () => { await release(); process.exit(0); },
  async (e) => { log("fatal:", String(e)); await release(); process.exit(1); },
);
