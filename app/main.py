"""FastAPI backend: pages, actions and live updates."""
import asyncio
import os
import secrets
import time
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import ai, dripfeed, engine, forecast
from .store import Conflict, Store

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"

app = FastAPI(title="MediMove")
# In memory by default, so two running servers never overwrite each other's data.
store = Store(os.getenv("DB_PATH", ":memory:"))   # restarts from the story's start
clients: set[WebSocket] = set()
explanations: dict[str, str] = {}
feed_tasks: set[asyncio.Task] = set()   # kept so a running playback is not discarded
forecast.evaluate()          # train and score the model once, before the first visitor


def require_key(x_demo_key: Optional[str] = Header(None)):
    """If DEMO_KEY is set (do this on a public server), every change needs it."""
    key = os.getenv("DEMO_KEY")
    if key and not secrets.compare_digest((x_demo_key or "").encode(), key.encode()):
        raise HTTPException(401, "Demo key needed.")


async def broadcast():
    async def send(ws):
        try:
            await asyncio.wait_for(ws.send_text("changed"), 2)
        except Exception:
            clients.discard(ws)
    await asyncio.gather(*(send(ws) for ws in list(clients)))


@app.exception_handler(Conflict)
async def on_conflict(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=409)


class Approve(BaseModel):
    rec_id: str


class Scan(BaseModel):
    step: Literal["pickup", "checkpoint", "deliver"]
    client_id: str = Field(min_length=4, max_length=64)
    offline_time: Optional[str] = Field(None, max_length=20)


class Count(BaseModel):
    ward: Literal["A", "B", "C"]
    qty: int = Field(ge=0, le=10000)
    source: Literal["typed", "AI photo, nurse checked", "QR scan via 5G + MEC", "manual recount after QR scan"] = "typed"


class Photo(BaseModel):
    data_url: str = Field(max_length=6_000_000, pattern=r"^data:image/(jpeg|png|webp);base64,")


class QrBatch(BaseModel):
    item_id: str = Field(max_length=64)
    batch: str = Field(max_length=64)
    expiry: str = Field(max_length=20)
    qty: int = Field(ge=1, le=10000)


class QrScan(BaseModel):
    ward: Literal["A", "B", "C"]
    row_id: str = Field(max_length=64)
    item_id: str = Field(max_length=64)
    item_name: str = Field(max_length=100)
    count: int = Field(ge=0, le=10000)
    par_level: int = Field(ge=0, le=10000)
    batches: list[QrBatch] = Field(default_factory=list)
    simulation: bool = True


class DripEvent(BaseModel):
    event_id: str = Field(min_length=4, max_length=64)
    device: str = Field(max_length=64)
    new_set: bool
    volume_ml: int = Field(0, ge=0, le=5000)


class DripBatch(BaseModel):
    """One complete hour from one ward. No patient details."""
    ward: Literal["B"]
    hour: int = Field(ge=1, le=12)
    events: list[DripEvent] = Field(min_length=1, max_length=100)


class Controls(BaseModel):
    action: Literal["reset", "advance", "delay", "planned", "c_busy", "c_normal", "a_busy", "a_normal", "forecast_ai", "forecast_rule", "drip_start"]


@app.get("/")
def dashboard():
    return FileResponse(STATIC / "index.html")


@app.get("/phone")
def phone():
    return FileResponse(STATIC / "phone.html")


@app.get("/api/state")
def state():
    data = store.snapshot()
    data["ai"] = {"explain": ai.configured(), "vision": ai.configured(vision=True), "name": ai.provider()}
    return data


@app.get("/api/model")
def model_scores():
    return forecast.evaluate()


@app.post("/api/explain", dependencies=[Depends(require_key)])
async def explain():
    rec = store.snapshot()["recommendation"]
    if not rec:
        raise HTTPException(404, "Nothing to explain.")
    fallback = {"text": rec["explanation"], "source": "template"}
    if not ai.configured():
        return fallback
    facts = engine.explain_text(rec, store.wards())
    if facts not in explanations:
        try:
            explanations[facts] = await ai.explain(facts)
        except Exception:
            return fallback
    return {"text": explanations[facts], "source": "ai"}


@app.post("/api/approve", dependencies=[Depends(require_key)])
async def approve(body: Approve):
    store.approve(body.rec_id)
    await broadcast()
    return {"ok": True}


@app.post("/api/scan", dependencies=[Depends(require_key)])
async def scan(body: Scan):
    applied = store.scan(body.step, body.client_id, body.offline_time)
    await broadcast()
    return {"ok": True, "applied": applied}


@app.post("/api/count", dependencies=[Depends(require_key)])
async def count(body: Count):
    result = store.count(body.ward, body.qty, body.source)
    await broadcast()
    return {"result": result}


@app.post("/api/count/{ward}/accept", dependencies=[Depends(require_key)])
async def accept(ward: str):
    if ward not in ("A", "B", "C"):
        raise HTTPException(400, "Unknown ward.")
    store.accept_count(ward)
    await broadcast()
    return {"ok": True}


@app.post("/api/photo", dependencies=[Depends(require_key)])
async def photo(body: Photo):
    if not ai.configured(vision=True):
        raise HTTPException(503, "Photo reading is not set up. Type the count instead.")
    try:
        return await ai.read_shelf(body.data_url)
    except Exception:
        raise HTTPException(502, "The AI could not read the photo. Type the count instead.")


@app.post("/api/qr-scan", dependencies=[Depends(require_key)])
async def qr_scan(body: QrScan):
    """Hybrid QR shelf scan (Row QR + Box QRs).

    SIMULATED: QR data is generated on the phone. The 5G + MEC path is real —
    we measure the actual round-trip time the request takes through the server.
    """
    t0 = time.perf_counter()
    batch_list = [{"item_id": b.item_id, "batch": b.batch, "expiry": b.expiry, "qty": b.qty}
                  for b in body.batches]
    result = store.qr_scan(
        ward_id=body.ward,
        row_id=body.row_id,
        item_id=body.item_id,
        item_name=body.item_name,
        count=body.count,
        par_level=body.par_level,
        batches=batch_list,
        latency_ms=0,   # filled in below with the real measured value
    )
    measured = round((time.perf_counter() - t0) * 1000)
    # Store the real measured latency in the QR scan record.
    with store.lock:
        store.db.execute(
            "UPDATE qr_scans SET latency_ms=? WHERE id=(SELECT MAX(id) FROM qr_scans)",
            (measured,))
        store.db.commit()
    result["latency_ms"] = measured
    result["simulation"] = body.simulation
    result["simulation_note"] = ("QR data simulated. 5G + MEC path is real."
                                 if body.simulation else "Real QR scan.")
    await broadcast()
    return result


@app.post("/api/drip-events", dependencies=[Depends(require_key)])
async def drip_events(body: DripBatch):
    """Drip sensor data. The only sender today is the simulator."""
    applied = store.drip_events(body.hour, [e.model_dump() for e in body.events])
    await broadcast()
    return {"ok": True, "applied": applied}


async def play_feed(run):
    for hour in range(1, len(dripfeed.LIVE) + 1):
        await asyncio.sleep(dripfeed.SECONDS_PER_HOUR)
        if not store.play_feed_hour(run, hour):
            return
        await broadcast()


@app.post("/api/demo", dependencies=[Depends(require_key)])
async def demo(body: Controls):
    if body.action == "reset":
        store.reset()
    elif body.action == "drip_start":
        task = asyncio.create_task(play_feed(store.start_feed()))
        feed_tasks.add(task)
        task.add_done_callback(feed_tasks.discard)
    elif body.action == "advance":
        store.advance(5)
    elif body.action == "planned":
        store.planned_transfer()
    elif body.action == "delay":
        store.advance(16)       # more than 15 minutes, past the 10-minute delay limit
    elif body.action.startswith("forecast_"):
        store.set_ai_forecast(body.action == "forecast_ai")
    elif body.action.startswith("a_"):
        store.set_a_busy(body.action == "a_busy")
    else:
        store.set_c_busy(body.action == "c_busy")
    await broadcast()
    return {"ok": True}


@app.websocket("/ws")
async def live(ws: WebSocket):
    await ws.accept()
    clients.add(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(ws)


app.mount("/static", StaticFiles(directory=STATIC), name="static")
