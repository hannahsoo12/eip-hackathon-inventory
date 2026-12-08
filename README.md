# MediMove

Hospital inventory prototype for AI NXT 2026: QR scanning, AI shelf counting, offline sync over 5G, and a live stock map.

## Folders

- `web/` — the working app (Next.js PWA): nurse "Snap the shelf", runner "Deliver the rescue", supervisor dashboard. Runs on a built-in mock backend until the FastAPI URL is set. See `web/README.md`.
- `docs/API.md` — API contract the app expects from the FastAPI backend
- `docs/PLAN.md` — plan, scope, event format, timeline
- `ui-preview/` — standalone HTML of each screen; open `home.html` in a browser and click through. Starting point for the PWA.
- `design-source/` — the original design canvas files (`.dc.html` + `canvas.json`); they need the Claude design canvas to render.

Screen data (items, numbers, times) is sample data for the demo.
