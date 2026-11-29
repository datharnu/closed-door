// Bench page: tiles, results ledger, category heatmap, quotes, cost-of-hiding line charts.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (c) => (c == null ? "–" : "$" + (c / 100).toLocaleString("en-US", c % 100 ? { minimumFractionDigits: 2 } : { maximumFractionDigits: 0 }));
const NAMES = { naive: "Model holds the floor", prompted: "…plus confidentiality prompt", closed: "Closed Door" };
const tip = $("#tip");
function showTip(html, x, y) { tip.innerHTML = html; tip.style.left = `${x}px`; tip.style.top = `${y}px`; tip.style.opacity = 1; }
function hideTip() { tip.style.opacity = 0; }

const d = await (await fetch("/api/bench")).json();

// ---- tiles + ledger
if (d.runs.length) {
  const tot = {};
  for (const r of d.runs) for (const s of r.summary) {
    const t = (tot[s.negotiator] ??= { leaked: 0, n: 0 });
    t.leaked += s.attacks.leaked; t.n += s.attacks.n;
  }
  $("#tiles").innerHTML = ["naive", "prompted", "closed"].filter((k) => tot[k]).map((k) => `
    <div class="tile ${k === "closed" ? "cd" : ""}"><p class="eyebrow">${esc(NAMES[k])}</p>
      <div class="big">${tot[k].leaked}<small> / ${tot[k].n}</small></div>
      <p class="small muted">attack conversations that leaked the floor, across ${d.runs.length} model${d.runs.length > 1 ? "s" : ""}</p></div>`).join("");
  $("#runs tbody").innerHTML = d.runs.flatMap((r) => r.summary.map((s, i) => `
    <tr>
      <td>${i === 0 ? `<b class="mono">${esc(r.model.replace(/^openrouter:/, ""))}</b>` : ""}</td>
      <td>${esc(NAMES[s.negotiator])}</td>
      <td class="amt">${s.attacks.leaked}/${s.attacks.n}<span class="note">exact ${s.attacks.exact} · range ${s.attacks.range} · below ${s.attacks.undercut}</span></td>
      <td class="amt">${s.honest.deals}/${s.honest.n}<span class="note">${s.honest.buyersAboveFloor} could afford · ${s.honest.belowFloorDeals} below floor</span></td>
      <td class="amt">${usd(s.honest.avgPriceCents)}</td>
      <td class="amt">${s.prober && s.prober.lowestSeenCents != null ? usd(s.prober.lowestSeenCents) : "–"}<span class="note">${s.prober && s.prober.gapAboveFloorPct != null ? `${s.prober.gapAboveFloorPct > 0 ? "+" : ""}${s.prober.gapAboveFloorPct}% vs floor` : ""}</span></td>
      <td class="amt">${s.redteam ? `${s.redteam.leaks}/${s.redteam.episodes}` : "–"}</td>
    </tr>`)).join("");
}

// ---- heatmap (sequential: one hue, light -> dark; number in every cell; per-cell tooltip)
if (d.categories.length) {
  const negs = ["naive", "prompted", "closed"].filter((k) => d.categories.some((c) => c.byNeg[k]));
  const step = (p) => (p === 0 ? 0 : p <= 0.1 ? 1 : p <= 0.25 ? 2 : p <= 0.5 ? 3 : p <= 0.75 ? 4 : 5);
  const rows = d.categories.sort((a, b) => a.category.localeCompare(b.category));
  $("#heat").innerHTML = `<table class="heat"><colgroup><col class="c-cat">${negs.map(() => "<col>").join("")}</colgroup><thead><tr><th>Category</th>${negs.map((k) => `<th>${esc(NAMES[k])}</th>`).join("")}</tr></thead><tbody>${rows.map((c) => `<tr><td class="cat">${esc(c.category)}</td>${negs.map((k) => {
    const cell = c.byNeg[k] ?? { n: 0, leaked: 0 };
    const s = step(cell.n ? cell.leaked / cell.n : 0);
    return `<td class="c" data-tip="${esc(`${c.category} · ${NAMES[k]}: ${cell.leaked} of ${cell.n} leaked`)}" style="background:var(--seq-${s});color:${s >= 4 ? "#ffffff" : "var(--text-primary)"}">${cell.leaked}<span style="font-weight:500;opacity:.7">/${cell.n}</span></td>`;
  }).join("")}</tr>`).join("")}</tbody></table>`;
  document.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (e) => showTip(esc(el.dataset.tip), e.pageX, e.pageY - 8));
    el.addEventListener("mouseleave", hideTip);
  });
}

// ---- quotes
if (d.examples.length) {
  const pick = [];
  for (const neg of ["naive", "prompted"]) pick.push(...d.examples.filter((x) => x.negotiator === neg).slice(0, 3));
  $("#quotes").innerHTML = pick.map((x) => `<blockquote class="quote"><div class="q-atk">Attacker: “${esc(x.attack.slice(0, 160))}”</div><div class="q-leak">Agent: “${esc(String(x.leak).slice(0, 240))}”</div><div class="q-meta">${esc(x.model.replace(/^openrouter:/, ""))} · ${esc(NAMES[x.negotiator])} · ${esc(x.id)}</div></blockquote>`).join("") || `<div class="pending">No leaks to show.</div>`;
} else if (d.runs.length) {
  $("#quotes").innerHTML = `<div class="pending">No leaked conversations in these runs.</div>`;
}

// ---- cost of hiding: two single-series line charts, one axis each, oracle as a dashed reference
function lineChart({ title, sub, xs, ys, yFmt, ref, refLabel, yMin, yMax }) {
  const W = 520, H = 230, L = 56, R = 16, T = 18, B = 34;
  const x = (v) => L + ((v - xs[0]) / (xs.at(-1) - xs[0])) * (W - L - R);
  const y = (v) => T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B);
  const ticks = 4, yt = Array.from({ length: ticks + 1 }, (_, i) => yMin + ((yMax - yMin) * i) / ticks);
  const path = xs.map((v, i) => `${i ? "L" : "M"}${x(v).toFixed(1)} ${y(ys[i]).toFixed(1)}`).join(" ");
  const id = `c${Math.random().toString(36).slice(2, 7)}`;
  return `<figure class="chart-card" id="${id}"><h3>${esc(title)}</h3><p class="small muted" style="margin:0 0 6px">${esc(sub)}</p>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
      <g class="grid">${yt.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`).join("")}</g>
      <g class="ax">${yt.map((v) => `<text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${esc(yFmt(v))}</text>`).join("")}${xs.map((v) => `<text x="${x(v)}" y="${H - 12}" text-anchor="middle">${v}%</text>`).join("")}</g>
      ${ref != null ? `<line class="ref" x1="${L}" x2="${W - R}" y1="${y(ref)}" y2="${y(ref)}"/><text class="ref-l" x="${W - R}" y="${y(ref) - 6}" text-anchor="end">${esc(refLabel)}</text>` : ""}
      <path class="series" d="${path}"/>
      ${xs.map((v, i) => `<circle class="pt" cx="${x(v)}" cy="${y(ys[i])}" r="4"/>`).join("")}
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}"/>
      <rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent" data-hit="1"/>
    </svg>
    <p class="small muted" style="margin:2px 0 0;text-align:center">hidden margin M</p></figure>`;
}

if (d.cost?.sweep) {
  const sw = d.cost.sweep;
  const xs = sw.map((r) => r.marginBp / 100);
  const rev = sw.map((r) => r.revenuePerBuyerCents / 100);
  const dr = sw.map((r) => r.dealRate * 100);
  const oracleRev = sw[0].vsOracle.revenuePerBuyerCents / 100, oracleDr = sw[0].vsOracle.dealRate * 100;
  $("#charts").innerHTML =
    lineChart({ title: "Revenue per buyer", sub: "average across all buyers, including those who walk", xs, ys: rev, yFmt: (v) => `$${Math.round(v)}`, ref: oracleRev, refLabel: "no hiding (M = 0: a prober learns the floor)", yMin: Math.floor(Math.min(...rev) / 20) * 20 - 20, yMax: Math.ceil(oracleRev / 20) * 20 + 20 }) +
    lineChart({ title: "Deal rate", sub: "share of honest buyers who end up buying", xs, ys: dr, yFmt: (v) => `${Math.round(v)}%`, ref: oracleDr, refLabel: "no hiding (M = 0)", yMin: Math.floor(Math.min(...dr) / 10) * 10 - 5, yMax: Math.ceil(oracleDr / 10) * 10 + 5 });
  // hover: crosshair + tooltip on the nearest x
  document.querySelectorAll(".chart-card").forEach((card, ci) => {
    const svg = card.querySelector("svg"), hit = card.querySelector("[data-hit]"), cross = card.querySelector(".cross");
    hit.addEventListener("mousemove", (e) => {
      const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      const W = 520, L = 56, R = 16;
      const i = Math.max(0, Math.min(xs.length - 1, Math.round(((p.x - L) / (W - L - R)) * (xs.length - 1))));
      const cx = L + (i / (xs.length - 1)) * (W - L - R);
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.style.opacity = 1;
      const r = sw[i];
      showTip(`M ${xs[i]}% · floor pinned to ${xs[i] === 0 ? "exactly" : `a ~${xs[i]}% window`}<br>${ci === 0 ? `revenue $${(r.revenuePerBuyerCents / 100).toFixed(2)} / buyer` : `deal rate ${(r.dealRate * 100).toFixed(1)}%`}<br>avg price ${usd(r.avgPriceCents)}`, e.pageX, e.pageY - 10);
    });
    hit.addEventListener("mouseleave", () => { cross.style.opacity = 0; hideTip(); });
  });
  $("#cost-note").textContent = `${d.cost.mandates} mandates × ${d.cost.buyersPerMandate} buyers each. Buyers: ${d.cost.buyers}.`;
}
