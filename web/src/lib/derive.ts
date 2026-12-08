import type { Ward, WardStatus } from "./types";

// Simple demo rules from the demo plan. The backend's decision engine is the source of truth;
// these only turn the numbers it sends into labels on the phone.

/** Sets the ward will be short before the next delivery arrives. 40 sets, 8/h, 8 h → 24 short. */
export function shortBeforeDelivery(w: Ward): number {
  return Math.max(0, Math.ceil(w.usagePerHour * w.hoursToDelivery - w.onHand));
}

/** Sets in the expiring batch that will not be used before they expire. 60 − 2/day × 14 = 32. */
export function expiringUnused(w: Ward): number {
  const useBeforeExpiry = w.usagePerHour * 24 * w.expiringInDays;
  return Math.max(0, Math.round(w.expiringQty - useBeforeExpiry));
}

export function hoursLeft(w: Ward): number {
  return w.usagePerHour > 0 ? w.onHand / w.usagePerHour : Infinity;
}

export function wardStatus(w: Ward): WardStatus {
  if (shortBeforeDelivery(w) > 0) return "low";
  if (expiringUnused(w) > 0) return "expiring";
  return "ok";
}

export const statusLabel: Record<WardStatus, string> = {
  ok: "OK",
  low: "Low stock",
  expiring: "Expiring",
};

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase();
}

/** Clock time when stock runs out, counted from `nowIso`. */
export function runoutLabel(w: Ward, nowIso: string): string {
  const h = hoursLeft(w);
  if (!isFinite(h)) return "No usage";
  if (h > 72) return `${Math.round(h / 24)} days`;
  return fmtTime(new Date(new Date(nowIso).getTime() + h * 3600_000).toISOString());
}

export function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * One id per browser tab (kept across reloads of that tab). On a real phone that is one
 * device; in a one-laptop demo each tab behaves as its own phone, so a "nurse" tab that is
 * online never sends the queued scans of a "runner" tab that is offline.
 */
export function deviceId(): string {
  try {
    let id = sessionStorage.getItem("medimove-device");
    if (!id) {
      id = `phone-${uid().slice(0, 8)}`;
      sessionStorage.setItem("medimove-device", id);
    }
    return id;
  } catch {
    return "phone-unknown";
  }
}
