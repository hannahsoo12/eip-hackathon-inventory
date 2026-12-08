// Shared shapes between the phone UI and the FastAPI backend.
// The real backend should return these field names (see web/README.md, "API contract").

export type WardId = string; // "WARD-A", "WARD-B", "WARD-C", "STORE"

export interface Ward {
  id: WardId;
  name: string; // "Ward B"
  item: string; // "IV drip sets"
  onHand: number; // sets on the shelf right now
  usagePerHour: number; // forecast burn rate
  hoursToDelivery: number; // hours until the next scheduled delivery
  nextDeliveryLabel: string; // "7:00 AM"
  safeLevel: number; // donor wards never go below this
  expiringQty: number; // sets in batches expiring soon
  expiringInDays: number; // days until that batch expires
  lastCountedAt: string | null; // ISO time
  lastCountSource: "ai" | "manual" | null;
}

export type WardStatus = "ok" | "low" | "expiring";

export interface Alert {
  id: string;
  wardId: WardId;
  channel: "sms";
  simulated: true; // SMS is never really sent in the prototype
  to: string; // "Charge nurse, Ward B"
  text: string;
  ts: string;
}

/** proposed: waiting for the supervisor. Runners only see tasks from "assigned" on. */
export type TaskStatus = "proposed" | "assigned" | "in_transit" | "delivered";

export interface TransferTask {
  id: string;
  item: string;
  qty: number;
  fromWardId: WardId;
  toWardId: WardId;
  fromName: string;
  toName: string;
  reason: string; // plain-language reason from the AI explainer
  status: TaskStatus;
  priority: "urgent" | "normal";
  assignee: string;
  approvedBy: string | null;
  approvedAt?: string | null;
  createdAt: string;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  impact?: { shortBefore: number; shortAfter: number; setsSaved: number };
}

export interface VisionResult {
  count: number;
  confidence: number; // 0..1
  model: string; // "claude-haiku-..." or "mock"
  note?: string;
}

export interface CountInput {
  id: string; // client-generated, makes retries idempotent
  wardId: WardId;
  qty: number;
  source: "ai" | "manual";
  aiCount: number | null;
  ts: string;
  deviceId: string;
}

export interface TaskEventInput {
  id: string; // client-generated, makes retries idempotent
  taskId: string;
  type: "pickup" | "deliver";
  ts: string; // original time on the phone, kept when synced late
  deviceId: string;
  scanSimulated: true;
}

export interface ApproveInput {
  id: string; // client-generated, makes retries idempotent
  taskId: string;
  approvedBy: string;
  ts: string;
}

export type LiveMessage =
  | { type: "task.updated"; task: TransferTask }
  | { type: "ward.updated"; ward: Ward }
  | { type: "alert.created"; alert: Alert }
  | { type: "reset" };
