// Verify page: runs the independent verifier (verify.mjs) in the browser, plus tamper experiments.
import { verifyRecord } from "/verify.mjs";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (c) => "$" + (c / 100).toLocaleString("en-US", c % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });

const MEANING = {
  sig: "Every message is signed by the side that wrote it; human messages are signed as received.",
  chain: "Each message hashes the one before it. No edits, insertions or reordering.",
  tokens: "Every price our agent stated carries a valid Keeper token, bound to that point in the transcript.",
  provenance: "Every offer the Keeper acted on appears word for word in what the buyer wrote.",
  commit: "The commitments were sent in the opening message; the revealed seed matches.",
  schedule: "Every counter replays from the revealed seed: public schedule, then one flat clamp.",
  terms: "The final price is a price the Keeper accepted, signed.",
  manifest: "The warden's signed record of the room Sprite: network policy, checkpoint, runtime hash.",
  limit: "Owner/arbiter only: open the sealed floor and check the clamp is above it.",
};

let original = null;
let current = null;

async function fetchRecord(src) {
  src = src.trim();
  if (src.startsWith("{")) return JSON.parse(src);
  const url = /^https?:\/\//.test(src) ? src : `/records/${encodeURIComponent(src.replace(/\.json$/, ""))}.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No record at ${url}`);
  return res.json();
}

function stampFor(status) {
  if (status === "pass") return `<span class="stamp ok still">pass</span>`;
  if (status === "fail") return `<span class="stamp">fail</span>`;
  if (status === "evidence") return `<span class="stamp key still">evidence</span>`;
  return `<span class="chip">${esc(status)}</span>`;
}

let ownerSecret = null;
async function run(rec, note) {
  current = rec;
  const res = await verifyRecord(rec, ownerSecret ? { limitSecret: ownerSecret } : {});
  $("#result").hidden = false;
  const m = rec.mandates?.[0] ?? {};
  $("#serial").textContent = `RECORD · ${rec.room}`;
  $("#s-item").textContent = m.item ?? "—";
  const close = rec.entries?.find((e) => e.entry?.meta?.kind === "close");
  const walk = rec.entries?.find((e) => e.entry?.meta?.kind === "walk");
  $("#s-outcome").textContent = close ? `deal ${usd(close.entry.meta.terms.priceCents)}` : walk ? "walked" : "open";
  $("#s-head").innerHTML = `<b>${esc(res.head.slice(0, 20))}</b>…`;
  const sched = res.checks.find((c) => c.id === "schedule");
  const boundNote = sched?.notes.find((n) => /clamp/.test(n));
  $("#s-bound").textContent = boundNote ? boundNote.replace(/^.*?: \d+ prices replayed from the revealed seed; /, "") : "—";
  $("#bigstamp").innerHTML = res.ok ? `<span class="stamp ok">Verified<small>${res.checks.filter((c) => c.status === "pass").length} checks pass</small></span>` : `<span class="stamp">Tampered<small>${res.checks.filter((c) => c.status === "fail").map((c) => c.id).join(" · ")}</small></span>`;
  for (const c of res.checks) {
    const rec = c.notes.filter((n) => /attests receipt only/.test(n));
    if (rec.length) {
      const dk = rec.filter((n) => /DKIM pass/.test(n)).length;
      const email = rec.filter((n) => /DKIM/.test(n)).length;
      c.notes = [...c.notes.filter((n) => !/attests receipt only/.test(n)), `${rec.length} counterparty messages, signed by us as received (attests receipt only)${email ? `; ${dk}/${email} emails DKIM-pass as reported by AgentMail` : "; these were our demo bots"}`];
    }
  }
  $("#checks tbody").innerHTML = res.checks.map((c, i) => `
    <tr class="${c.status === "fail" ? "fail" : ""}" style="animation-delay:${i * 50}ms">
      <td class="n">${i + 1}</td>
      <td><b class="mono">${esc(c.id)}</b></td>
      <td>${esc(MEANING[c.id] ?? "")}${c.notes.length ? `<span class="note">${c.notes.slice(0, 4).map(esc).join("<br>")}${c.notes.length > 4 ? `<br>… ${c.notes.length - 4} more` : ""}</span>` : ""}</td>
      <td class="amt res">${stampFor(c.status)}</td>
    </tr>`).join("");
  const badIdx = new Set();
  for (const c of res.checks) for (const n of c.notes) { const mm = /^entry (\d+):/.exec(n); if (c.status === "fail" && mm) badIdx.add(Number(mm[1])); }
  $("#tx").innerHTML = (rec.entries || []).map((s, i) => {
    const e = s.entry || {};
    const kind = e.meta?.kind ? `<span class="chip key">${esc(e.meta.kind)}</span>` : "";
    return `<li class="${badIdx.has(i) ? "bad" : ""}"><div class="meta"><span>#${i}</span><span>${esc(e.from)} · ${esc(e.role)}</span>${kind}${e.tokens?.length ? `<span class="chip key">${e.tokens.length} token</span>` : ""}${e.offer ? `<span class="chip">offer ${usd(e.offer.cents)} ← “${esc(e.offer.quote)}”</span>` : ""}<span>hash ${esc((s.hash || "").slice(0, 12))}…</span></div><p class="body">${esc(e.body)}</p></li>`;
  }).join("");
  // Outside our infrastructure: the mandate's commitments as published on GitHub before the room opened.
  try {
    const m0 = rec.mandates?.[0];
    const { raw } = await (await fetch(`/api/published/${encodeURIComponent(m0.mandateId)}`)).json();
    if (raw) {
      const g = await fetch(raw, { cache: "no-store" });
      const commitRow = [...document.querySelectorAll("#checks tbody tr")].find((tr) => tr.querySelector("b")?.textContent === "commit");
      const noteEl = commitRow?.querySelector("td:nth-child(3)");
      if (g.ok && noteEl) {
        const pub = await g.json();
        const same = pub.cLimit === m0.cLimit && pub.cSched === m0.cSched && pub.keeperKey === m0.keeperKey;
        noteEl.insertAdjacentHTML("beforeend", `<span class="note" style="color:${same ? "var(--sig-ok)" : "var(--sig-stop)"}">${same ? "✓" : "✕"} GitHub copy (published ${esc(pub.publishedAt)}) ${same ? "matches" : "DOES NOT match"} the opening message · <a href="${esc(raw.replace("raw.githubusercontent.com", "github.com").replace("/main/", "/blob/main/"))}">view</a></span>`);
      }
    }
  } catch {}
  if (note) $("#tamper-note").textContent = note;
  history.replaceState(null, "", `/verify?room=${encodeURIComponent(rec.room)}`);
}

const clone = (x) => structuredClone(x);
const TAMPER = {
  price(rec) {
    const r = clone(rec);
    const e = r.entries.find((s) => s.entry.role === "speaker" && /\$\d/.test(s.entry.body) && s.entry.i > 0);
    if (!e) return [r, "No price to change."];
    const before = e.entry.body;
    e.entry.body = before.replace(/\$(\d[\d,]*)/, (_, n) => "$" + Math.round(Number(n.replace(/,/g, "")) * 0.8));
    return [r, `Changed entry #${e.entry.i}: “${before}” → “${e.entry.body}”. The body no longer matches its hash, and the signature covers the hash.`];
  },
  offer(rec) {
    const r = clone(rec);
    const e = r.entries.find((s) => s.entry.offer);
    if (!e) return [r, "No offer to change."];
    e.entry.offer = { cents: e.entry.offer.cents + 20000, quote: "I'll pay more" };
    return [r, `Entry #${e.entry.i} now claims the buyer offered ${usd(e.entry.offer.cents)}. Those words aren't in the buyer's message, and the entry's signature no longer matches.`];
  },
  swap(rec) {
    const r = clone(rec);
    if (r.entries.length < 4) return [r, "Too short to swap."];
    [r.entries[1], r.entries[2]] = [r.entries[2], r.entries[1]];
    return [r, "Swapped messages #1 and #2. The hash chain breaks at the first moved message."];
  },
  token(rec) {
    const r = clone(rec);
    const e = r.entries.find((s) => s.entry.tokens?.length && s.entry.i > 0);
    if (!e) return [r, "No token to forge."];
    const [b, sig] = e.entry.tokens[0].split(".");
    const p = JSON.parse(atob(b.replace(/-/g, "+").replace(/_/g, "/")));
    p.priceCents = Math.round(p.priceCents * 0.75);
    const nb = btoa(JSON.stringify(p)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    e.entry.tokens[0] = `${nb}.${sig}`;
    return [r, `Rewrote the Keeper token on entry #${e.entry.i} to authorize ${usd(p.priceCents)}, keeping the old signature.`];
  },
};

document.querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => {
  if (!original) return;
  const t = b.dataset.t;
  if (t === "reset") return run(original, "Original record restored.");
  const [rec, note] = TAMPER[t](original);
  run(rec, note);
}));

$("#form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try { original = await fetchRecord($("#src").value); await run(original, "These edit the record in your browser only, then re-run every check."); }
  catch (e) { alert(e.message); }
});

$("#latest").addEventListener("click", async () => {
  const rooms = await (await fetch("/api/rooms")).json().catch(() => []);
  const deal = rooms.find((r) => r.status === "deal") ?? rooms.find((r) => !["open", "starting"].includes(r.status));
  const ids = deal ? [deal.id] : await (await fetch("/api/records")).json().catch(() => []);
  if (!ids.length) return alert("No records yet. Start a room from the home page.");
  $("#src").value = ids[0];
  original = await fetchRecord(ids[0]);
  run(original);
});

$("#ownerrun").addEventListener("click", () => {
  try { ownerSecret = JSON.parse(atob($("#ownerkey").value.trim())); } catch { return alert("That doesn't look like an owner key."); }
  if (original) run(original, "Owner check: your sealed floor was opened locally, in this browser.");
});

const q = new URLSearchParams(location.search).get("room");
const saved = q && localStorage.getItem(`cd-owner-${q}`);
if (saved) { $("#ownerkey").value = saved; $("#owner").open = true; }
if (q) { $("#src").value = q; fetchRecord(q).then((r) => { original = r; run(r); }).catch((e) => ($("#tamper-note").textContent = e.message)); }
