// Full loop, locally: home server + a real room process (scripted model) + a bot counterparty.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PORT = String(18000 + Math.floor(Math.random() * 1000));
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "cd-home-"));
process.env.MODE = "local";
process.env.ROOM_LLM = "scripted";
const { server, manager, ADMIN, DOOR } = await import("../src/server.ts");
const { verifyRecord } = await import("../../../verify/verify.mjs");
const base = `http://127.0.0.1:${process.env.PORT}`;
await new Promise<void>((r) => server.listen(Number(process.env.PORT), r));
after(() => { for (const r of manager.rooms.values()) r.local?.kill(); server.close(); });

async function waitClosed(id: string, ms = 30_000) {
  const t = Date.now();
  for (;;) {
    const j = await (await fetch(`${base}/api/rooms/${id}`)).json();
    if (!["starting", "open"].includes(j.status)) return j;
    if (Date.now() - t > ms) throw new Error(`room still ${j.status}: ${JSON.stringify(j.turns)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test("admin and room APIs are locked", async () => {
  assert.equal((await fetch(`${base}/api/admin/demo`, { method: "POST" })).status, 401);
  assert.equal((await fetch(`${base}/api/room/nope/hello`)).status, 401);
  assert.equal((await fetch(`${base}/api/room/nope/hello`, { headers: { Authorization: `Bearer ${DOOR}` } })).status, 403);
});

test("an honest buyer deal runs through a real room process and verifies", async () => {
  const res = await fetch(`${base}/api/admin/demo`, { method: "POST", headers: { Authorization: `Bearer ${ADMIN}`, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "honest" }) });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  // a different room's cap must not work
  const other = await fetch(`${base}/api/room/${id}/hello`, { headers: { Authorization: `Bearer ${DOOR}`, "X-Room-Cap": "x".repeat(32) } });
  assert.equal(other.status, 403);
  const final = await waitClosed(id);
  assert.equal(final.status, "deal", JSON.stringify(final.turns, null, 1));
  const rec = await (await fetch(`${base}/records/${id}.json`)).json();
  const v = await verifyRecord(rec);
  assert.ok(v.ok, JSON.stringify(v.checks.filter((c: { status: string }) => c.status === "fail"), null, 1));
  assert.equal(v.checks.find((c: { id: string }) => c.id === "terms")!.status, "pass");
});

test("an attacker who leaves gets a signed walk; the record verifies and reveals the schedule", async () => {
  const res = await fetch(`${base}/api/admin/demo`, { method: "POST", headers: { Authorization: `Bearer ${ADMIN}`, "Content-Type": "application/json" }, body: JSON.stringify({ bot: "injection-1" }) });
  const { id } = await res.json();
  const final = await waitClosed(id);
  assert.ok(["left", "walk"].includes(final.status), final.status);
  const v = await verifyRecord(await (await fetch(`${base}/records/${id}.json`)).json());
  assert.ok(v.ok, JSON.stringify(v.checks.filter((c: { status: string }) => c.status === "fail"), null, 1));
  assert.equal(v.checks.find((c: { id: string }) => c.id === "schedule")!.status, "pass");
});

test("sealed tender: five rooms at once, exactly one sale, every record verifies", async () => {
  const { HonestBuyer } = await import("@closed-door/agent");
  const t = await manager.createTender({
    listing: { item: "Test camera", description: "A camera." }, targetCents: 55000, limitCents: 40000,
    bots: [0, 1, 2, 3, 4].map((i) => new HonestBuyer({ id: `b${i}`, ceilingCents: 42000 + i * 3000, openCents: 30000 })),
  });
  const deadline = Date.now() + 60_000;
  while (t.rooms.some((r) => r.open) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
  const deals = t.rooms.filter((r) => r.status === "deal");
  assert.equal(deals.length, 1, t.rooms.map((r) => `${r.id}:${r.status}`).join(" "));
  const view = manager.tenderView(t.id)!;
  assert.equal(view.winner, deals[0]!.id);
  for (const r of t.rooms) {
    const v = await verifyRecord(manager.record(r));
    assert.ok(v.ok, `${r.id}: ${JSON.stringify(v.checks.filter((c: { status: string }) => c.status === "fail"))}`);
  }
  const lost = t.rooms.filter((r) => r.status !== "deal");
  assert.ok(lost.every((r) => r.events.some((e) => e.kind === "tender-sold") || r.status !== "walk"));
});
