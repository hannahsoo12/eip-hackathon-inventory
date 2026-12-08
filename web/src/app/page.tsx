"use client";

import Link from "next/link";
import { ConnectionBar, DemoFooter } from "@/components/ui";

export default function Home() {
  return (
    <>
      <ConnectionBar />
      <main className="page">
        <header className="top">
          <div>
            <div className="role-tag">MediMove · night shift</div>
            <h1>Who is using this phone?</h1>
            <div className="sub">IV drip sets, moved before they run out or expire.</div>
          </div>
        </header>

        <Link href="/nurse" className="card" style={{ gap: 6 }}>
          <span className="role-tag">Nurse</span>
          <span style={{ fontSize: 24, fontWeight: 800 }}>Snap the shelf</span>
          <span className="muted">Count your ward's drip sets with a photo or by hand.</span>
        </Link>

        <Link href="/runner" className="card" style={{ gap: 6 }}>
          <span className="role-tag">Runner</span>
          <span style={{ fontSize: 24, fontWeight: 800 }}>Deliver the rescue</span>
          <span className="muted">See your transfer tasks and mark pick-up and delivery.</span>
        </Link>
        <Link href="/dashboard" className="card" style={{ gap: 6 }}>
          <span className="role-tag">Supervisor</span>
          <span style={{ fontSize: 24, fontWeight: 800 }}>Approve the move</span>
          <span className="muted">Live map, alerts, approvals and the rescue scoreboard. Best on a laptop.</span>
        </Link>
      </main>
      <DemoFooter />
    </>
  );
}
