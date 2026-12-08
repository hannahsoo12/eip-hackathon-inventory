"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FloorMap } from "@/components/FloorMap";
import { ConnectionBar, SimTag, SmsBanner, TaskStatusPill, WardPill } from "@/components/ui";
import { expiringUnused, fmtTime, runoutLabel, shortBeforeDelivery, wardStatus } from "@/lib/derive";
import { useStore } from "@/lib/store";
import type { TransferTask, Ward } from "@/lib/types";

const SUPERVISOR = "Supervisor Lim";
// Placeholder assumptions for the ESG tiles, per drip set. Say so on screen.
const KG_PER_SET = 0.03;
const RM_PER_SET = 5;
const EXPECTED_RUN_MIN = 5;
const DELAY_MARGIN_MIN = 7;

/** Without vs with the transfer, from the numbers as they stand now. */
function compare(t: TransferTask, wards: Ward[], nowIso: string) {
  const target = wards.find((w) => w.id === t.toWardId);
  const donor = wards.find((w) => w.id === t.fromWardId);
  if (!target || !donor) return null;
  const pickedUp = t.status === "in_transit" || t.status === "delivered";
  const delivered = t.status === "delivered";
  // Put the stock back where it was before the move, then apply the move on top.
  const targetBase = { ...target, onHand: target.onHand - (delivered ? t.qty : 0) };
  const donorBase = { ...donor, onHand: donor.onHand + (pickedUp ? t.qty : 0), expiringQty: donor.expiringQty + (pickedUp ? t.qty : 0) };
  const targetWith = { ...targetBase, onHand: targetBase.onHand + t.qty };
  const donorWith = { ...donorBase, onHand: donorBase.onHand - t.qty, expiringQty: Math.max(0, donorBase.expiringQty - t.qty) };
  return {
    target,
    donor,
    rows: [
      { label: `${target.name} stock lasts until`, without: runoutLabel(targetBase, nowIso), with: runoutLabel(targetWith, nowIso), bad: shortBeforeDelivery(targetBase) > 0 },
      { label: `Sets short before the ${target.nextDeliveryLabel} delivery`, without: String(shortBeforeDelivery(targetBase)), with: String(shortBeforeDelivery(targetWith)), bad: shortBeforeDelivery(targetBase) > 0 },
      { label: `Sets expiring unused at ${donor.name}`, without: String(expiringUnused(donorBase)), with: String(expiringUnused(donorWith)), bad: expiringUnused(donorBase) > 0 },
    ],
    donorAfter: donorWith.onHand,
    shortBefore: shortBeforeDelivery(targetBase),
    expiringBefore: expiringUnused(donorBase),
  };
}

function minutesBetween(a: string, b: string) {
  return (new Date(b).getTime() - new Date(a).getTime()) / 60_000;
}

export default function Dashboard() {
  const { wards, alerts, tasks, loaded, online, now, approveTask, replaySpike, resetDemo, mode } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read the clock in the browser only (the page is pre-rendered on the server).
  const [clock, setNowIso] = useState<string | null>(null);
  const nowIso = clock ?? new Date().toISOString();

  // Tick the clock so "runs out", "last seen" and "delayed" stay current.
  useEffect(() => {
    setNowIso(now());
    const t = setInterval(() => setNowIso(now()), 15_000);
    return () => clearInterval(t);
  }, [now, wards, tasks]);

  const latest = tasks[0];
  const proposed = tasks.filter((t) => t.status === "proposed");
  const active = tasks.filter((t) => t.status === "assigned" || t.status === "in_transit");
  const done = tasks.filter((t) => t.status === "delivered");
  const focus = proposed[0] ?? active[0] ?? latest;
  const cmp = focus ? compare(focus, wards, nowIso) : null;
  const latestAlert = alerts[0];
  const anyLow = wards.some((w) => wardStatus(w) === "low");

  const setsRescued = done.reduce((n, t) => n + (t.impact?.setsSaved ?? 0), 0);
  const shortagesAvoided = done.filter((t) => t.impact && t.impact.shortBefore > 0 && t.impact.shortAfter === 0).length;
  const approvedCount = tasks.filter((t) => t.approvedBy).length;
  const scansDone = tasks.reduce((n, t) => n + (t.pickedUpAt ? 1 : 0) + (t.deliveredAt ? 1 : 0), 0);
  const scansExpected = tasks.filter((t) => t.status !== "proposed").length * 2;

  const log = [
    ...wards.filter((w) => w.lastCountedAt).map((w) => ({ ts: w.lastCountedAt!, text: `${w.name} shelf counted (${w.lastCountSource === "ai" ? "AI photo, nurse confirmed" : "typed by nurse"})` })),
    ...alerts.map((a) => ({ ts: a.ts, text: `SMS to ${a.to} (simulated)` })),
    ...tasks.flatMap((t) => [
      { ts: t.createdAt, text: `AI proposed: move ${t.qty} sets ${t.fromName} → ${t.toName}` },
      ...(t.approvedAt ? [{ ts: t.approvedAt, text: `${t.approvedBy} approved ${t.id}` }] : []),
      ...(t.pickedUpAt ? [{ ts: t.pickedUpAt, text: `${t.assignee} scanned out ${t.qty} sets at ${t.fromName}` }] : []),
      ...(t.deliveredAt ? [{ ts: t.deliveredAt, text: `${t.assignee} scanned in ${t.qty} sets at ${t.toName}` }] : []),
    ]),
  ].sort((a, b) => b.ts.localeCompare(a.ts));

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <ConnectionBar />
      <main className="page dash">
        <div className="dash-head">
          <div>
            <div className="role-tag">Supervisor · Approve the move</div>
            <h1 style={{ margin: 0, fontSize: 28, fontWeight: 800 }}>IV drip sets, Level 3</h1>
            <div className="clock">
              {mode === "mock" ? "Demo clock" : "Now"} {fmtTime(clock)} · next delivery {wards[0]?.nextDeliveryLabel ?? "—"} · live updates
            </div>
          </div>
          <div className="dash-actions">
            {replaySpike && !anyLow && !focus && (
              <button type="button" className="btn btn-secondary" disabled={!!busy || !online} onClick={() => run("spike", replaySpike)}>
                ▶ Replay Ward B demand spike <SimTag>Simulated</SimTag>
              </button>
            )}
            {mode === "mock" && (
              <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => run("reset", resetDemo)}>
                Reset demo
              </button>
            )}
            <Link href="/" className="btn btn-secondary">Phone apps</Link>
          </div>
        </div>

        {error && <div className="notice notice-low">{error}</div>}
        {(!loaded || !clock) && <p className="muted">{online ? "Loading…" : "No connection."}</p>}

        {loaded && clock && <div className="dash-grid">
          <div className="dash-col">
            <section className="card map" aria-label="Live map">
              <div className="h2row">
                <h2>Live map</h2>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <span className="pill pill-ok">OK</span>
                  <span className="pill pill-low">Low</span>
                  <span className="pill pill-expiring">Expiring</span>
                </div>
              </div>
              <FloorMap wards={wards} task={focus} />
            </section>

            <section className="card" aria-label="Wards">
              <h2>Wards</h2>
              <div className="wards">
                {wards.map((w) => {
                  const s = wardStatus(w);
                  const short = shortBeforeDelivery(w);
                  const exp = expiringUnused(w);
                  return (
                    <div key={w.id} className={`ward-card ${s}`}>
                      <div className="row between" style={{ gap: 6 }}>
                        <strong>{w.name}</strong>
                        <WardPill ward={w} />
                      </div>
                      <div className="n">{w.onHand}</div>
                      <div className="line">
                        {w.usagePerHour === 0 ? "Store: not used directly" : short > 0 ? `Runs out ${runoutLabel(w, nowIso)}` : `Enough until ${w.nextDeliveryLabel} delivery`}
                      </div>
                      {short > 0 && <div className="line" style={{ color: "var(--low)", fontWeight: 700 }}>{short} short before delivery</div>}
                      {exp > 0 && <div className="line" style={{ color: "var(--exp)", fontWeight: 700 }}>{exp} expiring unused</div>}
                      <div className="line">Counted {fmtTime(w.lastCountedAt)}</div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="card" aria-label="Activity log">
              <div className="h2row">
                <h2>Movement and audit log</h2>
                <span className="muted">Every count, approval and scan</span>
              </div>
              {log.length === 0 ? (
                <span className="muted">Nothing yet tonight.</span>
              ) : (
                <ol className="log">
                  {log.slice(0, 12).map((e, i) => (
                    <li key={i}>
                      <time>{fmtTime(e.ts)}</time>
                      <span>{e.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>

          <div className="dash-col">
            {latestAlert && anyLow && <SmsBanner alert={latestAlert} />}

            {!focus && loaded && (
              <section className="card done">
                <h2>All wards covered until the next delivery</h2>
                <span className="muted">The AI checks each new count. An alert and a proposed transfer appear here if a ward will run short.</span>
              </section>
            )}

            {proposed.map((t) => {
              const c = compare(t, wards, nowIso);
              return (
                <section key={t.id} className="card urgent" aria-label="Recommended transfer">
                  <div className="h2row">
                    <h2>AI recommends</h2>
                    <TaskStatusPill t={{ ...t, pendingSync: false }} />
                  </div>
                  <div style={{ fontSize: 24, fontWeight: 850, lineHeight: 1.2 }}>
                    Move {t.qty} sets from {t.fromName} to {t.toName}
                  </div>
                  <div style={{ fontSize: 15 }}>{t.reason}</div>
                  {c && (
                    <div className="evidence">
                      <div className="stat"><div className="k">{c.target.name} short</div><div className="v" style={{ color: "var(--low)" }}>{c.shortBefore} sets</div></div>
                      <div className="stat"><div className="k">{c.donor.name} expiring unused</div><div className="v" style={{ color: "var(--exp)" }}>{c.expiringBefore} sets</div></div>
                      <div className="stat"><div className="k">{c.donor.name} after move</div><div className="v">{c.donorAfter}</div></div>
                      <div className="stat"><div className="k">{c.donor.name} safe level</div><div className="v">{c.donor.safeLevel}</div></div>
                    </div>
                  )}
                  <button type="button" className="btn btn-primary btn-xl" disabled={!!busy || !online} onClick={() => run(t.id, () => approveTask(t.id, SUPERVISOR))}>
                    {busy === t.id ? "Approving…" : `Approve and send to ${t.assignee.split(" ")[0]}`}
                  </button>
                  <span className="muted">A person decides. The approval is logged with your name and time.</span>
                </section>
              );
            })}

            {active.map((t) => {
              const mins = t.pickedUpAt ? minutesBetween(t.pickedUpAt, nowIso) : 0;
              const delayed = t.status === "in_transit" && mins > EXPECTED_RUN_MIN + DELAY_MARGIN_MIN;
              return (
                <section key={t.id} className="card" aria-label="Transfer in progress">
                  <div className="h2row">
                    <h2>{t.id}: {t.qty} sets {t.fromName} → {t.toName}</h2>
                    {delayed ? <span className="pill pill-low">Delayed</span> : <TaskStatusPill t={{ ...t, pendingSync: false }} />}
                  </div>
                  <div className="muted">Approved by {t.approvedBy} at {fmtTime(t.approvedAt)} · {t.assignee}</div>
                  {t.status === "assigned" && <div className="notice notice-exp">Waiting for {t.assignee} to scan out at {t.fromName}.</div>}
                  {t.status === "in_transit" && (
                    <div className={`notice ${delayed ? "notice-low" : "notice-dark"}`}>
                      <div>
                        <strong>Last seen: {t.fromName}, {fmtTime(t.pickedUpAt)}</strong> (scan out). In transit, not lost.
                        <div style={{ fontWeight: 500, marginTop: 4 }}>
                          {delayed
                            ? `Run is taking ${Math.round(mins)} min (usually ${EXPECTED_RUN_MIN}). Prompt the runner before reassigning.`
                            : "If the runner's phone loses signal (lift, basement), the scan in is saved on the phone and appears here when it reconnects."}
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              );
            })}

            {focus && cmp && (
              <section className={`card ${focus.status === "delivered" ? "done" : ""}`} aria-label="Before and after">
                <div className="h2row">
                  <h2>{focus.status === "delivered" ? "Result" : "Projected"}: without vs with the transfer</h2>
                  <SimTag>Simulated figures</SimTag>
                </div>
                <table className="compare">
                  <thead>
                    <tr><th scope="col">Measure</th><th scope="col">Without</th><th scope="col">With</th></tr>
                  </thead>
                  <tbody>
                    {cmp.rows.map((r) => (
                      <tr key={r.label}>
                        <td>{r.label}</td>
                        <td className={r.bad ? "bad" : ""}>{r.without}</td>
                        <td className="good">{r.with}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <span className="muted">Assumes {cmp.target.name} keeps using {cmp.target.usagePerHour} an hour and {cmp.donor.name} {+(cmp.donor.usagePerHour * 24).toFixed(1)} a day.</span>
              </section>
            )}

            <section className="card" aria-label="Rescue scoreboard">
              <div className="h2row">
                <h2>Rescue scoreboard</h2>
                <span className="muted">Tonight</span>
              </div>
              <div className="esg">
                <div className="tile">
                  <div className="k">Environmental</div>
                  <div className="v">{setsRescued}</div>
                  <div className="d">sets rescued from expiry · about {(setsRescued * KG_PER_SET).toFixed(2)} kg, RM {setsRescued * RM_PER_SET}</div>
                </div>
                <div className="tile">
                  <div className="k">Social</div>
                  <div className="v">{shortagesAvoided}</div>
                  <div className="d">shortage{shortagesAvoided === 1 ? "" : "s"} avoided before delivery</div>
                </div>
                <div className="tile">
                  <div className="k">Governance</div>
                  <div className="v">{scansDone} of {scansExpected}</div>
                  <div className="d">handovers scanned · {approvedCount} transfer{approvedCount === 1 ? "" : "s"} approved by a person</div>
                </div>
              </div>
              <span className="muted">kg and RM use placeholder assumptions ({KG_PER_SET} kg, RM {RM_PER_SET} per set).</span>
            </section>
          </div>
        </div>}

        <p className="footer-note">All people and figures are made up for the demo.{mode === "mock" ? " Running on the built-in mock backend." : ""}</p>
      </main>
    </>
  );
}
