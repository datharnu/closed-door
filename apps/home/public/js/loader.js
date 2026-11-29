// Full-screen loader for actions that boot real Sprites (they take a few seconds).
// The screen turns from paper to the dark room while the door swings open; a status line walks
// through what the server is doing. Usage: const l = showLoader({ title, steps }); ... l.done() / l.fail()

let el = null;

function build() {
  el = document.createElement("div");
  el.className = "cd-loader";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.innerHTML = `
    <div class="stage">
      <div class="door" aria-hidden="true">
        <svg viewBox="0 0 92 112">
          <rect class="light" x="8" y="6" width="76" height="100" rx="3"/>
          <rect class="frame" x="6" y="4" width="80" height="104" rx="4"/>
          <g class="panel">
            <rect x="8" y="6" width="76" height="100" rx="3"/>
            <circle class="keyhole" cx="66" cy="56" r="5"/>
            <path class="keyhole" d="M63.5 59 h5 l1.5 10 h-8 z"/>
          </g>
        </svg>
      </div>
      <div class="title"></div>
      <div class="step"></div>
      <div class="dots"></div>
      <div class="sub"></div>
    </div>`;
  document.body.appendChild(el);
}

export function showLoader({ title, steps, sub = "", intervalMs = 1700 }) {
  if (!el) build();
  el.querySelector(".title").textContent = title;
  el.querySelector(".sub").textContent = sub;
  const dots = el.querySelector(".dots");
  dots.innerHTML = steps.map(() => "<i></i>").join("");
  let i = 0;
  const paint = () => {
    el.querySelector(".step").textContent = steps[Math.min(i, steps.length - 1)];
    [...dots.children].forEach((d, k) => { d.className = k < i ? "done" : k === i ? "now" : ""; });
  };
  paint();
  // Advance through the steps while we wait; hold on the last one until the server answers.
  const t = setInterval(() => { if (i < steps.length - 1) { i++; paint(); } }, intervalMs);
  requestAnimationFrame(() => el.classList.add("on"));
  return {
    /** Finish: mark every step done, then let the caller navigate. */
    done(finalText = "Opening the room…") {
      clearInterval(t);
      i = steps.length;
      paint();
      el.querySelector(".step").textContent = finalText;
    },
    /** Hide and hand control back (on error). */
    fail() {
      clearInterval(t);
      el.classList.remove("on");
    },
    /** Hide after success when staying on the page. */
    hide() {
      clearInterval(t);
      el.classList.remove("on");
    },
  };
}
