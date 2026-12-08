// Shared helpers for the dashboard and phone screens.
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const memory = {};
const saved = {
  get(k) { try { return localStorage.getItem(k) ?? memory[k] ?? null; } catch { return memory[k] ?? null; } },
  set(k, v) { memory[k] = v; try { localStorage.setItem(k, v); } catch { /* private window */ } },
};

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").textContent = ""), 4000);
}

async function api(path, body, retried) {
  const res = await fetch(path, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Demo-Key": saved.get("demoKey") || "" },
    body: JSON.stringify(body),
  });
  if (res.status === 401 && !retried) {
    const key = prompt("Enter the demo key");
    if (key) { saved.set("demoKey", key); return api(path, body, true); }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(typeof data.detail === "string" ? data.detail : "Something went wrong.");
    error.status = res.status;
    throw error;
  }
  return data;
}

function smsHtml(messages) {
  if (!messages?.length) return `<li class="muted">No messages. Staff are texted when a ward runs low or a run is delayed.</li>`;
  return messages.map((m) => `<li><div class="small muted">${esc(m.clock)} · To: ${esc(m.recipient)}</div>
    <div class="bubble">${esc(m.text)}</div></li>`).join("");
}

// Live updates, with polling as a safety net.
function live(refresh, onStatus) {
  const connect = () => {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => { onStatus(true); refresh(); };
    ws.onmessage = refresh;
    ws.onclose = () => { onStatus(false); setTimeout(connect, 2000); };
  };
  connect();
  setInterval(refresh, 5000);
}
