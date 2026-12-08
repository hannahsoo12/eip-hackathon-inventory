"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ConnectionBar, DemoFooter, SmsBanner, TopBar, WardPill } from "@/components/ui";
import { expiringUnused, fmtTime, runoutLabel, shortBeforeDelivery } from "@/lib/derive";
import { useStore } from "@/lib/store";

const taskStatusText = {
  proposed: "Waiting for supervisor",
  assigned: "Runner assigned",
  in_transit: "On the way",
  delivered: "Delivered",
} as const;

// N4 · Ward status
function WardStatus() {
  const wardId = decodeURIComponent(String(useParams().ward));
  const saved = useSearchParams().get("saved");
  const { wards, alerts, tasks, pending, now } = useStore();
  const ward = wards.find((w) => w.id === wardId);
  const waiting = pending.filter((p) => p.kind === "count" && p.payload.wardId === wardId);
  const alert = alerts.find((a) => a.wardId === wardId);
  const incoming = tasks.find((t) => t.toWardId === wardId && t.status !== "delivered") ?? tasks.find((t) => t.toWardId === wardId);
  const outgoing = tasks.find((t) => t.fromWardId === wardId && t.status !== "delivered");

  if (!ward) {
    return (
      <main className="page">
        <TopBar title={wardId} back="/nurse" />
        <p className="muted">Ward details are not loaded yet. They appear when the phone has signal.</p>
      </main>
    );
  }

  const short = shortBeforeDelivery(ward);
  const expiring = expiringUnused(ward);
  const latestWaiting = waiting[waiting.length - 1];

  return (
    <main className="page">
      <TopBar tag="Nurse · Ward status" title={ward.name} sub="IV drip sets" back="/nurse" />

      {latestWaiting && latestWaiting.kind === "count" ? (
        <div className="notice notice-dark">
          Count of {latestWaiting.payload.qty} saved on this phone at {fmtTime(latestWaiting.payload.ts)}. It will be sent when the signal returns. Figures below are the last synced ones.
        </div>
      ) : (
        saved && <div className="notice notice-ok">✓ Count saved and sent.</div>
      )}

      {alert && short > 0 && <SmsBanner alert={alert} />}

      <section className={`card ${short > 0 ? "urgent" : ""}`} aria-label="Stock">
        <div className="row between">
          <div>
            <div className="muted">On the shelf</div>
            <div className="big-num">{ward.onHand}</div>
          </div>
          <WardPill ward={ward} />
        </div>
        <div className="grid2">
          <div className="stat"><div className="k">Using</div><div className="v">{+ward.usagePerHour.toFixed(2)} / hour</div></div>
          <div className="stat"><div className="k">Runs out</div><div className="v">{runoutLabel(ward, now())}</div></div>
          <div className="stat"><div className="k">Next delivery</div><div className="v">{ward.nextDeliveryLabel}</div></div>
          <div className="stat"><div className="k">Short before it</div><div className="v" style={{ color: short > 0 ? "var(--low)" : "var(--ok)" }}>{short} sets</div></div>
        </div>
        {short > 0 && (
          <div className="notice notice-low">⚠ {ward.name} will be {short} sets short before the {ward.nextDeliveryLabel} delivery.</div>
        )}
        {expiring > 0 && (
          <div className="notice notice-exp">⏳ {expiring} sets will expire unused in {ward.expiringInDays} days.</div>
        )}
        {short === 0 && expiring === 0 && <div className="notice notice-ok">✓ Enough stock until the next delivery.</div>}
        <div className="muted">
          Last counted {fmtTime(ward.lastCountedAt)} · {ward.lastCountSource === "ai" ? "AI photo count, confirmed by nurse" : "typed count"}
        </div>
      </section>

      {incoming && (
        <section className={`card ${incoming.status === "delivered" ? "done" : ""}`} aria-label="Transfer">
          <div className="row between">
            <span style={{ fontWeight: 750 }}>Rescue transfer</span>
            <span className={`pill ${incoming.status === "delivered" ? "pill-ok" : "pill-neutral"}`}>{taskStatusText[incoming.status]}</span>
          </div>
          <div style={{ fontSize: 18, fontWeight: 700 }}>
            {incoming.qty} sets from {incoming.fromName}
          </div>
          <div className="muted">{incoming.assignee} · {incoming.approvedBy ?? "Waiting for supervisor approval"}</div>
        </section>
      )}
      {outgoing && (
        <section className="card" aria-label="Outgoing transfer">
          <span style={{ fontWeight: 750 }}>{outgoing.qty} sets leaving for {outgoing.toName}</span>
          <div className="muted">{outgoing.assignee} will collect them · {taskStatusText[outgoing.status]}</div>
        </section>
      )}

      <Link href={`/nurse/${encodeURIComponent(ward.id)}`} className="btn btn-primary btn-xl">Count again</Link>
      <Link href="/nurse" className="btn btn-secondary btn-block">Other ward</Link>
    </main>
  );
}

export default function Page() {
  return (
    <>
      <ConnectionBar />
      <Suspense fallback={<main className="page" />}>
        <WardStatus />
      </Suspense>
      <DemoFooter />
    </>
  );
}
