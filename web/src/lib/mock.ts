// Mock backend used when NEXT_PUBLIC_API_URL is not set.
// It plays the night-shift story from the demo plan, entirely inside the browser.
// State is kept in localStorage and shared between tabs with BroadcastChannel,
// so a "nurse" tab and a "runner" tab on one laptop see each other's actions live.
// All people, wards and figures are made up for the demo.

import type { Backend, LinkState } from "./api";
import type { Alert, ApproveInput, CountInput, LiveMessage, TaskEventInput, TransferTask, Ward } from "./types";
import { RejectedError } from "./errors";
import { expiringUnused, fmtTime, runoutLabel, shortBeforeDelivery, uid } from "./derive";

const KEY = "medimove-mock-v1";
const CHANNEL = "medimove-mock";
const RUNNER = "Ravi (runner)";

interface MockState {
  clockStart: number; // real ms when the demo clock read 11:00 PM
  demoBase: number; // ms of 11:00 PM on the demo night
  wards: Ward[];
  alerts: Alert[];
  tasks: TransferTask[];
  seenEventIds: string[];
}

function demoNow(s: MockState): string {
  return new Date(s.demoBase + (Date.now() - s.clockStart)).toISOString();
}

function seed(): MockState {
  const base = new Date();
  base.setHours(23, 0, 0, 0);
  const at = (h: number, m = 0) => {
    const d = new Date(base);
    d.setHours(h, m, 0, 0);
    return d.toISOString();
  };
  const common = { item: "IV drip sets", hoursToDelivery: 8, nextDeliveryLabel: "7:00 AM" };
  return {
    clockStart: Date.now(),
    demoBase: base.getTime(),
    alerts: [],
    tasks: [],
    seenEventIds: [],
    wards: [
      { id: "WARD-A", name: "Ward A", ...common, onHand: 60, usagePerHour: 3, safeLevel: 20, expiringQty: 0, expiringInDays: 0, lastCountedAt: at(21, 30), lastCountSource: "manual" },
      // Ward B's record says 64 (just enough). The nurse's photo will show only 40: usage has spiked.
      { id: "WARD-B", name: "Ward B", ...common, onHand: 64, usagePerHour: 8, safeLevel: 16, expiringQty: 0, expiringInDays: 0, lastCountedAt: at(19, 0), lastCountSource: "manual" },
      // Ward C: 120 sets, uses 2 a day, 60 expire in 14 days → 32 would expire unused.
      { id: "WARD-C", name: "Ward C", ...common, onHand: 120, usagePerHour: 2 / 24, safeLevel: 60, expiringQty: 60, expiringInDays: 14, lastCountedAt: at(22, 10), lastCountSource: "ai" },
      { id: "STORE", name: "Central Store", ...common, onHand: 200, usagePerHour: 0, safeLevel: 50, expiringQty: 0, expiringInDays: 0, lastCountedAt: at(18, 0), lastCountSource: "manual" },
    ],
  };
}

function load(): MockState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as MockState;
  } catch {
    /* fall through to a fresh seed */
  }
  const s = seed();
  save(s);
  return s;
}

function save(s: MockState) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked: state lives only in this tab */
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createMockBackend(): Backend {
  const local = new Set<(m: LiveMessage) => void>();
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;

  function emit(m: LiveMessage) {
    local.forEach((fn) => fn(m));
    channel?.postMessage(m);
  }

  function mutate<T>(fn: (s: MockState) => T): T {
    const s = load();
    const out = fn(s);
    save(s);
    return out;
  }

  /** Decision engine stand-in: shortage + donor ward with expiring surplus → transfer task. */
  function planTransfer(s: MockState, target: Ward) {
    const short = shortBeforeDelivery(target);
    if (short <= 0) return;
    const now = demoNow(s);

    const alert: Alert = {
      id: uid(),
      wardId: target.id,
      channel: "sms",
      simulated: true,
      to: `Charge nurse, ${target.name}`,
      text: `${target.name} may run out of IV drip sets at ${runoutLabel(target, now)}, before the ${target.nextDeliveryLabel} delivery. ${target.onHand} left, using ${target.usagePerHour} an hour. Last counted ${fmtTime(target.lastCountedAt)}.`,
      ts: now,
    };
    s.alerts.unshift(alert);
    emit({ type: "alert.created", alert });

    if (s.tasks.some((t) => t.toWardId === target.id && t.status !== "delivered")) return;
    const donor = s.wards
      .filter((w) => w.id !== target.id && w.id !== "STORE")
      .map((w) => ({ w, spare: Math.min(expiringUnused(w), w.onHand - w.safeLevel) }))
      .filter((d) => d.spare >= short)
      .sort((a, b) => b.spare - a.spare)[0];
    const from = donor?.w ?? s.wards.find((w) => w.id === "STORE")!;
    const qty = donor ? donor.spare : short;
    const reason = donor
      ? `${target.name} may run out at ${runoutLabel(target, now)}, before the ${target.nextDeliveryLabel} delivery (${target.usagePerHour} sets an hour, ${target.onHand} left). ${from.name} has ${qty} sets that would expire unused in ${from.expiringInDays} days, and keeps ${from.onHand - qty} after the move, above its safe level of ${from.safeLevel}.`
      : `${target.name} may run out at ${runoutLabel(target, now)}. No ward can spare stock safely, so this comes from the Central Store.`;

    const task: TransferTask = {
      id: `T-${String(s.tasks.length + 101)}`,
      item: target.item,
      qty,
      fromWardId: from.id,
      toWardId: target.id,
      fromName: from.name,
      toName: target.name,
      reason,
      status: "proposed",
      priority: "urgent",
      assignee: RUNNER,
      approvedBy: null,
      approvedAt: null,
      createdAt: now,
      pickedUpAt: null,
      deliveredAt: null,
      impact: { shortBefore: short, shortAfter: short, setsSaved: 0 },
    };
    s.tasks.unshift(task);
    emit({ type: "task.updated", task });
  }

  return {
    mode: "mock",
    now: () => demoNow(load()),
    async getWards() {
      await wait(150);
      return load().wards;
    },
    async getAlerts(wardId) {
      await wait(100);
      return load().alerts.filter((a) => !wardId || a.wardId === wardId);
    },
    async getTasks(assignee) {
      await wait(150);
      return load().tasks.filter((t) => !assignee || t.assignee === assignee);
    },
    async visionCount(wardId) {
      await wait(1400);
      const s = load();
      const w = s.wards.find((x) => x.id === wardId);
      // Demo script: Ward B's shelf photo shows 40 sets. Other wards read back their record.
      const count = wardId === "WARD-B" && w && w.onHand === 64 ? 40 : w?.onHand ?? 0;
      return { count, confidence: 0.93, model: "mock", note: "Mock vision: backend not connected" };
    },
    async saveCount(input: CountInput) {
      await wait(250);
      return mutate((s) => {
        const w = s.wards.find((x) => x.id === input.wardId);
        if (!w) throw new RejectedError(404, "Unknown ward");
        if (!s.seenEventIds.includes(input.id)) {
          s.seenEventIds.push(input.id);
          w.onHand = input.qty;
          w.lastCountedAt = input.ts;
          w.lastCountSource = input.source;
          emit({ type: "ward.updated", ward: w });
          planTransfer(s, w);
        }
        return w;
      });
    },
    async postTaskEvent(input: TaskEventInput) {
      await wait(250);
      return mutate((s) => {
        const t = s.tasks.find((x) => x.id === input.taskId);
        if (!t) throw new RejectedError(404, "Unknown task");
        if (s.seenEventIds.includes(input.id)) return t;
        if (t.status === "proposed") throw new RejectedError(409, "This transfer is not approved yet");
        s.seenEventIds.push(input.id);
        const from = s.wards.find((w) => w.id === t.fromWardId)!;
        const to = s.wards.find((w) => w.id === t.toWardId)!;

        if (t.status === "assigned") {
          // Delivered without a pickup scan still counts as picked up.
          t.status = "in_transit";
          t.pickedUpAt = input.ts;
          const saved = Math.min(t.qty, expiringUnused(from));
          from.onHand -= t.qty;
          from.expiringQty = Math.max(0, from.expiringQty - t.qty); // oldest batch goes first
          if (t.impact) t.impact.setsSaved = saved;
          emit({ type: "ward.updated", ward: from });
        }
        if (input.type === "deliver" && t.status === "in_transit") {
          t.status = "delivered";
          t.deliveredAt = input.ts;
          to.onHand += t.qty;
          if (t.impact) t.impact.shortAfter = shortBeforeDelivery(to);
          emit({ type: "ward.updated", ward: to });
        }
        emit({ type: "task.updated", task: t });
        return t;
      });
    },
    async approveTask(input: ApproveInput) {
      await wait(250);
      return mutate((s) => {
        const t = s.tasks.find((x) => x.id === input.taskId);
        if (!t) throw new RejectedError(404, "Unknown task");
        if (t.status === "proposed" && !s.seenEventIds.includes(input.id)) {
          s.seenEventIds.push(input.id);
          t.status = "assigned";
          t.approvedBy = input.approvedBy;
          t.approvedAt = input.ts;
          emit({ type: "task.updated", task: t });
        }
        return t;
      });
    },
    async replaySpike() {
      // Same as the nurse's shelf photo in the demo script: Ward B really has 40, not 64.
      await this.saveCount({
        id: uid(),
        wardId: "WARD-B",
        qty: 40,
        source: "ai",
        aiCount: 40,
        ts: demoNow(load()),
        deviceId: "demo-simulator",
      });
    },
    subscribe(onMessage, onState: (s: LinkState) => void) {
      local.add(onMessage);
      const onChannel = (e: MessageEvent<LiveMessage>) => onMessage(e.data);
      channel?.addEventListener("message", onChannel);
      onState("open");
      return () => {
        local.delete(onMessage);
        channel?.removeEventListener("message", onChannel);
      };
    },
    async reset() {
      save(seed());
      emit({ type: "reset" });
    },
  };
}
