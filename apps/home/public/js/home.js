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

$("#try")?.addEventListener("click", async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  btn.textContent = "Booting a Sprite…";
  try {
    const res = await fetch("/api/try", { method: "POST" });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || "busy");
    location.href = `/room/${j.id}`;
  } catch (e) {
    btn.disabled = false;
    btn.innerHTML = `Watch a live room <span aria-hidden="true">→</span>`;
    $("#try-note").textContent = `${e.message}. Try again in a moment, or open a recent room below.`;
  }
});

$("#tender")?.addEventListener("click", async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  btn.textContent = "Booting 5 Sprites…";
  try {
    const res = await fetch("/api/try/tender", { method: "POST" });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || "busy");
    location.href = `/tender/${j.id}`;
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Run a 5-Sprite tender";
    $("#try-note").textContent = `${e.message}.`;
  }
});

stats();
recent();
setInterval(stats, 8000);
