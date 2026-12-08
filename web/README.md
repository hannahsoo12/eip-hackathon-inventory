# MediMove phone app (nurse + runner)

Mobile-first Next.js PWA for the AI NXT 2026 demo. Two screens sets:

| Route | Screen |
| --- | --- |
| `/` | Pick role |
| `/nurse` | N1 Pick ward |
| `/nurse/[ward]` | N2 Capture (camera, upload or type) → N3 Check the AI count |
| `/nurse/[ward]/status` | N4 Ward status + simulated SMS alert |
| `/runner` | R1 Task list (live) |
| `/runner/[task]` | R2 Pick up / Delivered (QR scan simulated) |
| `/dashboard` | Supervisor: live map, alert, approve the transfer, last seen, before/after, rescue scoreboard, audit log (laptop-sized; also works on a phone) |

Demo order (mock mode, three tabs): dashboard → nurse counts Ward B (or "Replay Ward B demand spike") → approve on dashboard → runner picks up → "Simulate offline" → delivered → "Go online" → dashboard shows 24 → 0.

## Run

```powershell
cd web
npm install
npm run dev        # http://localhost:3000, open at phone width (375 px)
```

On this PC, Windows Application Control blocks Next.js's native compiler, so the scripts use
webpack (`--webpack`) and the WebAssembly compiler (`@next/swc-wasm-nodejs`, linked by the
`postinstall` script). Builds are slower but identical. On machines without that policy it still works.

For phones on the same hotspot: `npm run dev -- -H 0.0.0.0`, then open `http://<laptop-ip>:3000`.
The offline service worker only registers in a production build: `npm run build; npm start`.

## Mock mode vs. real backend

With no `NEXT_PUBLIC_API_URL` the app runs a **built-in mock backend** with the demo-night data
(Ward B 64 on record → photo shows 40 → 24 short before the 7 AM delivery; Ward C has 32 sets
that would expire). State is shared between tabs on the same browser, so a nurse tab and a
runner tab update each other live. "Reset demo to 11:00 PM" is in the footer.

To use the FastAPI backend, copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_API_URL`.

## API contract the UI expects (confirm with backend)

Full spec for the backend, with examples, demo seed data and open decisions: [`docs/API.md`](../docs/API.md).
Types are in `src/lib/types.ts`.

| Method | Path | Body / query | Returns |
| --- | --- | --- | --- |
| GET | `/api/wards` | | `Ward[]` |
| GET | `/api/alerts` | `?wardId=` optional | `Alert[]` (newest first, `simulated: true`) |
| GET | `/api/tasks` | `?assignee=` optional | `TransferTask[]` |
| POST | `/api/vision/count` | multipart: `wardId`, `photo` (JPEG ≤1280 px) | `VisionResult` (Claude Haiku) |
| POST | `/api/counts` | `CountInput` JSON | updated `Ward` |
| POST | `/api/tasks/{id}/events` | `TaskEventInput` JSON (`pickup` / `deliver`) | updated `TransferTask` |
| WS | `/ws` | | `{type:"task.updated",task}`, `{type:"ward.updated",ward}`, `{type:"alert.created",alert}` |

Rules the phone relies on:

- `id` in `CountInput` and `TaskEventInput` is generated on the phone. **The server must ignore an id it has already seen** (the phone may resend after a dropped connection).
- `ts` is the time the nurse/runner acted, possibly minutes before it arrives. Store it as the event time.
- `deliver` on a task that was never picked up counts as pick-up + deliver.
- 5xx and network errors are retried; 4xx is shown to the user and dropped from the queue.
- CORS must allow the phone's origin.

## Offline

Every count and scan goes into an IndexedDB outbox (`src/lib/outbox.ts`) first, then is sent in order.
The bar at the top shows Online / No signal / "N pending"; **Simulate offline** stops this tab's
network traffic and live updates so the lift scene can be shown without airplane mode.
