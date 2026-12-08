"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { ConnectionBar, DemoFooter, SimTag, TaskStatusPill, TopBar } from "@/components/ui";
import { deviceId, fmtTime, uid } from "@/lib/derive";
import { useStore } from "@/lib/store";

// R2 · Task detail: pick up and deliver (QR scan simulated as buttons)
export default function RunnerTask() {
  const taskId = decodeURIComponent(String(useParams().task));
  const { tasks, pending, online, submitTaskEvent, now } = useStore();
  const t = tasks.find((x) => x.id === taskId && x.status !== "proposed");
  const [busy, setBusy] = useState(false);

  if (!t) {
    return (
      <>
        <ConnectionBar />
        <main className="page">
          <TopBar title="Task" back="/runner" />
          <p className="muted">This task is not on the phone yet. It appears when the phone has signal.</p>
        </main>
      </>
    );
  }

  const mine = pending.filter((p) => p.kind === "task_event" && p.payload.taskId === t.id);
  const pickupPending = mine.some((p) => p.kind === "task_event" && p.payload.type === "pickup");

  async function act(type: "pickup" | "deliver") {
    setBusy(true);
    await submitTaskEvent({ id: uid(), taskId, type, ts: now(), deviceId: deviceId(), scanSimulated: true });
    try {
      navigator.vibrate?.(80);
    } catch {
      /* not supported */
    }
    setBusy(false);
  }

  // What the supervisor's screen shows while this phone has no signal.
  const lastSeen = pickupPending
    ? `not scanned yet at ${t.fromName}`
    : t.pickedUpAt
      ? `${t.fromName}, ${fmtTime(t.pickedUpAt)}`
      : null;

  return (
    <>
      <ConnectionBar />
      <main className="page">
        <TopBar tag="Runner · Deliver the rescue" title={`Task ${t.id}`} sub={`${t.item} · ${t.priority === "urgent" ? "Urgent" : "Normal"}`} back="/runner" />

        <section className={`card ${t.status === "delivered" ? "done" : t.priority === "urgent" ? "urgent" : ""}`}>
          <div className="row between">
            <span style={{ fontSize: 40, fontWeight: 850, lineHeight: 1 }}>{t.qty} sets</span>
            <TaskStatusPill t={t} />
          </div>
          <div className="route" aria-label={`From ${t.fromName} to ${t.toName}`}>
            <span>{t.fromName}</span>
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden>
              <path d="M4 12h15M13 6l6 6-6 6" />
            </svg>
            <span>{t.toName}</span>
          </div>
          <div style={{ fontSize: 15 }}>
            <strong>Why: </strong>
            {t.reason}
          </div>
          <div className="muted">Approved by {t.approvedBy ?? "pending"}</div>
          <ol className="steps">
            <li className={t.status === "assigned" ? "now" : "done"}>
              1. Pick up at {t.fromName}
              {t.pickedUpAt && <div style={{ fontWeight: 500 }}>✓ {fmtTime(t.pickedUpAt)}</div>}
            </li>
            <li className={t.status === "delivered" ? "done" : t.status === "in_transit" ? "now" : ""}>
              2. Deliver to {t.toName}
              {t.deliveredAt && <div style={{ fontWeight: 500 }}>✓ {fmtTime(t.deliveredAt)}</div>}
            </li>
          </ol>
        </section>

        {t.pendingSync && (
          <div className="notice notice-dark" role="status">
            <div>
              <strong>{mine.length} scan{mine.length === 1 ? "" : "s"} saved on this phone</strong>, with the time you made {mine.length === 1 ? "it" : "them"}. Sending when the signal returns.
              {lastSeen && (
                <div style={{ marginTop: 6, fontWeight: 500 }}>
                  Supervisor sees: “Last seen: {lastSeen}”. In transit, not missing.
                </div>
              )}
            </div>
          </div>
        )}
        {!online && !t.pendingSync && t.status !== "delivered" && (
          <div className="notice notice-dark">No signal. Keep going: your next scan is saved on the phone.</div>
        )}

        {t.status === "assigned" && (
          <button type="button" className="btn btn-primary btn-xl" disabled={busy} onClick={() => act("pickup")}>
            Picked up at {t.fromName}
          </button>
        )}
        {t.status === "in_transit" && (
          <button type="button" className="btn btn-ok btn-xl" disabled={busy} onClick={() => act("deliver")}>
            Delivered to {t.toName}
          </button>
        )}
        {t.status !== "delivered" && (
          <div style={{ textAlign: "center" }}>
            <SimTag>QR scan simulated: the button stands in for scanning the box label</SimTag>
          </div>
        )}

        {t.status === "delivered" && (
          <section className="card done result" aria-label="Result">
            {t.pendingSync || !t.impact ? (
              <>
                <strong style={{ fontSize: 20 }}>Delivered ✓</strong>
                <span className="muted">The updated forecast appears once the scan is synced.</span>
              </>
            ) : (
              <>
                <div className="muted">{t.toName} short before the next delivery</div>
                <div className="delta">
                  {t.impact.shortBefore} → {t.impact.shortAfter}
                </div>
                {t.impact.setsSaved > 0 && (
                  <div style={{ fontWeight: 700 }}>
                    {t.impact.setsSaved} sets from {t.fromName} saved from expiring
                  </div>
                )}
                <span className="muted">Simulated figures</span>
              </>
            )}
          </section>
        )}

        <Link href="/runner" className="btn btn-secondary btn-block">All tasks</Link>
      </main>
      <DemoFooter />
    </>
  );
}
