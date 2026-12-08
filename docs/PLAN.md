# MediMove: Hospital Inventory (AI NXT 2026)

AI + 5G prototype for hospital inventory. Staff scan QR codes or snap a shelf photo for AI counting. Scans are saved offline in dead zones and sync over 5G. A live floor map shows stock status, expiring items and where assets were last seen.

- Build time: 2.5 days
- Judging: meaningful AI, purposeful 5G, practical value; extra weight on sustainability

## Problem

Medical supplies and shared equipment (wheelchairs, IV pumps, trolleys) move between the Central Store, Pharmacy, ED, wards and OT all day, but nobody can see stock levels or asset locations right now. Nurses lose time searching, shortages surface only when a ward runs out, and items expire unnoticed.

## Users

- Nurses and porters: scan, count, carry out tasks (mobile app)
- Supply officers: plan and allocate (dashboard)

## My scope

1. Mobile UI/UX (PWA, Next.js)
2. QR scanning
3. AI vision (shelf count)
4. Dashboard and stock map
5. Offline saving and sync

### 1. Mobile UI/UX

Screens (see `ui-preview/`): Home, Scan QR, AI count, Item detail, Tasks, Sync. Large touch targets (staff wear gloves), one-handed use.

### 2. QR scanning

- Two QR types: zone tags (`ZONE:WARD-3A`) and item/asset tags (ID, batch, expiry)
- Flow: scan zone, then scan items; each scan becomes one event
- Library: native `BarcodeDetector`, fallback `html5-qrcode` / ZXing

### 3. AI vision

- One use case: photo of a shelf, AI counts boxes, compares to par level, flags low stock
- Online: vision LLM or Tencent Cloud vision; use 3–4 real demo items
- Offline: photo is queued and counted when 5G is back
- Staff can correct the count

### 4. Dashboard and stock map

- Simple floor plan, each zone coloured by status (OK / Low / Critical / No signal)
- Asset pins at last-seen zone; click a zone for items, dwell time, expiring batches
- Live updates over WebSocket

### 5. Offline saving

- IndexedDB (Dexie) + service worker
- Every scan goes to an append-only outbox (id, timestamp, device), so sync has no conflicts
- "N pending" badge, auto-sync when connection returns
- 5G story: basement, OT and lifts are dead zones; data is never lost and syncs instantly when 5G returns. Demo by toggling airplane mode.

## Event format (agree with team on day 1)

```json
{ "id": "uuid", "type": "scan|count|move", "itemId": "GLV-M-01",
  "zoneId": "WARD-3A", "qty": 12, "ts": "2026-12-08T09:00:00Z", "deviceId": "..." }
```

## Edge cases

- Briefly blocked tag: show last-seen zone, don't mark lost
- Planned bulk transfer is not a sudden stockout
- Redistribution never empties a busy donor ward
- Offline in OT / basement: save on phone, sync when 5G returns

## Impact metrics (before vs after)

- Item search time
- How early the stockout warning arrives
- Use of idle assets
- Fewer expired, lost or over-ordered items

## Demo script

1. Live map of all hospital zones
2. Demand spike in ED, early shortage warning
3. Redistribution task to porter; offline scan syncs over 5G
4. Expiring items flagged, waste goes down

## 2.5-day timeline

| Day | Work |
| --- | --- |
| Day 1 | Event schema, mobile screens, QR scan, offline outbox + sync |
| Day 2 | Live dashboard map, AI vision count |
| Day 3 (half) | Demo data, UI polish, rehearse airplane-mode demo |

If time runs short: cut AI vision first (count one item type only), then asset pins. Never cut QR or offline: they carry the demo.
