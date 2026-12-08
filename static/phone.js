let state, jobKey, fromPhoto = false, manualEdit = false, flushing = false;

// Scans wait here until the server has them, so a signal gap loses nothing.
const queue = JSON.parse(saved.get("queue") || "[]");
const keepQueue = () => saved.set("queue", JSON.stringify(queue));
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const offline = () => $("offline").checked || !navigator.onLine;

// ---- Simulated QR data for each ward ---------------------------------------
// In production, the phone camera decodes real Row QR + Box QR codes.
// For this prototype, the data is pre-generated. The 5G + MEC path is real.
const QR_DATA = {
  B: {
    row_id: "WARD-B-SHELF-3-ROW-1", item_id: "IV-DRIP-001",
    item_name: "IV Drip Set Standard", par_level: 40,
    batches: [
      { item_id: "IV-DRIP-001", batch: "B2026-0842", expiry: "2027-06-30", qty: 25 },
      { item_id: "IV-DRIP-001", batch: "B2026-0851", expiry: "2027-01-15", qty: 15 },
    ],
  },
  A: {
    row_id: "WARD-A-SHELF-1-ROW-2", item_id: "IV-DRIP-001",
    item_name: "IV Drip Set Standard", par_level: 40,
    batches: [
      { item_id: "IV-DRIP-001", batch: "B2026-0701", expiry: "2027-09-20", qty: 36 },
    ],
  },
  C: {
    row_id: "WARD-C-SHELF-2-ROW-1", item_id: "IV-DRIP-001",
    item_name: "IV Drip Set Standard", par_level: 80,
    batches: [
      { item_id: "IV-DRIP-001", batch: "B2026-0903", expiry: "2027-01-05", qty: 32 },
      { item_id: "IV-DRIP-001", batch: "B2026-0910", expiry: "2028-03-12", qty: 88 },
    ],
  },
  store: {
    row_id: "CENTRAL-STORE-AISLE-2-ROW-1", item_id: "IV-DRIP-001",
    item_name: "IV Drip Set Standard", par_level: 200,
    batches: [
      { item_id: "IV-DRIP-001", batch: "B2026-0920", expiry: "2027-08-10", qty: 120 },
      { item_id: "IV-DRIP-001", batch: "B2026-0925", expiry: "2027-10-22", qty: 80 },
    ],
  },
};

// Return the QR count that matches the server's current stock for this ward.
// After a delivery the stock changes, so the simulated scan must reflect it.
function qrCountFor(wardId) {
  const w = state?.wards?.find((w) => w.id === wardId);
  if (w) return w.stock;
  const d = QR_DATA[wardId];
  if (!d) return 0;
  return d.batches.reduce((s, b) => s + b.qty, 0);
}

function qrExpiringSoon(wardId) {
  const d = QR_DATA[wardId];
  if (!d) return 0;
  const now = new Date("2026-12-08");
  return d.batches.reduce((s, b) => {
    const days = Math.round((new Date(b.expiry) - now) / 86400000);
    return s + (days <= 30 ? b.qty : 0);
  }, 0);
}

async function flush() {
  if (flushing || offline()) return;
  flushing = true;
  while (queue.length && !offline()) {
    const { queued, ...scan } = queue[0];
    if (!queued) delete scan.offline_time;
    const started = performance.now();
    try {
      await api("/api/scan", scan);
      $("rtt").textContent = `Last scan reached the server and back in ${Math.round(performance.now() - started)} ms.`;
    } catch (e) {
      if (![409, 422].includes(e.status)) break;      // network or key problem: keep it and retry
      toast(e.message);                               // refused by the server: drop it
    }
    queue.shift(); keepQueue();
  }
  flushing = false;
  refresh();
}

function scan(step) {
  queue.push({ step, client_id: newId(), queued: offline(),
    offline_time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
  keepQueue(); render(); flush();
}

// What the run looks like from this phone, including scans not yet sent.
function localTask() {
  const t = state?.task;
  if (!t || t.state === "delivered") return t;
  const copy = { ...t };
  for (const q of queue) {
    if (q.step === "pickup") copy.state = "in_transit";
    if (q.step === "checkpoint") copy.last_seen = t.checkpoint;
    if (q.step === "deliver") copy.state = "delivered";
  }
  return copy;
}

const name = (id) => state.wards.find((w) => w.id === id)?.name ?? id;

let wardSelectKey = "";
function renderWardSelect() {
  if (!state) return;
  const wards = state.wards; // all locations, including Central Store
  const key = wards.map(w => `${w.id}:${w.name}`).join("|");
  if (key === wardSelectKey) return;
  wardSelectKey = key;
  const sel = $("ward");
  const prev = sel.value;
  sel.innerHTML = wards.map(w => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join("");
  if (prev && wards.find(w => w.id === prev)) sel.value = prev;
}

function render() {
  $("queueNote").textContent = queue.length ? `${queue.length} scan(s) saved on this phone, waiting to send.` : "";
  if (!state) return;
  $("clock").textContent = state.clock;
  renderSms();
  renderWardSelect();

  const t = localTask();
  let html = `<b>No run yet</b><p class="muted small">A task appears here when the supervisor approves one.</p>`;
  if (t) {
    const head = `<div class="headline" style="font-size:22px;font-weight:700;margin:8px 0">${t.qty} sets<br>${esc(name(t.src))} → ${esc(name(t.dst))}</div>`;
    if (t.state === "approved") html = `<span class="chip warn">New task</span>${head}
      <button class="primary full" data-step="pickup">Scan out at ${esc(name(t.src))}</button>`;
    else if (t.state === "delivered") html = `<span class="chip good">${queue.length ? "Saved on phone" : "Delivered"}</span>${head}
      <p class="muted small">Nothing else to do.</p>`;
    else html = `<span class="chip ${t.state === "delayed" ? "bad" : "warn"}">${t.state === "delayed" ? "Running late" : "In transit"}</span>${head}
      ${t.last_seen === t.checkpoint ? "" : `<button class="full" data-step="checkpoint">Pass the ${esc(t.checkpoint)}</button>`}
      <button class="primary full" data-step="deliver">Scan in at ${esc(name(t.dst))}</button>`;
  }
  if (html !== jobKey) {
    jobKey = html;
    $("job").innerHTML = html;
    $("job").querySelectorAll("[data-step]").forEach((b) => (b.onclick = () => scan(b.dataset.step)));
  }

  const ward = state.wards.find((w) => w.id === $("ward").value);
  $("mismatch").hidden = ward.pending_count === null;
  $("mismatchText").textContent = `You counted ${ward.pending_count}, but the record says ${ward.stock}. Please recount.`;
}

async function refresh() {
  if (offline()) return;
  try { state = await api("/api/state"); render(); } catch { /* keep the last view */ }
}

const TABS = { tabNurse: "nurse", tabRunner: "runner", tabSms: "messages" };
function showTab(tab) {
  for (const [button, panel] of Object.entries(TABS)) {
    $(panel).hidden = button !== tab;
    $(button).setAttribute("aria-selected", button === tab);
  }
  if (tab === "tabSms") { $("banner").hidden = true; seenSms = newestSms(); saved.set("seenSms", seenSms); }
}
Object.keys(TABS).forEach((tab) => ($(tab).onclick = () => showTab(tab)));
$("banner").onclick = () => showTab("tabSms");

// A text is identified by time and content, so a restarted story alerts again.
const newestSms = () => (state?.sms?.length ? `${state.sms[0].id}|${state.sms[0].text}` : "");
let seenSms = saved.get("seenSms") || "";

function renderSms() {
  $("sms").innerHTML = smsHtml(state.sms);
  const unread = newestSms() && newestSms() !== seenSms;
  if (unread && !$("messages").hidden) { seenSms = newestSms(); saved.set("seenSms", seenSms); return; }
  $("banner").hidden = !unread;
  if (unread) $("banner").innerHTML = `<b>New SMS (simulated)</b><br>${esc(state.sms[0].text)}`;
}
$("ward").onchange = () => { resetScan(); render(); };
let socketUp = false;
function showSignal() {
  const on = socketUp && !offline();
  $("liveChip").textContent = offline() ? "No signal" : on ? "● Live" : "Reconnecting";
  $("liveChip").className = `chip ${on ? "good" : "warn"}`;
}
$("offline").onchange = () => { showSignal(); render(); flush(); refresh(); };
window.addEventListener("online", flush);

// ---- QR scan flow ----------------------------------------------------------
// Simulated: generates Row QR + Box QR data, then sends through the real
// 5G → MEC → server path. The latency shown is the actual measured round-trip.

function resetScan() {
  $("qty").value = "";
  fromPhoto = false;
  manualEdit = false;
  $("scanResult").hidden = true;
  $("latencyBar").hidden = true;
  $("scanShelf").disabled = false;
  $("clearScan").hidden = true;
  $("qtyHint").textContent = "Tap Scan shelf, or type the count if you need to recount manually.";
  $("scanNote").textContent = "AI scans QR codes and counts automatically. Point camera at row label, then boxes.";
}

$("scanShelf").onclick = async () => {
  const wardId = $("ward").value;
  const d = QR_DATA[wardId];
  if (!d) return;

  $("scanShelf").disabled = true;
  $("scanNote").textContent = "Scanning row QR…";

  // Simulate the camera detecting the Row QR first (short delay for realism).
  await new Promise((r) => setTimeout(r, 400));
  const wardName = state.wards.find((w) => w.id === wardId)?.name ?? wardId;
  $("scanNote").textContent = `Row QR detected: ${wardName}, ${d.row_id}. Scanning box QRs…`;

  // Simulate AI decoding all box QRs.
  await new Promise((r) => setTimeout(r, 600));
  const count = qrCountFor(wardId);
  const expiring = qrExpiringSoon(wardId);

  // Show results on screen.
  $("resLocation").textContent = `${wardName} · ${d.row_id}`;
  $("resItem").textContent = d.item_name;
  $("resCount").textContent = `${count} sets`;
  $("resPar").textContent = `${d.par_level}${count < d.par_level ? " (below par)" : ""}`;
  $("resExpiring").textContent = expiring ? `${expiring} within 30 days` : "None";
  $("scanResult").hidden = false;
  $("scanNote").textContent = `AI detected ${count} sets via QR scan. Review and confirm, or edit the count below.`;
  $("qty").value = count;
  $("clearScan").hidden = false;
  $("qtyHint").textContent = "Edit the number if you counted differently, then confirm.";
  fromPhoto = true;

  // Send through the real 5G + MEC path to the server.
  if (offline()) {
    $("scanNote").textContent = "No signal. Count saved on phone — reconnect to send.";
    $("scanShelf").disabled = false;
    return;
  }

  $("scanNote").textContent = "Sending via 5G + MEC…";
  const t0 = performance.now();
  try {
    const r = await api("/api/qr-scan", {
      ward: wardId,
      row_id: d.row_id,
      item_id: d.item_id,
      item_name: d.item_name,
      count,
      par_level: d.par_level,
      batches: d.batches,
      simulation: true,
    });
    const totalMs = Math.round(performance.now() - t0);
    // The server reports its own processing time; the rest is 5G round-trip.
    const mecMs = r.latency_ms || 0;
    const netMs = Math.max(1, totalMs - mecMs);

    $("latencyBar").hidden = false;
    $("netChip").textContent = `📶 5G · ${netMs}ms`;
    $("mecChip").textContent = `MEC: ${mecMs}ms`;
    $("totalChip").textContent = `⚡ Total: ${totalMs}ms`;
    $("totalChip").className = `chip ${r.below_par ? "warn" : "good"}`;

    if (r.result === "confirmed") {
      $("scanNote").textContent = `Count confirmed via 5G + MEC (${totalMs}ms).`;
    } else {
      $("scanNote").textContent = `Count differs from record — needs a check.`;
    }
  } catch (e) {
    $("scanNote").textContent = e.message;
    $("scanShelf").disabled = false;
  }
};

$("qty").oninput = () => {
  manualEdit = true;
  $("qtyHint").textContent = "You edited the count. It will be sent as a manual recount.";
};

$("clearScan").onclick = () => resetScan();

$("send").onclick = async () => {
  const qty = Number($("qty").value);
  if ($("qty").value === "" || !Number.isInteger(qty) || qty < 0) return toast("Enter a whole number.");
  if (offline()) return toast("No signal. Send the count when you reconnect.");
  const source = !fromPhoto ? "typed" : manualEdit ? "manual recount after QR scan" : "QR scan via 5G + MEC";
  try {
    const r = await api("/api/count", { ward: $("ward").value, qty, source });
    toast(r.result === "confirmed" ? "Count confirmed." : "Count differs from the record.");
  } catch (e) { toast(e.message); }
  refresh();
};
$("accept").onclick = async () => {
  try { await api(`/api/count/${$("ward").value}/accept`, {}); toast("Record updated."); }
  catch (e) { toast(e.message); }
  refresh();
};

live(() => { flush(); refresh(); }, (on) => { socketUp = on; showSignal(); });
refresh();
