import { showLoader } from "/js/loader.js";
// Landing: live numbers, recent rooms, and "watch a live room".
const $ = (s, el = document) => el.querySelector(s);
const usd = (c) => (c == null ? "–" : "$" + (c / 100).toLocaleString("en-US", c % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 }));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function stats() {
  try {
    const s = await (await fetch("/api/stats")).json();
    for (const [k, v] of Object.entries(s)) {
      const el = document.querySelector(`[data-stat="${k}"]`);
      if (el) el.textContent = Number(v).toLocaleString("en-US");
    }
  } catch {}
}

async function recent() {
  const tbody = $("#recent tbody");
  if (!tbody) return;
  try {
    const rooms = await (await fetch("/api/rooms")).json();
    if (!rooms.length) { tbody.innerHTML = `<tr><td class="n">–</td><td colspan="3" class="muted">No rooms yet. Start one above.</td></tr>`; return; }
    tbody.innerHTML = rooms.slice(0, 7).map((r, i) => `
      <tr class="register-row line-in" style="animation-delay:${i * 60}ms">
        <td class="n">${i + 1}</td>
        <td><a href="/room/${esc(r.id)}">${esc(r.id)}</a><span class="note">${esc(r.sprite ?? "")}</span></td>
        <td>${esc(r.counterparty)}</td>
        <td class="amt outcome-${esc(r.status)}">${r.status === "deal" ? usd(r.priceCents) : esc(r.status)}</td>
      </tr>`).join("");
  } catch { tbody.innerHTML = `<tr><td class="n">–</td><td colspan="3" class="muted">Couldn't load rooms.</td></tr>`; }
}

const ROOM_STEPS = [
  "Sealing the mandate (floor committed, never sent)",
  "Publishing the commitments to GitHub",
  "Asking the warden for a fresh Sprite",
  "Locking its network to api.sprites.dev",
  "Installing the negotiator, no floor, no keys",
  "Starting the room",
];

$("#try")?.addEventListener("click", async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  const loader = showLoader({ title: "Booting a disposable Sprite", steps: ROOM_STEPS, sub: "A real computer is being created just for this negotiation. About 5–10 seconds." });
  try {
    const res = await fetch("/api/try", { method: "POST" });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || "busy");
    loader.done("Stepping inside…");
    setTimeout(() => (location.href = `/room/${j.id}`), 450);
  } catch (e) {
    loader.fail();
    btn.disabled = false;
    $("#try-note").textContent = `${e.message}. Try again in a moment, or open a recent room below.`;
  }
});

$("#tender")?.addEventListener("click", async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  const loader = showLoader({
    title: "Booting 5 Sprites at once",
    steps: ["Sealing one mandate for all five rooms", "Publishing the commitments to GitHub", "Asking the warden for five fresh Sprites", "Locking each network to api.sprites.dev", "Seating five buyer agents, one per room", "Starting the tender"],
    sub: "Five separate computers, one sealed floor. About 10–15 seconds.",
  });
  try {
    const res = await fetch("/api/try/tender", { method: "POST" });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || "busy");
    loader.done("Opening the tender…");
    setTimeout(() => (location.href = `/tender/${j.id}`), 450);
  } catch (e) {
    loader.fail();
    btn.disabled = false;
    $("#try-note").textContent = `${e.message}.`;
  }
});

stats();
recent();
setInterval(stats, 8000);
