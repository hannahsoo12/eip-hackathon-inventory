"use client";

import Link from "next/link";
import { ConnectionBar, DemoFooter, TopBar, WardPill } from "@/components/ui";
import { fmtTime } from "@/lib/derive";
import { useStore } from "@/lib/store";

// N1 · Pick ward
export default function NursePickWard() {
  const { wards, loaded, online } = useStore();
  return (
    <>
      <ConnectionBar />
      <main className="page">
        <TopBar tag="Nurse · Snap the shelf" title="Which ward?" sub="Tap your ward to count IV drip sets." back="/" />
        {!loaded && <p className="muted">{online ? "Loading wards…" : "No signal and no saved ward list yet. Reconnect to load wards."}</p>}
        {wards.map((w) => (
          <Link key={w.id} href={`/nurse/${encodeURIComponent(w.id)}`} className="ward-btn">
            <div>
              <div className="name">{w.name}</div>
              <div className="muted">
                {w.onHand} sets · last counted {fmtTime(w.lastCountedAt)}
              </div>
            </div>
            <WardPill ward={w} />
          </Link>
        ))}
      </main>
      <DemoFooter />
    </>
  );
}
