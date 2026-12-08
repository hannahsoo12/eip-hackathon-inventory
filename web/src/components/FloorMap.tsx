"use client";

import { fmtTime, statusLabel, wardStatus } from "@/lib/derive";
import type { TransferTask, Ward, WardStatus } from "@/lib/types";

// Simple Level 3 floor plan. Zones are placed by ward id; unknown wards are skipped.
const ZONES: Record<string, { x: number; y: number; w: number; h: number }> = {
  "WARD-A": { x: 20, y: 20, w: 180, h: 130 },
  "WARD-B": { x: 230, y: 20, w: 180, h: 130 },
  "WARD-C": { x: 440, y: 20, w: 180, h: 130 },
  STORE: { x: 20, y: 230, w: 260, h: 130 },
};
const CORRIDOR_Y = 190;

const FILL: Record<WardStatus, { bg: string; line: string; ink: string }> = {
  ok: { bg: "#dcfce7", line: "#16a34a", ink: "#14532d" },
  low: { bg: "#fee2e2", line: "#dc2626", ink: "#8f1414" },
  expiring: { bg: "#fef3c7", line: "#d97706", ink: "#7a3307" },
};

function door(id: string) {
  const z = ZONES[id];
  if (!z) return null;
  const x = z.x + z.w / 2;
  const y = z.y < CORRIDOR_Y ? z.y + z.h : z.y; // wards open downwards, the store upwards
  return { x, y };
}

export function FloorMap({ wards, task }: { wards: Ward[]; task?: TransferTask }) {
  const from = task ? door(task.fromWardId) : null;
  const to = task ? door(task.toWardId) : null;
  const path = from && to ? `M${from.x},${from.y} L${from.x},${CORRIDOR_Y} L${to.x},${CORRIDOR_Y} L${to.x},${to.y}` : null;
  const pathStyle =
    task?.status === "delivered"
      ? { stroke: "#15803d", dash: undefined, cls: "" }
      : task?.status === "in_transit"
        ? { stroke: "#0b6e75", dash: "14 10", cls: "flow" }
        : { stroke: "#64748b", dash: "6 8", cls: "" };

  return (
    <svg viewBox="0 0 640 380" role="img" aria-label="Level 3 floor plan with ward stock status">
      <rect x="0" y="0" width="640" height="380" rx="14" fill="#f8fafc" />
      {/* Corridor and lift */}
      <rect x="20" y={CORRIDOR_Y - 20} width="600" height="40" rx="8" fill="#e5e9ef" />
      <text x="32" y={CORRIDOR_Y + 5} fontSize="12" fill="#3b4658" fontWeight="600">
        Corridor · Level 3
      </text>
      <rect x="440" y="230" width="90" height="90" rx="10" fill="#eef1f5" stroke="#9aa6b5" strokeWidth="2" strokeDasharray="5 5" />
      <text x="485" y="270" textAnchor="middle" fontSize="13" fill="#3b4658" fontWeight="700">Lift L3</text>
      <text x="485" y="288" textAnchor="middle" fontSize="11" fill="#3b4658">weak signal</text>

      {wards.map((w) => {
        const z = ZONES[w.id];
        if (!z) return null;
        const s = wardStatus(w);
        const c = FILL[s];
        return (
          <g key={w.id}>
            <rect x={z.x} y={z.y} width={z.w} height={z.h} rx="12" fill={c.bg} stroke={c.line} strokeWidth={s === "ok" ? 2 : 4} />
            <text x={z.x + 14} y={z.y + 30} fontSize="19" fontWeight="800" fill="#0b1220">{w.name}</text>
            <text x={z.x + 14} y={z.y + 64} fontSize="30" fontWeight="850" fill={c.ink}>{w.onHand}</text>
            <text x={z.x + 14 + String(w.onHand).length * 18 + 6} y={z.y + 64} fontSize="13" fill="#3b4658">sets</text>
            <text x={z.x + 14} y={z.y + 94} fontSize="14" fontWeight="800" fill={c.ink}>
              {s === "low" ? "⚠ " : s === "expiring" ? "⏳ " : "✓ "}
              {statusLabel[s]}
            </text>
            <text x={z.x + 14} y={z.y + 116} fontSize="11" fill="#3b4658">counted {fmtTime(w.lastCountedAt)}</text>
          </g>
        );
      })}

      {path && task && (
        <g>
          <path d={path} fill="none" stroke={pathStyle.stroke} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={pathStyle.dash} className={pathStyle.cls} />
          <circle cx={to!.x} cy={to!.y} r="7" fill={pathStyle.stroke} />
          <text x={(from!.x + to!.x) / 2} y={CORRIDOR_Y + 22} textAnchor="middle" fontSize="13" fontWeight="800" fill={pathStyle.stroke} stroke="#f8fafc" strokeWidth="4" paintOrder="stroke">
            {task.qty} sets {task.fromName} → {task.toName}
            {task.status === "proposed" ? " (proposed)" : ""}
          </text>
          {task.status === "in_transit" && (
            <g>
              <circle cx={from!.x} cy={CORRIDOR_Y} r="11" fill="#0b6e75" stroke="#fff" strokeWidth="3" />
              <text x={from!.x} y={CORRIDOR_Y + 4} textAnchor="middle" fontSize="11" fontWeight="800" fill="#fff">R</text>
            </g>
          )}
        </g>
      )}
    </svg>
  );
}
