# MediMove API: what the phone app needs

For: backend (FastAPI + SQLite + WebSocket). From: phone UI (`web/`).
Status: draft, built from the UI as it works today against its mock backend. Anything marked **Decide** is open.

The phone app's TypeScript types are in `web/src/lib/types.ts`; the mock backend that plays the demo night is `web/src/lib/mock.ts`. If you change a field name here, change it there too.

## 1. Basics

| Item | Value |
| --- | --- |
| Base URL | Set on the phone as `NEXT_PUBLIC_API_URL`, e.g. `http://192.168.1.20:8000` (no trailing slash) |
| Format | JSON, field names in **camelCase** (use Pydantic `alias_generator=to_camel`, `populate_by_name=True`) |
| Times | ISO 8601 with timezone, e.g. `2026-12-08T23:00:00+08:00` |
| CORS | Allow the phone app's origin (`http://localhost:3000` and `http://<laptop-ip>:3000`); `allow_methods=["*"]`, `allow_headers=["*"]` |
| Auth | None for the demo. Runner is identified by `assignee` string. |

### Errors the phone understands

| Response | Phone does |
| --- | --- |
| 2xx | Success |
| 4xx | Shows "refused by server: <body text>" and **drops** the queued action. Use for real validation errors only (unknown ward, unknown task). |
| 5xx, timeout, no connection | Keeps the action queued and **retries** every 5 s and on reconnect |

Put a short human-readable message in the 4xx body (`{"detail": "Unknown ward WARD-X"}` is fine).

### Idempotency (important)

`POST /api/counts` and `POST /api/tasks/{id}/events` carry an `id` made on the phone (UUID). The phone **may send the same `id` more than once** (connection dropped after the server saved it). The server must:

- store processed ids (a `processed_events(id PRIMARY KEY)` table is enough),
- on a repeat id: change nothing and return `200` with the current object.

### Original times

`ts` in a count or task event is when the nurse or runner acted on the phone. When a phone was offline (the lift), it arrives minutes later. Save `ts` as the event time; use server time only for an audit "received at" column.

## 2. Data shapes

### Ward

```json
{
  "id": "WARD-B",
  "name": "Ward B",
  "item": "IV drip sets",
  "onHand": 40,
  "usagePerHour": 8,
  "hoursToDelivery": 8,
  "nextDeliveryLabel": "7:00 AM",
  "safeLevel": 16,
  "expiringQty": 0,
  "expiringInDays": 0,
  "lastCountedAt": "2026-12-08T23:00:00+08:00",
  "lastCountSource": "ai"
}
```

| Field | Meaning |
| --- | --- |
| `onHand` | Sets on the shelf now (last confirmed count, minus/plus transfers) |
| `usagePerHour` | Forecast burn rate. Ward C uses 2 a day → `0.0833` |
| `hoursToDelivery` | Hours from now until the next scheduled delivery |
| `nextDeliveryLabel` | Display text for that delivery time |
| `safeLevel` | A donor ward never goes below this |
| `expiringQty` | Sets in the batch(es) expiring soon |
| `expiringInDays` | Days until that batch expires |
| `lastCountSource` | `"ai"` (photo, confirmed by nurse), `"manual"` (typed), or `null` |

The phone computes its labels from these with the demo rules (`web/src/lib/derive.ts`):

- short before delivery = `max(0, ceil(usagePerHour × hoursToDelivery − onHand))` → Ward B: 8 × 8 − 40 = **24**
- expiring unused = `max(0, expiringQty − usagePerHour × 24 × expiringInDays)` → Ward C: 60 − 2 × 14 = **32**
- status: `low` if short > 0, else `expiring` if expiring unused > 0, else `ok`

**Decide:** if the decision engine computes these itself, add `shortBeforeDelivery` and `expiringUnused` to `Ward` and the phone will use them instead.

### Alert (simulated SMS)

```json
{
  "id": "a1",
  "wardId": "WARD-B",
  "channel": "sms",
  "simulated": true,
  "to": "Charge nurse, Ward B",
  "text": "Ward B may run out of IV drip sets at 4:00 AM, before the 7:00 AM delivery. 40 left, using 8 an hour. Last counted 11:00 PM.",
  "ts": "2026-12-08T23:00:05+08:00"
}
```

`simulated` is always `true`; no SMS is really sent. The text should carry the evidence (stock, rate, count time) so the reader can judge it.

### TransferTask

```json
{
  "id": "T-101",
  "item": "IV drip sets",
  "qty": 32,
  "fromWardId": "WARD-C",
  "toWardId": "WARD-B",
  "fromName": "Ward C",
  "toName": "Ward B",
  "reason": "Ward B may run out at 4:00 AM, before the 7:00 AM delivery (8 sets an hour, 40 left). Ward C has 32 sets that would expire unused in 14 days, and keeps 88 after the move, above its safe level of 60.",
  "status": "assigned",
  "priority": "urgent",
  "assignee": "Ravi (runner)",
  "approvedBy": "Supervisor Lim",
  "approvedAt": "2026-12-08T23:03:00+08:00",
  "createdAt": "2026-12-08T23:02:00+08:00",
  "pickedUpAt": null,
  "deliveredAt": null,
  "impact": { "shortBefore": 24, "shortAfter": 24, "setsSaved": 0 }
}
```

| Field | Meaning |
| --- | --- |
| `reason` | Plain-language reason from the AI explainer (Claude Haiku). Shown in full on the runner's phone. |
| `status` | `proposed` (waiting for the supervisor) → `assigned` → `in_transit` → `delivered` |
| `approvedBy`, `approvedAt` | Supervisor who approved and when; `null` while `proposed` |
| `impact` | Optional. Filled in as the task progresses; shown as "24 → 0" when delivered. If missing, the phone just shows "Delivered ✓". |

Runners never see `proposed` tasks: the runner app hides them, and the server should refuse pick-up or delivery events for them (`409`).

### VisionResult

```json
{ "count": 40, "confidence": 0.93, "model": "claude-haiku", "note": "2 boxes partly hidden" }
```

`model` is shown on the phone. Any value other than `"mock"` shows a "Claude Haiku" label. `note` is optional.

## 3. Endpoints

### `GET /api/wards` → `Ward[]`

All wards including the Central Store (`"STORE"`).

### `GET /api/alerts?wardId=WARD-B` → `Alert[]`

Newest first. `wardId` optional.

### `GET /api/tasks?assignee=Ravi%20(runner)` → `TransferTask[]`

`assignee` optional. Today the phone calls it without `assignee`.

### `POST /api/vision/count` → `VisionResult`

`multipart/form-data`:

| Part | Value |
| --- | --- |
| `wardId` | `WARD-B` |
| `photo` | JPEG, longest side ≤ 1280 px (the phone shrinks it first) |

This only **reads** the photo. It must **not** save a count; the nurse confirms or corrects first, then the phone calls `POST /api/counts`. Expect 1–3 s; the phone shows a spinner. If it fails (any error), the phone lets the nurse type the count instead.

Suggested prompt idea for Claude Haiku: count the IV drip set boxes visible on the shelf; reply with JSON `{"count": int, "confidence": 0..1, "note": str}`; say in `note` if boxes are hidden or the photo is unclear.

### `POST /api/counts` → `Ward` (updated)

```json
{
  "id": "6f1c…",
  "wardId": "WARD-B",
  "qty": 40,
  "source": "ai",
  "aiCount": 40,
  "ts": "2026-12-08T23:00:00+08:00",
  "deviceId": "phone-1a2b3c4d"
}
```

`aiCount` is what the AI said (`null` for a typed count); `qty` is what the nurse confirmed. Keep both: the difference is useful evidence.

Server does:

1. Set `onHand = qty`, `lastCountedAt = ts`, `lastCountSource = source`.
2. Run the decision engine for that ward. If it will be short before delivery:
   - create an `Alert` and broadcast `alert.created`;
   - if there is no open task to this ward, pick a donor (below) and create a `TransferTask` with `status: "proposed"`, `approvedBy: null`, then broadcast `task.updated`. It waits on the supervisor dashboard until approved.
3. Broadcast `ward.updated`.

Donor rule used by the mock (match or improve):

- candidates: wards other than the target and the store;
- spare = `min(expiringUnused, onHand − safeLevel)`;
- choose the ward with the largest spare that covers the shortfall; `qty = spare`;
- if none can, take `qty = shortfall` from `STORE` and say so in `reason`.

### `POST /api/tasks/{taskId}/approve` → `TransferTask` (updated)

Sent by the supervisor dashboard.

```json
{ "id": "c3d4…", "taskId": "T-101", "approvedBy": "Supervisor Lim", "ts": "2026-12-08T23:03:00+08:00" }
```

| Task before | Server does |
| --- | --- |
| `proposed` | `status = assigned`, `approvedBy`, `approvedAt = ts`; log it; broadcast `task.updated` (this is what makes it appear on the runner's phone) |
| anything else | No change, return the task (`200`) |

Unknown task → `404`. Same idempotency rule on `id`.

### `POST /api/tasks/{taskId}/events` → `TransferTask` (updated)

```json
{
  "id": "9a7e…",
  "taskId": "T-101",
  "type": "pickup",
  "ts": "2026-12-08T23:10:00+08:00",
  "deviceId": "phone-5e6f7a8b",
  "scanSimulated": true
}
```

`type` is `pickup` or `deliver`. `scanSimulated` is always `true` today (buttons stand in for QR scans).

| Event | Task before | Server does |
| --- | --- | --- |
| `pickup` | `assigned` | `status = in_transit`, `pickedUpAt = ts`; donor `onHand −= qty`; donor `expiringQty −= qty` (oldest batch goes first); `impact.setsSaved = min(qty, donor expiring unused before the move)` |
| `deliver` | `in_transit` | `status = delivered`, `deliveredAt = ts`; target `onHand += qty`; `impact.shortAfter` = target's new shortfall |
| `deliver` | `assigned` | Treat as pickup then deliver (a missed pickup scan is not an error) |
| any | `proposed` | `409` "This transfer is not approved yet" |
| any | `delivered` | No change, return the task (`200`) |

Broadcast `ward.updated` for each ward changed, then `task.updated`. Log every event (who, what, from, to, `ts`) for the audit trail.

## 4. WebSocket `GET /ws`

One connection per phone. Server → phone only; the phone sends nothing. Each message is one JSON object:

```json
{ "type": "task.updated", "task": { …TransferTask } }
{ "type": "ward.updated", "ward": { …Ward } }
{ "type": "alert.created", "alert": { …Alert } }
```

- Broadcast to all connected clients (phones and the dashboard).
- The phone reconnects by itself (1 s, doubling to 10 s) and reloads `/api/wards`, `/api/alerts` and `/api/tasks` after each reconnect, so missed messages are fine. No replay needed.
- Optional: `{ "type": "reset" }` after a demo reset makes every phone reload.

## 5. Demo seed data (11:00 PM)

These match the demo plan ("Ward B 24 short → 0"). All figures are made up.

| id | name | onHand | usagePerHour | safeLevel | expiringQty | expiringInDays | hoursToDelivery |
| --- | --- | --- | --- | --- | --- | --- | --- |
| WARD-A | Ward A | 60 | 3 | 20 | 0 | 0 | 8 |
| WARD-B | Ward B | 64 (record; photo will show 40) | 8 | 16 | 0 | 0 | 8 |
| WARD-C | Ward C | 120 | 0.0833 (2 a day) | 60 | 60 | 14 | 8 |
| STORE | Central Store | 200 | 0 | 50 | 0 | 0 | 8 |

Expected run:

| Step | Ward B onHand | B short | Ward C onHand | C expiring unused |
| --- | --- | --- | --- | --- |
| Seed | 64 | 0 | 120 | 32 |
| Nurse confirms 40 | 40 | **24** | 120 | 32 |
| Runner picks up 32 | 40 | 24 | 88 | 0 |
| Runner delivers | 72 | **0** | 88 | 0 |

After delivery Ward B lasts 72 ÷ 8 = 9 h → until 8 AM, past the 7 AM delivery.

**Decide:** a `POST /api/demo/reset` to restore this seed between rehearsals (the phone has a reset button in mock mode; it can call this in live mode).

## 6. Pydantic starting point

```python
from typing import Literal, Optional
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

class Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

class Ward(Camel):
    id: str; name: str; item: str
    on_hand: int; usage_per_hour: float
    hours_to_delivery: float; next_delivery_label: str
    safe_level: int; expiring_qty: int; expiring_in_days: int
    last_counted_at: Optional[str] = None
    last_count_source: Optional[Literal["ai", "manual"]] = None

class Alert(Camel):
    id: str; ward_id: str; to: str; text: str; ts: str
    channel: Literal["sms"] = "sms"; simulated: Literal[True] = True

class Impact(Camel):
    short_before: int; short_after: int; sets_saved: int

class TransferTask(Camel):
    id: str; item: str; qty: int
    from_ward_id: str; to_ward_id: str; from_name: str; to_name: str
    reason: str
    status: Literal["proposed", "assigned", "in_transit", "delivered"]
    priority: Literal["urgent", "normal"]
    assignee: str; approved_by: Optional[str] = None; approved_at: Optional[str] = None
    created_at: str; picked_up_at: Optional[str] = None; delivered_at: Optional[str] = None
    impact: Optional[Impact] = None

class VisionResult(Camel):
    count: int; confidence: float; model: str; note: Optional[str] = None

class CountInput(Camel):
    id: str; ward_id: str; qty: int
    source: Literal["ai", "manual"]; ai_count: Optional[int] = None
    ts: str; device_id: str

class ApproveInput(Camel):
    id: str; task_id: str; approved_by: str; ts: str

class TaskEventInput(Camel):
    id: str; task_id: str; type: Literal["pickup", "deliver"]
    ts: str; device_id: str; scan_simulated: bool = True
```

Return models with `response_model_by_alias=True` (FastAPI's default) so the JSON is camelCase.

## 7. Quick check once it is running

```powershell
curl.exe http://localhost:8000/api/wards
curl.exe -X POST http://localhost:8000/api/counts -H "Content-Type: application/json" -d '{\"id\":\"t1\",\"wardId\":\"WARD-B\",\"qty\":40,\"source\":\"manual\",\"aiCount\":null,\"ts\":\"2026-12-08T23:00:00+08:00\",\"deviceId\":\"test\"}'
curl.exe http://localhost:8000/api/tasks
```

Then send the same count again (same `id`): nothing should change and no second task should appear. Finally set `NEXT_PUBLIC_API_URL` in `web/.env.local`, rebuild, and run the demo from the phone.

## 8. Open decisions

1. Backend computes `shortBeforeDelivery` / `expiringUnused`, or the phone keeps computing them?
2. Add `POST /api/demo/reset`? And `POST /api/demo/spike` (sets Ward B to 40, as the nurse's photo does) so the dashboard's "Replay demand spike" button works in live mode? Today that button only appears in mock mode.
3. Last seen: the dashboard derives it from the latest scan (`pickedUpAt` + `fromName`). Add a `lastSeen` field if the backend learns more (e.g. checkpoint scans).
4. Delay: the dashboard flags a run as "Delayed" after 12 min in transit (5 min expected + 7 min margin). Move that rule to the backend if you want an alert for it.

Settled: runners never see `proposed` tasks; the supervisor approves on the dashboard (`/dashboard`).
