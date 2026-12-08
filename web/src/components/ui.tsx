"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { fmtTime, statusLabel, wardStatus } from "@/lib/derive";
import { useStore, type TaskView } from "@/lib/store";
import type { Alert, Ward, WardStatus } from "@/lib/types";

export function ConnectionBar() {
  const { online, simOffline, setSimOffline, pending, syncing, mode, link } = useStore();
  const n = pending.length;
  const cls = !online ? "conn-offline" : n > 0 || syncing ? "conn-sync" : "conn-online";
  let text: string;
  if (!online) text = simOffline ? "Offline (simulated)" : "No signal";
  else if (n > 0) text = syncing ? "Back online · syncing…" : "Online · waiting to send";
  else if (mode === "live" && link !== "open") text = "Online · live updates reconnecting";
  else text = "Online · live";

  return (
    <div className={`conn ${cls}`} role="status" aria-live="polite">
      {syncing && online ? <span className="spinner" aria-hidden /> : <span className="dot" aria-hidden />}
      <span className="grow">
        {text}
        {n > 0 && (
          <>
            {" "}
            <span className="badge">{n} pending</span>
          </>
        )}
      </span>
      <button type="button" className="toggle" aria-pressed={simOffline} onClick={() => setSimOffline(!simOffline)}>
        {simOffline ? "Go online" : "Simulate offline"}
      </button>
    </div>
  );
}

export function TopBar({ title, sub, back, tag }: { title: string; sub?: ReactNode; back?: string; tag?: string }) {
  return (
    <header className="top">
      {back && (
        <Link href={back} className="back" aria-label="Back">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden>
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </Link>
      )}
      <div>
        {tag && <div className="role-tag">{tag}</div>}
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
    </header>
  );
}

export function StatusPill({ status }: { status: WardStatus }) {
  return (
    <span className={`pill pill-${status}`}>
      <span className="dot" aria-hidden />
      {statusLabel[status]}
    </span>
  );
}

export function WardPill({ ward }: { ward: Ward }) {
  return <StatusPill status={wardStatus(ward)} />;
}

export const taskStatusText = {
  proposed: "Awaiting approval",
  assigned: "To pick up",
  in_transit: "On the way",
  delivered: "Delivered",
} as const;

export function TaskStatusPill({ t }: { t: TaskView }) {
  const cls = t.status === "delivered" ? "pill-ok" : t.status === "in_transit" ? "pill-expiring" : "pill-neutral";
  return <span className={`pill ${cls}`}>{taskStatusText[t.status]}</span>;
}

export function SimTag({ children }: { children: ReactNode }) {
  return <span className="pill pill-sim">{children}</span>;
}

export function SmsBanner({ alert }: { alert: Alert }) {
  return (
    <div className="sms" role="alert">
      <div className="head">
        <span>📱 SMS to {alert.to} · {fmtTime(alert.ts)}</span>
        <SimTag>Simulated</SimTag>
      </div>
      <p>{alert.text}</p>
    </div>
  );
}

export function DemoFooter() {
  const { mode, resetDemo } = useStore();
  return (
    <footer className="footer-note">
      All people and figures are made up for the demo.
      {mode === "mock" && (
        <>
          {" "}Running on the built-in mock backend (no server connected).{" "}
          <button type="button" className="toggle" style={{ marginTop: 8 }} onClick={() => void resetDemo()}>
            Reset demo to 11:00 PM
          </button>
        </>
      )}
    </footer>
  );
}
