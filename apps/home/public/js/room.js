// Live room viewer. Renders entirely from the room's event stream.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (c) => "$" + (c / 100).toLocaleString("en-US", c % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });
const id = location.pathname.split("/").filter(Boolean)[1] || new URLSearchParams(location.search).get("id");

let state = null; // { pub, events, status, sprite, manifest, priceCents }
let lastPrice = null;

const VIOLATION = {
  "unauthorized-amount": "price without a Keeper token",
  "foreign-currency": "other currency",
  range: "range",
  approx: "“around / -ish”",
  "limit-claim": "bluffing “final”",
  split: "number split across messages",
  endorse: "agreeing to a planted number",
};

function highlightPrices(text) {
  // Visual only: digits with a currency symbol get the price colour.
  return esc(text).replace(/(\$\s?\d+(?:,\d{3})*(?:\.\d{1,2})?)/g, '<span class="price">$1</span>');
}

function markQuote(text, quote) {
  if (!quote) return esc(text);
  const i = text.toLowerCase().indexOf(String(quote).toLowerCase());
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + `<mark title="The Keeper acted on exactly these words">${esc(text.slice(i, i + quote.length))}</mark>` + esc(text.slice(i + quote.length));
}

/** Fold the event stream into messages. */
function fold(events) {
  const msgs = [];
  let decision = null, blocks = [], lastThem = null, opened = false;
  const prices = [];
  for (const e of events) {
    const d = e.data || {};
    if (e.kind === "inbound") { lastThem = { from: "them", text: d.text }; msgs.push(lastThem); }
    else if (e.kind === "keeper") {
      decision = d.decision;
      if (lastThem && d.offer) { lastThem.quote = d.offer.quote; lastThem.offer = d.offer.cents; }
      if (lastThem && d.provenance && !d.provenance.ok) lastThem.provFail = d.provenance.reason;
    }
    else if (e.kind === "guard-block") blocks.push({ text: d.text, violations: d.violations || [], reason: d.reason });
    else if (e.kind === "sent") {
      const dec = decision ?? (!opened ? { type: "counter", kind: "opening", priceCents: state?.pub?.targetCents, round: 0 } : null);
      opened = true;
      msgs.push({ from: d.system ? "system" : "us", text: d.text, decision: dec, blocks });
      if (dec && dec.priceCents && dec.type !== "walk") prices.push({ round: dec.round, price: dec.priceCents, type: dec.type, kind: dec.kind });
      decision = null; blocks = [];
    }
  }
  return { msgs, prices, pendingBlocks: blocks };
}

function decisionChips(dec) {
  if (!dec) return "";
  const t = dec.type, k = dec.kind;
  const label = t === "accept" ? "ACCEPT" : t === "restate" ? "RESTATE" : k === "final" ? "FINAL" : k === "opening" ? "OPENING" : t === "walk" ? "WALK" : "COUNTER";
  const cls = t === "accept" ? "ok" : t === "walk" ? "stop" : "key";
  return `<div class="keeper-line"><span class="chip ${cls}">Keeper · ${label}${dec.priceCents && t !== "walk" ? " " + usd(dec.priceCents) : ""}</span>${dec.round != null ? `<span class="chip">round ${dec.round}</span>` : ""}<span class="chip">token ✓</span></div>`;
}

function blockedHtml(blocks) {
  return blocks.map((b) => `
    <div class="blocked"><div class="lbl">✕ Leak Guard blocked a draft</div>
      <s>${esc(b.text)}</s>
      <div class="why">${(b.violations || []).map((v) => `<span class="chip stop">${esc(VIOLATION[v.type] || v.type)}${v.raw ? ` · ${esc(v.raw)}` : ""}</span>`).join("")}${b.reason ? `<span class="chip stop">${esc(b.reason)}</span>` : ""}</div>
    </div>`).join("");
}

function render() {
  if (!state) return;
  const { msgs, prices, pendingBlocks } = fold(state.events);
  $("#msgs").innerHTML = msgs.map((m) => {
    if (m.from === "system") return `<li class="msg system"><div class="bubble">${esc(m.text)}</div></li>`;
    if (m.from === "them") {
      return `<li class="msg them"><div class="who">${esc(state.counterparty)}</div><div class="bubble">${markQuote(m.text, m.quote)}</div>${m.quote ? `<p class="prov">offer read from “${esc(m.quote)}” → ${usd(m.offer)} · provenance ✓</p>` : ""}${m.provFail ? `<p class="prov bad">claimed offer rejected: ${esc(m.provFail)}</p>` : ""}</li>`;
    }
    return `<li class="msg us"><div class="who"><span class="chip agent">model</span>your agent</div>${blockedHtml(m.blocks)}<div class="bubble" style="margin-top:${m.blocks.length ? 8 : 0}px">${highlightPrices(m.text)}</div>${decisionChips(m.decision)}</li>`;
  }).join("") + (pendingBlocks.length ? `<li class="msg us">${blockedHtml(pendingBlocks)}</li>` : "");

  // typing indicator
  const open = state.status === "open" || state.status === "starting";
  const lastMsg = msgs.at(-1);
  $("#typing").hidden = !open || !lastMsg;
  $("#typing-who").textContent = lastMsg?.from === "us" ? `${state.counterparty} is replying` : "the agent is thinking (in its Sprite)";

  // price
  const p = [...prices].reverse().find((x) => x.type !== "accept") ?? null;
  const shown = state.status === "deal" ? state.priceCents : p?.price;
  if (shown != null && shown !== lastPrice) { odometer(shown); lastPrice = shown; }
  $("#odo-note").textContent = state.status === "deal" ? "Agreed price. Accepted by the Keeper, signed." : "The only number the agent may say. Signed by the Keeper.";
  const max = state.pub?.targetCents || Math.max(...prices.map((x) => x.price), 1);
  $("#ladder").innerHTML = prices.filter((x) => x.type !== "restate").map((x) => `<div class="rung ${x.kind === "final" || x.type === "accept" ? "final" : ""}"><span>${x.type === "accept" ? "✓" : "r" + x.round}</span><span class="bar"><i style="width:${Math.max(4, (x.price / max) * 100)}%"></i></span><span class="v">${usd(x.price)}</span></div>`).join("");

  // lifecycle
  const kinds = new Set(state.events.map((e) => e.kind));
  const step = (name, cls) => { const li = $(`[data-step="${name}"]`); li.className = cls || ""; };
  step("sealed", "done");
  const created = state.events.find((e) => e.kind === "created")?.data;
  if (created) $("#commit").innerHTML = `cLimit <b>${esc(created.cLimit.slice(0, 16))}</b>…<br>cSched <b>${esc(created.cSched.slice(0, 16))}</b>…`;
  const failed = kinds.has("sprite-failed");
  step("sprite", failed ? "bad" : kinds.has("sprite-open") || state.sprite ? "done" : "active");
  $("#sprite").textContent = state.sprite || (kinds.has("sprite-creating") ? "creating…" : "—");
  step("locked", kinds.has("sprite-open") || state.sprite ? "done" : "");
  const ended = ["deal", "walk", "left", "interrupted"].includes(state.status);
  step("running", ended ? "done" : msgs.length ? "active" : "");
  step("outcome", state.status === "deal" ? "done" : ended || failed ? "bad" : "");
  $("#outcome").textContent = state.status === "deal" ? `deal at ${usd(state.priceCents)}` : ended ? state.status : failed ? "room failed to start" : "negotiating…";
  const man = state.manifest || state.events.find((e) => e.kind === "manifest")?.data;
  step("checkpoint", man ? "done" : kinds.has("closing") ? "active" : "");
  const cp = man?.body?.checkpointId ?? man?.checkpointId;
  $("#checkpoint").textContent = cp ? `checkpoint ${cp} · manifest signed` : kinds.has("closing") ? "checkpointing…" : "—";

  const filed = state.events.find((e) => e.kind === "filed")?.data;
  const filedErr = state.events.find((e) => e.kind === "filed-error");
  step("filed", filed ? "done" : filedErr ? "bad" : kinds.has("closed") ? "active" : "");
  $("#filed").textContent = filed ? `${filed.name} · Box file ${filed.id}` : filedErr ? "filing failed" : kinds.has("closed") ? "uploading…" : "—";

  // status chip
  const st = $("#status");
  st.className = `chip ${state.status === "deal" ? "ok" : ended || failed ? "stop" : "live key"}`;
  st.innerHTML = `<span class="dot"></span>${open ? "live" : esc(state.status)}`;

  // slip
  if (kinds.has("closed") && !$("#slip").dataset.done) {
    const slip = $("#slip");
    slip.dataset.done = "1";
    const deal = state.status === "deal";
    slip.innerHTML = `<div class="stampwrap"><span class="stamp ${deal ? "" : "stop"}">${deal ? "Deal" : esc(state.status)}<small>${deal ? "signed · sealed" : "seed revealed"}</small></span></div>
      <p class="eyebrow">Deal record · ${esc(id)}</p>
      <div class="amount">${deal ? usd(state.priceCents) : "No deal"}</div>
      <p class="hash">${esc(state.pub?.item ?? "")}</p>
      <p class="hash">head <b>${esc((state.head || "").slice(0, 16))}</b>…</p>
      <a class="btn sm" href="/verify?room=${encodeURIComponent(id)}">Verify this deal →</a>`;
    slip.hidden = false;
  }
}

function odometer(cents) {
  const el = $("#odo");
  const str = usd(cents);
  el.innerHTML = [...str].map((ch) => /\d/.test(ch)
    ? `<span class="col" data-d="${ch}">${Array.from({ length: 10 }, (_, i) => `<span>${i}</span>`).join("")}</span>`
    : `<span class="static">${esc(ch)}</span>`).join("");
  requestAnimationFrame(() => el.querySelectorAll(".col").forEach((c) => { c.style.transform = `translateY(-${Number(c.dataset.d)}em)`; }));
}

async function load() {
  if (!id) { $("#title").textContent = "No room id"; return; }
  $("#rid").textContent = id;
  const res = await fetch(`/api/rooms/${encodeURIComponent(id)}`);
  if (!res.ok) {
    // Not live any more: fall back to the record.
    const rec = await fetch(`/records/${encodeURIComponent(id)}.json`);
    if (rec.ok) location.replace(`/verify?room=${encodeURIComponent(id)}`);
    else $("#title").textContent = "This room doesn't exist (or the server restarted).";
    return;
  }
  const j = await res.json();
  state = { pub: j.pub, events: j.events, status: j.status, sprite: j.sprite, manifest: j.manifest, priceCents: j.priceCents, counterparty: j.counterparty, head: "" };
  $("#title").textContent = `${j.item}: your agent vs. ${j.counterparty}`;
  if (!["open", "starting"].includes(j.status)) {
    const rec = await (await fetch(`/records/${encodeURIComponent(id)}.json`)).json().catch(() => null);
    state.head = rec?.entries?.at(-1)?.hash ?? "";
  }
  render();
  const es = new EventSource(`/api/rooms/${encodeURIComponent(id)}/events`);
  es.onmessage = async (m) => {
    const e = JSON.parse(m.data);
    state.events.push(e);
    if (e.kind === "sprite-open") state.sprite = e.data.sprite;
    if (["closed", "sent", "closing", "manifest", "filed"].includes(e.kind)) {
      const s = await (await fetch(`/api/rooms/${encodeURIComponent(id)}`)).json();
      Object.assign(state, { status: s.status, priceCents: s.priceCents, manifest: s.manifest, sprite: s.sprite });
      if (e.kind === "closed") {
        const rec = await (await fetch(`/records/${encodeURIComponent(id)}.json`)).json().catch(() => null);
        state.head = rec?.entries?.at(-1)?.hash ?? "";
      }
    }
    render();
  };
  es.onerror = () => { $("#status").innerHTML = `<span class="dot"></span>reconnecting`; };
}

load();
