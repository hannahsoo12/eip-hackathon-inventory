let state, heroKey, aiText = {};

const name = (id) => state.wards.find((w) => w.id === id)?.name ?? id;

function nextStep() {
  const t = state.task, open = t && t.state !== "delivered";
  const pending = state.wards.find((w) => w.pending_count !== null);
  if (pending) return `<b>Recount needed:</b> ${esc(pending.name)} on the nurse's phone.`;
  if (open && t.state === "approved") return "<b>Next:</b> on the phone, open Runner and scan out the stock.";
  if (open && t.state === "delayed") return "<b>Check on the runner:</b> this run is taking longer than expected.";
  if (open) return "<b>Next:</b> the runner passes the lift, then scans in at the ward.";
  if (state.recommendation) return "<b>Next:</b> review the recommendation and approve it.";
  if (t) return "<b>Done:</b> the rescue is complete. Restart the story to run it again.";
  return "<b>All clear:</b> no action needed.";
}

function recommendationHtml(r) {
  const verb = r.kind === "replenish" ? "Replenish" : "Rescue run";
  const ai = aiText[aiKey(r)];
  const waiting = state.drip_feed.state === "running";
  return `<div class="hero">
    <div>
      <div class="row"><span class="chip warn">${verb} recommended</span>
        <span class="chip ${ai?.source === "ai" ? "ai" : ""}">${ai?.source === "ai" ? `Explained by ${esc(state.ai.name)}` : "Explained by built-in template"}</span></div>
      <div class="headline">Move ${r.qty} sets from ${esc(name(r.from))} to ${esc(name(r.to))}</div>
      <p class="muted">${esc(ai?.text ?? r.explanation)}</p>
      <div class="row" style="margin-top:18px">
        <button class="primary" id="approve" ${waiting ? "disabled" : ""}>${waiting ? "Waiting for drip feed…" : "Approve run"}</button>
        <span class="small muted">A person decides. The approval is logged.</span>
      </div>
    </div>
    <div>
      <ul class="checks">${r.checks.map((c) => `<li><i class="${c.ok ? "" : "no"}">${c.ok ? "✓" : "✕"}</i>
        <div><b>${esc(c.label)}</b><div class="small muted">${esc(c.detail)}</div></div></li>`).join("")}</ul>
      ${r.rejected.map((x) => `<div class="no-box">Ruled out: ${esc(x.reason)}</div>`).join("")}
    </div></div>`;
}

// The explanation quotes times, so it is redone when they change, not only when the move does.
const aiKey = (r) => `${r.id}|${r.explanation}`;

function renderFeed() {
  const f = state.drip_feed;
  const status = { ready: "Not started. Showing the three hours before the demo.",
    running: "Receiving simulated events…", done: "Feed complete." }[f.state];
  $("feed").innerHTML = `<p><b>New sets opened, last 3 hours: ${f.recent.join(", ")}</b></p>
    <p class="small muted">${status} ${f.received} new events. No device is connected.</p>
    ${f.latest.length ? `<p class="small muted">Latest: ${f.latest.map((e) => esc(e.device)).join(" · ")}</p>` : ""}`;
  $("feedStart").disabled = f.state !== "ready" || Boolean(state.task && state.task.state !== "delivered");
}

function taskHtml(t) {
  const done = { approved: 1, in_transit: t.last_seen === t.checkpoint ? 3 : 2, delayed: t.last_seen === t.checkpoint ? 3 : 2, delivered: 4 }[t.state];
  const label = { approved: ["Waiting for pick-up", "warn"], in_transit: ["In transit", "warn"],
    delayed: ["Delayed", "bad"], delivered: ["Delivered", "good"] }[t.state];
  const seen = t.state === "delivered"
    ? `Scanned in at <b>${esc(t.last_seen)}</b> at ${esc(clockOf(t.delivered_at))}.`
    : t.last_seen
    ? `Last seen: <b>${esc(t.last_seen)}</b> at ${esc(clockOf(t.last_seen_at))}. A gap in updates is not treated as a loss.`
    : "The runner has been sent the task.";
  return `<span class="chip ${label[1]}">${label[0]}</span>
    <div class="headline">${t.qty} sets · ${esc(name(t.src))} → ${esc(name(t.dst))}</div>
    <p class="muted">${seen}</p>
    <ol class="steps">${["Approved", "Picked up", esc(t.checkpoint), "Delivered"].map((s, i) =>
      `<li class="${i < done && !(i === 2 && done === 4 && !(groupLog(state.events).find((x) => x.steps)?.steps.some((e) => e.text.startsWith("Passed")))) ? "done" : ""}">${s}</li>`).join("")}</ol>`;
}

function clockOf(minute) {
  const total = (23 * 60 + minute) % 1440, h = Math.floor(total / 60), m = total % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

// Each card answers one question first: will this ward last until the delivery?
function wardHtml(w) {
  const head = `<header><div><h3>${esc(w.name)}</h3><div class="place">${esc(w.place)}</div></div></header>`;
  const count = (unit) => `<div class="count"><b data-ward-stock="${w.id}">${w.stock}</b><span>${unit}</span></div>`;
  if (w.id === "store") {
    return `<article class="panel ward store" data-ward="store">${head}
      <div class="verdict"><i aria-hidden="true">▣</i>Backup stock</div>
      ${count("sets on the shelf")}
      <p class="note">Used when no ward can safely spare enough.</p>
      <footer>Counted ${esc(w.counted_at)}</footer></article>`;
  }

  const delivery = state.delivery_clock.replace(":00", "");
  const [tone, icon, verdict] = w.pending_count !== null ? ["short", "?", "Recount needed"]
    : w.status === "short" ? ["short", "!", `Could be ${w.shortfall} sets short`]
    : w.status === "expiring" ? ["expiring", "!", `${w.expiry.qty} sets may expire unused`]
    : ["ok", "✓", `Covered to ${delivery}`];
  const usage = w.rate_per_hour >= 1 ? `${w.rate_per_hour} an hour` : `${w.rate_per_day} a day`;

  // The marker sits at 70% of the bar: that is the delivery time.
  const cover = w.hours_left == null ? 100 : Math.min(100, (w.hours_left / w.hours_to_delivery) * 70);
  const long = w.hours_left == null || w.hours_left > 48;
  const lasts = w.hours_left == null ? "No use expected"
    : long ? `Lasts about ${Math.round(w.hours_left / 24)} days` : `Lasts to ${esc(w.empties_clock)}`;

  const time = (label, value) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`;
  const times = !long && w.likely_clock
    ? `<p class="caption">When it could run out</p><dl class="times">${time("Busy night", w.empties_clock)}
        ${time("Likely", w.likely_clock)}${time("Simple rule", w.rule_clock)}</dl>` : "";

  const note = w.pending_count !== null
    ? `<p class="note">Nurse counted ${w.pending_count}, record says ${w.stock}.</p>`
    : w.status === "expiring" ? `<p class="note">Enough for delivery. Move the spare sets before they expire.</p>` : "";
  const busy = w.anomaly.unusual
    ? `<div class="alert"><b>Busier than usual</b>${w.rate_per_hour} an hour, normally about ${w.anomaly.normal}</div>` : "";

  const planned = w.planned_out
    ? `<div class="alert planned"><b>Planned transfer: ${w.planned_out} sets out</b>Not counted as usage. Without the
        schedule it would look like ${w.would_look_like} an hour.</div>` : "";

  return `<article class="panel ward ${tone}" data-ward="${w.id}">${head}
    <div class="verdict"><i aria-hidden="true">${icon}</i>${esc(verdict)}</div>
    ${count(`sets · using ${usage}`)}
    <div class="meter" role="img" aria-label="${lasts}. Next delivery ${esc(state.delivery_clock)}.">
      <span style="width:${cover}%"></span><em></em></div>
    <div class="scale"><span>${lasts}</span><small>${delivery} delivery</small></div>
    ${times}${note}${planned}${busy}
    <footer>Counted ${esc(w.counted_at)}</footer></article>`;
}

// The log, grouped into delivery runs so each one reads as a short story.
function groupLog(events) {
  const items = [];
  let run = null;
  for (const e of [...events].reverse()) {                       // oldest first
    const approved = e.actor === "Supervisor" && e.text.match(/^Approved: (\d+ sets), (.+) → (.+)\.$/);
    if (approved) {
      run = { qty: approved[1], from: approved[2], to: approved[3], start: e.minute, steps: [e], done: false };
      items.push(run);
    } else if (run && !run.done && (e.actor === "Runner" || e.text.startsWith("Simulated delay"))) {
      run.steps.push(e);
      if (e.text.startsWith("Scanned in")) { run.done = true; run.end = e.minute; }
    } else items.push({ note: e });
  }
  return items.reverse();                                        // newest first
}

function stepText(e, run) {
  const text = e.text.replace(" (saved offline, synced later)", "");
  if (e.actor === "Supervisor") return "Supervisor approved";
  if (text.startsWith("Scanned out")) return `Picked up at ${run.from}`;
  if (text.startsWith("Scanned in")) return `Delivered to ${run.to}`;
  if (text.startsWith("Simulated delay")) return "Running late: staff texted";
  return text.replace(/\.$/, "");
}

function noteText(e) {
  const low = e.text.match(/^Simulated low-stock text for (.+)\.$/);
  if (low) return ["!", "low", `${low[1]} running low: staff texted`];
  if (e.actor === "Nurse") return ["✚", "nurse", e.text];
  if (e.actor === "Schedule") return ["⇄", "nurse", e.text];
  if (e.actor === "Demo") return ["▶", "plain", `Demo: ${e.text}`];
  return ["•", "plain", e.text];
}

function logHtml(events) {
  return groupLog(events).map((item) => {
    if (item.note) {
      const [icon, kind, text] = noteText(item.note);
      return `<li class="note ${kind}"><i aria-hidden="true">${icon}</i><span>${esc(text)}</span>
        <time>${esc(item.note.clock)}</time></li>`;
    }
    const status = item.done ? `Delivered in ${item.end - item.start} min` : "In progress";
    return `<li class="run ${item.done ? "done" : "open"}">
      <div class="run-head"><div><b>${esc(item.from)} → ${esc(item.to)}</b><span>${esc(item.qty)}</span></div>
        <em>${item.done ? "✓ " : ""}${status}</em></div>
      <ol>${item.steps.map((e) => `<li class="${e.text.startsWith("Simulated delay") ? "late" : ""}">
        <time>${esc(e.clock)}</time><span>${esc(stepText(e, item))}${e.text.includes("saved offline")
          ? ' <small>saved offline, sent later</small>' : ""}</span></li>`).join("")}</ol></li>`;
  }).join("");
}

// ---- Movement ledger ----
const LEDGER_TONE = { balanced: "good", in_transit: "net", shrinkage: "bad",
  scan_gap: "warn", surge_or_loss: "bad", unrecorded_receipt: "warn", surplus: "good" };

function ledgerCardHtml(c) {
  const tone = LEDGER_TONE[c.kind] || "warn";
  const deltaText = c.delta === 0 ? "no gap" : (c.delta > 0 ? `+${c.delta}` : `${c.delta}`);
  return `<article class="panel ledger-card ${tone}">
    <header><h3>${esc(c.name)}</h3><span class="chip ${tone}">${esc(c.label)}</span></header>
    <div class="ledger-row">
      <div class="ledger-cell"><b>${c.counted}</b><small>counted</small></div>
      <div class="ledger-arrow">→</div>
      <div class="ledger-cell"><b>${c.expected}</b><small>expected</small></div>
      <div class="ledger-gap ${c.delta === 0 ? "" : "has-gap"}">${deltaText}</div>
    </div>
    <p class="small muted">${esc(c.detail)}</p></article>`;
}

function renderLedger() {
  const l = state.ledger;
  if (!l) return;
  const summary = l.flagged ? `${l.flagged} ward${l.flagged === 1 ? "" : "s"} flagged`
    : l.in_transit ? `${l.in_transit} with stock in transit`
    : "All wards balanced";
  $("ledger").innerHTML = `<div class="ledger-summary">${summary}</div>
    <div class="ledger-grid">${l.wards.map(ledgerCardHtml).join("")}</div>`;
}

// ---- QR scan history ----
function renderQrScans() {
  const scans = state.qr_scans;
  if (!scans || !scans.length) {
    $("qrScans").innerHTML = `<p class="muted small" style="grid-column:1/-1">No QR scans yet. The nurse can scan a shelf on the phone view.</p>`;
    return;
  }
  const wardName = (id) => state.wards.find((w) => w.id === id)?.name ?? id;
  $("qrScans").innerHTML = scans.map((s) => {
    const tone = s.below_par ? "warn" : "good";
    return `<article class="panel qr-card ${tone}">
      <header><h3>${esc(wardName(s.ward))}</h3>
        <span class="chip net">📶 ${esc(s.network)}</span></header>
      <div class="count"><b>${s.count}</b><span>of ${s.par_level} par</span></div>
      <div class="qr-meta">
        <div><span class="muted small">MEC</span> <b>${s.mec_node}</b></div>
        <div><span class="muted small">Latency</span> <b>${s.latency_ms}ms</b></div>
        ${s.expiring_soon ? `<div><span class="muted small">Expiring</span> <b>${s.expiring_soon}</b></div>` : ""}
      </div>
      <footer>Scanned ${esc(s.clock)}</footer>
    </article>`;
  }).join("");
}

// ---- Transfer rail under forecast cards ----
// One SVG layer, mounted once. Rail + stations always rendered when cards exist.
// Highlight + chip per transfer, played once, then fade out.
let currentScenarioId = 0;
function newScenarioId() { currentScenarioId += 1; return currentScenarioId; }
function isCurrentScenario(id) { return id === currentScenarioId; }

// All mutable timer/rAF state for the live simulation, so resetSimulation() can cancel everything.
const simTimers = {
  resize: null,
  countUpEls: new Set(),   // elements running animateCountUp
};

let liveStockPrev = {};
let liveRouteState = {
  transferKey: null,      // identity of the currently drawn transfer
  scenarioId: 0,          // scenario this transfer belongs to
  rail: null,             // base horizontal track <line>
  nodes: [],              // station <circle>[]
  highlight: null,        // highlighted segment <line>
  chevrons: null,         // <path> chevrons along segment
  chip: null,             // the chip <div>, reused
  packet: null,           // moving packet <circle>
  trail: [],              // fading trail <circle>[]
  pulseRings: [],         // node pulse <circle>[]
  animRaf: null,          // rAF id for packet travel
  drawRaf: null,          // rAF id for segment draw-in
  fadeTimer: null,        // setTimeout id for post-delivery fade
  fadeRemoveTimer: null,  // inner setTimeout that removes faded elements
  segmentDrawn: false,    // has the proposed segment drawn in?
  delivered: false,       // has the one-shot delivery animation played?
  oldStock: null,
  targetStock: null,
};

function transferOfState() {
  const t = state.task, r = state.recommendation;
  if (t && t.state !== "delivered") {
    return { id: `task-${t.id}`, from: t.src, to: t.dst, qty: t.qty, state: t.state, fromName: name(t.src), toName: name(t.dst) };
  }
  if (r) {
    return { id: `rec-${r.id}`, from: r.from, to: r.to, qty: r.qty, state: "proposed", fromName: name(r.from), toName: name(r.to) };
  }
  if (t && t.state === "delivered") {
    return { id: `task-${t.id}`, from: t.src, to: t.dst, qty: t.qty, state: "delivered", fromName: name(t.src), toName: name(t.dst) };
  }
  return null;
}

function clearRouteAnim() {
  if (liveRouteState.animRaf) { cancelAnimationFrame(liveRouteState.animRaf); liveRouteState.animRaf = null; }
  if (liveRouteState.drawRaf) { cancelAnimationFrame(liveRouteState.drawRaf); liveRouteState.drawRaf = null; }
  if (liveRouteState.fadeTimer) { clearTimeout(liveRouteState.fadeTimer); liveRouteState.fadeTimer = null; }
  if (liveRouteState.fadeRemoveTimer) { clearTimeout(liveRouteState.fadeRemoveTimer); liveRouteState.fadeRemoveTimer = null; }
  if (liveRouteState.packet) { liveRouteState.packet.remove(); liveRouteState.packet = null; }
  liveRouteState.trail.forEach(t => t.remove()); liveRouteState.trail = [];
  liveRouteState.pulseRings.forEach(r => r.remove()); liveRouteState.pulseRings = [];
}

function teardownRoute() {
  clearRouteAnim();
  if (liveRouteState.rail) { liveRouteState.rail.remove(); liveRouteState.rail = null; }
  liveRouteState.nodes.forEach(n => n.remove()); liveRouteState.nodes = [];
  if (liveRouteState.highlight) { liveRouteState.highlight.remove(); liveRouteState.highlight = null; }
  if (liveRouteState.chevrons) { liveRouteState.chevrons.remove(); liveRouteState.chevrons = null; }
  if (liveRouteState.chip) { liveRouteState.chip.remove(); liveRouteState.chip = null; }
  liveRouteState.transferKey = null;
  liveRouteState.scenarioId = 0;
  liveRouteState.segmentDrawn = false;
  liveRouteState.delivered = false;
}

function resetSimulation() {
  newScenarioId();
  // Cancel all tracked count-up animations.
  simTimers.countUpEls.forEach(el => { if (el._countRaf) cancelAnimationFrame(el._countRaf); el._countRaf = null; });
  simTimers.countUpEls.clear();
  // Remove card glow/flash states.
  document.querySelectorAll(".ward.glow").forEach(el => el.classList.remove("glow"));
  // Cancel resize debounce.
  if (simTimers.resize) { clearTimeout(simTimers.resize); simTimers.resize = null; }
  // Remove mobile toasts.
  removeMobileToasts();
  // Tear down transfer overlay back to base rail + nodes.
  clearRouteAnim();
  if (liveRouteState.highlight) { liveRouteState.highlight.remove(); liveRouteState.highlight = null; }
  if (liveRouteState.chevrons) { liveRouteState.chevrons.remove(); liveRouteState.chevrons = null; }
  if (liveRouteState.chip) { liveRouteState.chip.remove(); liveRouteState.chip = null; }
  liveRouteState.transferKey = null;
  liveRouteState.scenarioId = 0;
  liveRouteState.segmentDrawn = false;
  liveRouteState.delivered = false;
  liveRouteState.oldStock = null;
  liveRouteState.targetStock = null;
  // Reset signatures that guard against unnecessary rebuilds.
  wardsKey = "";
  heroKey = "";
  // Reset AI explanation cache.
  aiText = {};
}

function prepareLiveDeliveryAnim() {
  const t = state.task;
  if (!t) {
    liveRouteState.oldStock = null;
    liveRouteState.targetStock = null;
    return;
  }
  // Capture the pre-delivery stock of the destination for count-up animation.
  if (t.state !== "delivered" && liveStockPrev[t.dst] != null) {
    liveRouteState.oldStock = liveStockPrev[t.dst];
    const dstWard = state.wards.find(w => w.id === t.dst);
    liveRouteState.targetStock = dstWard ? dstWard.stock : null;
  }
}

function statusColor(id) {
  const w = state.wards.find(x => x.id === id);
  if (!w) return "#94a3b8";
  if (w.status === "short") return "var(--bad)";
  if (w.status === "expiring") return "var(--warn)";
  return "var(--good)";
}

function computeRailGeometry(wrap, svg) {
  const wrapRect = wrap.getBoundingClientRect();
  const svgRect = svg.getBoundingClientRect();
  const cards = Array.from(wrap.querySelectorAll(".ward"));
  const yCards = wrapRect.bottom - svgRect.top;
  const yNode = yCards + 14; // track 14px below cards
  const nodes = cards.map(card => {
    const r = card.getBoundingClientRect();
    const x = (r.left + r.right) / 2 - svgRect.left;
    const id = card.dataset.ward;
    return { id, x, yNode, color: statusColor(id) };
  });
  const xMin = Math.min(...nodes.map(n => n.x));
  const xMax = Math.max(...nodes.map(n => n.x));
  return { nodes, xMin, xMax, yCards, yNode };
}

function buildRail(svg, geom) {
  let rail = liveRouteState.rail;
  if (!rail) {
    rail = document.createElementNS("http://www.w3.org/2000/svg", "line");
    rail.setAttribute("class", "transfer-rail");
    svg.appendChild(rail);
    liveRouteState.rail = rail;
  }
  rail.setAttribute("x1", geom.xMin);
  rail.setAttribute("x2", geom.xMax);
  rail.setAttribute("y1", geom.yNode);
  rail.setAttribute("y2", geom.yNode);
}

function buildStations(svg, geom) {
  const nodes = liveRouteState.nodes;
  // Update or create
  geom.nodes.forEach((n, i) => {
    let node = nodes[i];
    if (!node) {
      node = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      node.setAttribute("class", "transfer-node");
      svg.appendChild(node);
      nodes.push(node);
    }
    node.setAttribute("cx", n.x);
    node.setAttribute("cy", n.yNode);
    node.setAttribute("r", "5");
    node.setAttribute("stroke", n.color);
  });
  // Remove extras if card count changed
  while (nodes.length > geom.nodes.length) nodes.pop().remove();
}

function buildHighlightSegment(svg, x1, x2, y, color1, color2) {
  let line = liveRouteState.highlight;
  if (!line) {
    line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("class", "transfer-segment");
    svg.appendChild(line);
    liveRouteState.highlight = line;
  }
  line.setAttribute("x1", x1);
  line.setAttribute("x2", x2);
  line.setAttribute("y1", y);
  line.setAttribute("y2", y);
  const gradId = "transferGrad" + (x1 < x2 ? "LR" : "RL");
  let defs = svg.querySelector("defs");
  if (!defs.querySelector("#" + gradId)) {
    const grad = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
    grad.id = gradId;
    grad.setAttribute("x1", "0%"); grad.setAttribute("y1", "0%");
    grad.setAttribute("x2", "100%"); grad.setAttribute("y2", "0%");
    grad.innerHTML = `<stop offset="0%" stop-color="${color1}"/><stop offset="100%" stop-color="${color2}"/>`;
    defs.appendChild(grad);
  }
  line.setAttribute("stroke", `url(#${gradId})`);
  line.style.strokeDasharray = "";
  line.style.strokeDashoffset = "";
  return line;
}

function buildChevrons(svg, x1, x2, y) {
  let path = liveRouteState.chevrons;
  if (!path) {
    path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", "transfer-chevrons");
    svg.appendChild(path);
    liveRouteState.chevrons = path;
  }
  const dir = x2 >= x1 ? 1 : -1;
  const left = Math.min(x1, x2) + 14;
  const right = Math.max(x1, x2) - 14;
  const step = 24 * dir;
  let d = "";
  if (Math.abs(right - left) > 18) {
    for (let x = left; dir > 0 ? x < right : x > right; x += step) {
      d += `M${x},${y - 4} L${x + 4 * dir},${y} L${x},${y + 4} `;
    }
  }
  path.setAttribute("d", d);
  return path;
}

function buildChip(lane, label, stateLabel, color, midX, yNode) {
  let chip = liveRouteState.chip;
  if (!chip) {
    chip = document.createElement("div");
    chip.className = "transfer-chip";
    lane.appendChild(chip);
    liveRouteState.chip = chip;
  }
  chip.style.borderColor = color;
  chip.style.color = "#fff";
  chip.innerHTML = `${esc(label)}<small style="color:${color}">${esc(stateLabel)}</small>`;
  chip.style.left = `${midX}px`;
  chip.style.top = `${yNode + 18}px`; // 8px gap below the 3px track
  chip.classList.remove("show");
  void chip.offsetWidth;
  chip.classList.add("show");
  return chip;
}

function pulseNodes(svg, x1, x2, y) {
  clearRouteAnim();
  [x1, x2].forEach((x, i) => {
    const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    ring.setAttribute("cx", x);
    ring.setAttribute("cy", y);
    ring.setAttribute("r", "7");
    ring.setAttribute("class", "transfer-pulse");
    svg.appendChild(ring);
    liveRouteState.pulseRings.push(ring);
    ring.addEventListener("animationend", () => {
      ring.remove();
      const idx = liveRouteState.pulseRings.indexOf(ring);
      if (idx !== -1) liveRouteState.pulseRings.splice(idx, 1);
    });
  });
}

function drawSegmentIn(line, onDone) {
  const myScenario = currentScenarioId;
  const len = Math.abs(line.x2.baseVal.value - line.x1.baseVal.value);
  line.style.strokeDasharray = len;
  line.style.strokeDashoffset = len;
  const start = performance.now();
  const duration = 600;
  function step(now) {
    if (!isCurrentScenario(myScenario)) { line.style.strokeDasharray = ""; line.style.strokeDashoffset = ""; return; }
    const p = Math.min(1, (now - start) / duration);
    line.style.strokeDashoffset = len * (1 - p);
    if (p < 1) {
      liveRouteState.drawRaf = requestAnimationFrame(step);
    } else {
      liveRouteState.drawRaf = null;
      line.style.strokeDasharray = "";
      line.style.strokeDashoffset = "";
      if (onDone && isCurrentScenario(myScenario)) onDone();
    }
  }
  liveRouteState.drawRaf = requestAnimationFrame(step);
}

function renderLiveRoute() {
  const lane = $("transferLane");
  const svg = $("wardsRoute");
  const wrap = $("wardsWrap");
  if (!lane || !svg || !wrap) return;

  const transfer = transferOfState();
  const wrapRect = wrap.getBoundingClientRect();
  const isNarrow = wrapRect.width < 900;

  if (isNarrow) {
    teardownRoute();
    if (transfer) renderMobileToast(transfer, document.querySelector(`[data-ward="${transfer.to}"]`));
    return;
  } else {
    removeMobileToasts();
  }

  // Always rebuild base rail/stations so card positions/resizes are reflected.
  const geom = computeRailGeometry(wrap, svg);
  buildRail(svg, geom);
  buildStations(svg, geom);

  if (!transfer) {
    if (liveRouteState.highlight) { liveRouteState.highlight.remove(); liveRouteState.highlight = null; }
    if (liveRouteState.chevrons) { liveRouteState.chevrons.remove(); liveRouteState.chevrons = null; }
    if (liveRouteState.chip) { liveRouteState.chip.remove(); liveRouteState.chip = null; }
    liveRouteState.transferKey = null;
    return;
  }

  const srcEl = document.querySelector(`[data-ward="${transfer.from}"]`);
  const dstEl = document.querySelector(`[data-ward="${transfer.to}"]`);
  if (!srcEl || !dstEl) return;

  const srcNode = geom.nodes.find(n => n.id === transfer.from);
  const dstNode = geom.nodes.find(n => n.id === transfer.to);
  if (!srcNode || !dstNode) return;

  const st = transfer.state;
  const isTransit = st === "in_transit";
  const isDelivered = st === "delivered";
  const color = isDelivered ? "var(--good)" : st === "proposed" ? "var(--warn)" : isTransit ? "var(--accent)" : "var(--warn)";
  const label = `${transfer.qty} sets · ${transfer.fromName} → ${transfer.toName}`;
  const stateLabel = { proposed: "proposed", approved: "waiting pickup", in_transit: "in transit", delayed: "delayed", delivered: "delivered ✓" }[st] || "";

  const changed = liveRouteState.transferKey !== transfer.id;
  if (changed) {
    clearRouteAnim();
    if (liveRouteState.highlight) { liveRouteState.highlight.remove(); liveRouteState.highlight = null; }
    if (liveRouteState.chevrons) { liveRouteState.chevrons.remove(); liveRouteState.chevrons = null; }
    if (liveRouteState.chip) { liveRouteState.chip.remove(); liveRouteState.chip = null; }
    liveRouteState.transferKey = transfer.id;
    liveRouteState.scenarioId = currentScenarioId;
    liveRouteState.segmentDrawn = false;
    liveRouteState.delivered = false;
  }

  const x1 = srcNode.x, x2 = dstNode.x, y = geom.yNode;
  const segment = buildHighlightSegment(svg, x1, x2, y, srcNode.color, dstNode.color);
  buildChevrons(svg, x1, x2, y);
  const chip = buildChip(lane, label, stateLabel, color, (x1 + x2) / 2, y);

  if (changed && !isDelivered) {
    pulseNodes(svg, x1, x2, y);
    drawSegmentIn(segment);
    liveRouteState.segmentDrawn = true;
  }

  if (isDelivered && !liveRouteState.delivered) {
    liveRouteState.delivered = true;
    pulseNodes(svg, x1, x2, y);
    segment.setAttribute("stroke", color);
    animatePacket(segment, x1, x2, y, color, dstEl, () => {
      if (!isCurrentScenario(currentScenarioId)) return;
      chip.innerHTML = `${esc(label)}<small style="color:${color}">${esc(stateLabel)}</small>`;
      targetCardGlow(dstEl);
      const b = dstEl.querySelector(".count b");
      if (b && liveRouteState.oldStock != null && liveRouteState.targetStock != null)
        animateCountUp(b, liveRouteState.oldStock, liveRouteState.targetStock, 800);
      scheduleRouteFade();
    });
  }
}

function animatePacket(segment, x1, x2, y, color, targetCard, onArrive) {
  const svg = $("wardsRoute");
  const myScenario = currentScenarioId;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce) { if (isCurrentScenario(myScenario)) onArrive(); return; }

  clearRouteAnim();
  const packet = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  packet.setAttribute("r", "4");
  packet.setAttribute("fill", color);
  packet.setAttribute("class", "transfer-packet");
  svg.appendChild(packet);
  liveRouteState.packet = packet;

  const startX = x1;
  const endX = x2;
  const start = performance.now();
  const duration = 2000;

  function frame(now) {
    if (!isCurrentScenario(myScenario)) return;
    const p = Math.min(1, (now - start) / duration);
    // ease-in-out
    const ease = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    const x = startX + (endX - startX) * ease;
    packet.setAttribute("cx", x);
    packet.setAttribute("cy", y);

    // trail dots
    if (p > 0 && p < 1 && Math.random() > 0.5) {
      const t = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      t.setAttribute("cx", x);
      t.setAttribute("cy", y);
      t.setAttribute("r", "3");
      t.setAttribute("fill", color);
      t.setAttribute("class", "transfer-trail");
      svg.appendChild(t);
      liveRouteState.trail.push(t);
      t.addEventListener("animationend", () => {
        t.remove();
        const idx = liveRouteState.trail.indexOf(t);
        if (idx !== -1) liveRouteState.trail.splice(idx, 1);
      });
    }

    if (p < 1) {
      liveRouteState.animRaf = requestAnimationFrame(frame);
    } else {
      liveRouteState.animRaf = null;
      if (isCurrentScenario(myScenario)) onArrive();
    }
  }
  liveRouteState.animRaf = requestAnimationFrame(frame);
}

function renderMobileToast(transfer, dstEl) {
  if (!dstEl) return;
  removeMobileToasts();
  const st = transfer.state;
  const isDelivered = st === "delivered";
  const color = isDelivered ? "var(--good)" : st === "proposed" ? "var(--warn)" : st === "in_transit" ? "var(--accent)" : "var(--warn)";
  const label = `${transfer.qty} sets · ${transfer.fromName} → ${transfer.toName}`;
  const stateLabel = { proposed: "proposed", approved: "waiting pickup", in_transit: "in transit", delayed: "delayed", delivered: "delivered ✓" }[st] || "";

  const toast = document.createElement("div");
  toast.className = "card-toast mobile-toast";
  toast.style.borderColor = color;
  toast.style.color = color;
  toast.innerHTML = `${esc(label)}<small>${esc(stateLabel)}</small>`;
  dstEl.style.position = "relative";
  dstEl.appendChild(toast);

  if (isDelivered && !liveRouteState.delivered) {
    liveRouteState.delivered = true;
    targetCardGlow(dstEl);
    const b = dstEl.querySelector(".count b");
    if (b && liveRouteState.oldStock != null && liveRouteState.targetStock != null)
      animateCountUp(b, liveRouteState.oldStock, liveRouteState.targetStock, 800);
    if (liveRouteState.fadeTimer) clearTimeout(liveRouteState.fadeTimer);
    liveRouteState.fadeTimer = setTimeout(() => toast.remove(), 4000);
  }
}

function removeMobileToasts() {
  document.querySelectorAll(".card-toast.mobile-toast").forEach(el => el.remove());
}

function onLiveResize() {
  if (simTimers.resize) clearTimeout(simTimers.resize);
  simTimers.resize = setTimeout(() => {
    simTimers.resize = null;
    const transfer = transferOfState();
    const wrap = $("wardsWrap");
    if (!wrap || wrap.getBoundingClientRect().width < 900) return;
    renderLiveRoute();
  }, 100);
}

function scheduleRouteFade() {
  const myScenario = currentScenarioId;
  if (liveRouteState.fadeTimer) clearTimeout(liveRouteState.fadeTimer);
  liveRouteState.fadeTimer = setTimeout(() => {
    if (!isCurrentScenario(myScenario)) return;
    if (liveRouteState.chip) liveRouteState.chip.classList.remove("show");
    if (liveRouteState.highlight) liveRouteState.highlight.style.opacity = "0";
    if (liveRouteState.chevrons) liveRouteState.chevrons.style.opacity = "0";
    if (liveRouteState.packet) { liveRouteState.packet.remove(); liveRouteState.packet = null; }
    if (liveRouteState.fadeRemoveTimer) clearTimeout(liveRouteState.fadeRemoveTimer);
    liveRouteState.fadeRemoveTimer = setTimeout(() => {
      if (!isCurrentScenario(myScenario)) return;
      if (liveRouteState.highlight) { liveRouteState.highlight.remove(); liveRouteState.highlight = null; }
      if (liveRouteState.chevrons) { liveRouteState.chevrons.remove(); liveRouteState.chevrons = null; }
    }, 600);
  }, 4000);
}

function targetCardGlow(card) {
  card.classList.remove("glow");
  void card.offsetWidth;
  card.classList.add("glow");
}

function animateCountUp(el, from, to, duration) {
  if (!el) return;
  const myScenario = currentScenarioId;
  if (el._countRaf) cancelAnimationFrame(el._countRaf);
  simTimers.countUpEls.add(el);
  const start = performance.now();
  function step(now) {
    if (!isCurrentScenario(myScenario)) { el._countRaf = null; simTimers.countUpEls.delete(el); return; }
    const p = Math.min(1, (now - start) / duration);
    el.textContent = Math.round(from + (to - from) * p);
    if (p < 1) {
      el._countRaf = requestAnimationFrame(step);
    } else {
      el._countRaf = null;
      simTimers.countUpEls.delete(el);
    }
  }
  el._countRaf = requestAnimationFrame(step);
}

function snapshotLiveStocks() {
  liveStockPrev = {};
  state.wards.forEach(w => liveStockPrev[w.id] = w.stock);
}

function wardsSignature(wards) {
  return wards.map(w => `${w.id}:${w.stock}:${w.status}:${w.counted_at}:${w.shortfall}:${w.rate_per_hour}:${w.empties_clock}`).join("|");
}
let wardsKey = "";

function render() {
  $("clock").textContent = state.clock;
  $("delivery").textContent = `Next delivery ${state.delivery_clock}`;
  $("aiChip").textContent = state.ai.explain || state.ai.vision ? `${state.ai.name} configured` : "AI model not connected";
  $("mapUpdated").textContent = `· updated ${state.clock}`;

  // Only rebuild ward cards when their data actually changes.
  // Rebuilding every tick destroys data-ward elements the route overlay depends on.
  const sig = wardsSignature(state.wards);
  if (sig !== wardsKey) {
    wardsKey = sig;
    prepareLiveDeliveryAnim();
    $("wards").innerHTML = state.wards.map(wardHtml).join("");
    requestAnimationFrame(() => renderLiveRoute());
    snapshotLiveStocks();
  } else {
    // Clock tick: just update the "updated" label, keep cards and arc stable.
    prepareLiveDeliveryAnim();
    requestAnimationFrame(() => renderLiveRoute());
  }

  const r = state.recommendation, t = state.task, open = t && t.state !== "delivered";
  const html = open ? taskHtml(t) : r ? recommendationHtml(r) : t ? taskHtml(t)
    : `<div class="headline">Every ward is covered until delivery.</div>`;
  if (html !== heroKey) {            // redraw only on change, so buttons keep focus
    heroKey = html;
    $("hero").innerHTML = html;
    if ($("approve")) $("approve").onclick = () => act("/api/approve", { rec_id: r.id });
  }

  renderFeed();

  $("sms").innerHTML = smsHtml(state.sms);

  renderQrScans();

  renderEsg();

  renderLedger();

  $("log").innerHTML = logHtml(state.events);

  // Debounced resize: only repositions the existing path/chip.
  if (!window._liveResizeSet) {
    window._liveResizeSet = true;
    window.addEventListener("resize", onLiveResize);
  }
  $("busy").textContent = state.c_busy ? "Return Ward C to normal" : "Make Ward C busy";
  $("busy").disabled = Boolean(open);
  if ($("aBusy")) {
    $("aBusy").textContent = state.a_busy ? "Return Ward A to normal" : "Make Ward A busy";
    $("aBusy").disabled = Boolean(open);
  }
  $("planned").disabled = Boolean(open) || state.wards.some((w) => w.planned_out);
  $("late").disabled = t?.state !== "in_transit";   // only a run on its way can be delayed

  if (r && state.ai.explain && state.drip_feed.state !== "running" && !aiText[aiKey(r)]) {
    const key = aiKey(r);
    aiText[key] = { text: r.explanation, source: "template" };
    api("/api/explain", {}).then((x) => { aiText[key] = x; render(); }).catch(() => {});
  }
}

// ---- ESG scorecard ----
const ASSUMED = { unitCost: 5, unitWeight: 30 };      // placeholders, editable on screen
const assumption = (id) => Math.max(0, Number(saved.get(id) ?? ASSUMED[id]) || 0);
const duration = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);

const ICONS = { done: "✓", wait: "!", idle: "…" };

// Same shape as the ward cards: a verdict first, then one big figure, then the detail.
function pillar({ tag, goal, title, tone, verdict, value, total, caption, rows, note }) {
  const share = total ? Math.round((value / total) * 100) : 0;
  return `<article class="panel pillar ${tone}">
    <header><h3>${tag}</h3><span>${goal}</span></header>
    <div class="verdict"><i aria-hidden="true">${ICONS[tone]}</i>${verdict}</div>
    <div class="score">
      <div class="ring" style="--share:${share}%" role="img" aria-label="${total ? `${value} of ${total}` : "none yet"}">
        <b>${total ? value : "–"}</b>${total ? `<small>of ${total}</small>` : ""}</div>
      <p><strong>${title}</strong>${caption}</p>
    </div>
    <dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
    <footer>${note}</footer></article>`;
}

function renderEsg() {
  const e = state.esg;
  if (!e) return;
  const kg = (n) => ((n * assumption("unitWeight")) / 1000).toFixed(2);
  const rm = (n) => (n * assumption("unitCost")).toFixed(2);
  const delivery = state.delivery_clock.replace(":00", "");
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const atRisk = e.expiry_total - e.rescued;
  const short = e.wards_total - e.wards_covered;
  const toScan = e.handovers_due - e.handovers_scanned;

  const [eTone, eVerdict] = e.pending_rescue ? ["wait", `${plural(e.pending_rescue, "set")} waiting for delivery`]
    : atRisk ? ["wait", `${plural(atRisk, "set")} still at risk`]
    : e.rescued ? ["done", `${plural(e.rescued, "set")} saved from expiry`] : ["idle", "Nothing to rescue now"];
  const [sTone, sVerdict] = short ? ["wait", `${plural(short, "ward")} could run short`]
    : ["done", `All wards covered to ${delivery}`];
  const [gTone, gVerdict] = e.counts_in_doubt ? ["wait", `${plural(e.counts_in_doubt, "count")} to recheck`]
    : !e.handovers_due ? ["idle", "Waiting for approval"]
    : toScan ? ["wait", `${plural(toScan, "handover")} still to scan`] : ["done", "Every handover scanned"];

  $("impact").innerHTML = [
    pillar({ tag: "Environmental", goal: "UN SDG 12", title: "Waste prevented", tone: eTone, verdict: eVerdict,
      value: e.rescued, total: e.expiry_total, caption: "at-risk sets rescued",
      rows: [["Waste avoided (estimate)", `${kg(e.rescued)} kg`], ["Value saved (estimate)", `RM ${rm(e.rescued)}`],
             ["Reused from other wards", plural(e.reused, "set")]],
      note: "Counts only after the delivery scan. Assumes the sets are used before they expire." }),
    pillar({ tag: "Social", goal: "UN SDG 3", title: "Care supplies ready", tone: sTone, verdict: sVerdict,
      value: e.wards_covered, total: e.wards_total, caption: `wards covered to ${delivery}`,
      rows: [["Sets short", e.short_before === e.short_now ? e.short_now : `${e.short_before} → ${e.short_now}`],
             ["Early warning", e.warning_minutes ? duration(e.warning_minutes) : "No shortage"],
             ["Approval to delivery", e.delivery_minutes == null ? "Not yet" : duration(e.delivery_minutes)]],
      note: "Uses the cautious forecast. Times are from the story clock." }),
    pillar({ tag: "Governance", goal: "Traceability", title: "Accountable moves", tone: gTone, verdict: gVerdict,
      value: e.handovers_scanned, total: e.handovers_due,
      caption: e.handovers_due ? "handovers scanned" : "no runs yet",
      rows: [["Approved by a person", plural(e.approvals, "run")], ["Activity log entries", e.audit_records],
             ["Counts to recheck", e.counts_in_doubt]],
      note: "No run starts without supervisor approval. No patient data is stored." }),
  ].join("");
}

for (const id of Object.keys(ASSUMED)) {
  $(id).value = assumption(id);
  $(id).oninput = () => { saved.set(id, $(id).value); if (state) renderEsg(); };
}

async function refresh() {
  try { state = await api("/api/state"); render(); }
  catch { $("liveChip").textContent = "Server unreachable"; }
}

async function act(path, body) {
  try { await api(path, body); } catch (e) { toast(e.message); }
  refresh();
}

async function resetAndDemo(action) {
  resetSimulation();
  try { await api("/api/demo", { action }); } catch (e) { toast(e.message); }
  refresh();
}

document.querySelectorAll("[data-demo]").forEach((b) => (b.onclick = () => {
  if (b.dataset.demo === "reset") resetAndDemo("reset");
  else act("/api/demo", { action: b.dataset.demo });
}));
$("busy").onclick = () => act("/api/demo", { action: state.c_busy ? "c_normal" : "c_busy" });
if ($("aBusy")) $("aBusy").onclick = () => act("/api/demo", { action: state.a_busy ? "a_normal" : "a_busy" });

// Plain-language version: two percentage scores, everything technical behind "More detail".
function scoresHtml(m) {
  const ai = m["AI model"];
  // Pages update at once but a running server keeps its old code until restarted.
  if (ai.score_during_surges === undefined)
    return `<span class="muted">Restart the demo server to see the forecast score.</span>`;
  const rules = ["Rule: current rate stays", "Rule: ward's normal rate"].map((k) => m[k]);
  const simple = Math.max(...rules.map((r) => r.score_during_surges));   // the better simple guess
  const bar = (label, score, cls) => `<div class="bar ${cls}"><span>${label}</span>
    <div><i style="width:calc((100% - 62px) * ${score / 100})"></i><b>${score}%</b></div></div>`;
  const row = (label, k) => `<tr><th scope="row">${label}</th><td>${m[k].score_during_surges}%</td>
    <td>${m[k].score_all_hours}%</td></tr>`;

  return `<p class="takeaway">AI forecast score on busy nights: <b>${ai.score_during_surges}%</b>
      <span class="muted">vs ${simple}% for a simple calculation</span></p>
    <div class="charts">${bar("AI", ai.score_during_surges, "ai")}${bar("Simple calculation", simple, "")}</div>
    <p class="small muted">Higher is better. 100% would mean every guess of the next 8 hours was exactly right.
      Test on made-up data.</p>
    <details><summary>More detail</summary>
      <table><tr><th scope="col">Method</th><th scope="col">Busy times</th><th scope="col">All times</th></tr>
        ${row("AI", "AI model")}${row("Last hour repeats", "Rule: current rate stays")}
        ${row("A usual night", "Rule: ward's normal rate")}</table>
      <p class="small muted">Score = 100% minus the average miss as a share of the sets actually used.
        “Simple calculation” above is the better of the two simple methods. Training and test data come from
        the same simulator. A supervisor still approves every move.</p></details>`;
}

api("/api/model").then((m) => ($("scores").innerHTML = scoresHtml(m)))
  .catch(() => ($("scores").textContent = "The model test is unavailable."));

live(refresh, (on) => {
  $("liveChip").textContent = on ? "● Live" : "Reconnecting";
  $("liveChip").className = `chip ${on ? "good" : "warn"}`;
});
refresh();
