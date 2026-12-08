"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { ConnectionBar, DemoFooter, TaskStatusPill, TopBar } from "@/components/ui";
import { fmtTime } from "@/lib/derive";
import { useStore } from "@/lib/store";

const order = { in_transit: 0, assigned: 1, delivered: 2, proposed: 3 } as const;

// R1 · Task list (live)
export default function RunnerTasks() {
  const { tasks: allTasks, loaded, online } = useStore();
  // Runners only get transfers the supervisor has approved.
  const tasks = allTasks.filter((t) => t.status !== "proposed");
  const known = useRef<Set<string> | null>(null);

  // Buzz the phone when a new task arrives over the live connection.
  useEffect(() => {
    if (!loaded) return;
    const ids = new Set(tasks.map((t) => t.id));
    if (known.current && tasks.some((t) => !known.current!.has(t.id))) {
      try {
        navigator.vibrate?.([200, 100, 200]);
      } catch {
        /* not supported */
      }
    }
    known.current = ids;
  }, [tasks, loaded]);

  const sorted = [...tasks].sort((a, b) => order[a.status] - order[b.status] || b.createdAt.localeCompare(a.createdAt));

  return (
    <>
      <ConnectionBar />
      <main className="page">
        <TopBar tag="Runner · Deliver the rescue" title="My tasks" sub="Ravi (runner) · new tasks appear here live" back="/" />

        {!loaded && <p className="muted">{online ? "Loading tasks…" : "No signal and no saved tasks yet."}</p>}
        {loaded && sorted.length === 0 && (
          <div className="card">
            <strong>No tasks right now.</strong>
            <span className="muted">When the supervisor approves a transfer it appears here straight away.</span>
          </div>
        )}

        {sorted.map((t) => (
          <Link
            key={t.id}
            href={`/runner/${encodeURIComponent(t.id)}`}
            className={`card ${t.status === "delivered" ? "done" : t.priority === "urgent" ? "urgent" : ""}`}
          >
            <div className="row between" style={{ flexWrap: "wrap", gap: 8 }}>
              {t.status !== "delivered" && t.priority === "urgent" ? (
                <span className="pill pill-low">Urgent</span>
              ) : (
                <span className="pill pill-neutral">{t.id}</span>
              )}
              <TaskStatusPill t={t} />
            </div>
            <div style={{ fontSize: 21, fontWeight: 800, lineHeight: 1.25 }}>
              Move {t.qty} sets from {t.fromName} to {t.toName}
            </div>
            <div style={{ fontSize: 15 }}>{t.reason}</div>
            <div className="muted">
              {t.item} · approved by {t.approvedBy ?? "pending"} · {fmtTime(t.createdAt)}
            </div>
            {t.pendingSync && <div className="notice notice-dark">Saved on phone, waiting to sync</div>}
            {t.status !== "delivered" && <span className="btn btn-primary btn-block">Open task</span>}
          </Link>
        ))}
      </main>
      <DemoFooter />
    </>
  );
}
