"""SQLite storage and the actions that change it. All data is simulated."""
import sqlite3
import threading
from contextlib import contextmanager

from . import dripfeed, engine, forecast

# Hourly usage seen at this time on earlier nights (made up for the demo).
HISTORY = {
    "A": [3, 2.8, 3.2, 3.1, 2.9, 3, 3.3, 2.7],
    "B": [4.5, 4, 5, 4.2, 4.8, 4.4, 3.9, 4.6],
    "C": [0.1, 0.08, 0.07, 0.09, 0.08, 0.1, 0.06, 0.09],
}
# Sets used in each of the last three hours, oldest first (made up for the demo).
# Ward B is not listed: its figures are counted from the simulated drip feed.
RECENT = {"A": (3, 3, 3), "C": (0, 0, 0)}
RECENT_C_BUSY = (12, 13, 14)
RECENT_A_BUSY = (9, 10, 12)
PLANNED_WARD, PLANNED_QTY, PLANNED_TO = "A", 20, "Operating Theatre"   # a scheduled bulk issue
WARDS = [  # id, name, place, usage per hour, safety stock
    ("A", "Ward A", "Level 2 · General", 3.0, 10),
    ("B", "Ward B", "Level 4 · Acute", float(dripfeed.HISTORY[-1]), 10),
    ("C", "Ward C", "Level 3 · Day care", 2 / 24, 16),
    ("store", "Central Store", "Level 1", 0.0, 0),
]
BATCHES = [  # ward, quantity, days to expiry
    ("A", 36, 200),
    ("B", 40, 200),
    ("C", 60, 14),
    ("C", 60, 400),
    ("store", 200, 365),
]


class Conflict(Exception):
    """The action does not fit the current state."""


class Store:
    def __init__(self, path=":memory:"):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        self.feed_run = 0          # changes on reset, so an old playback stops
        self.reset()

    @contextmanager
    def tx(self):
        with self.lock, self.db:
            yield self.db

    def reset(self):
        with self.tx() as db:
            self.feed_run += 1
            for table in ("wards", "batches", "tasks", "events", "meta", "sms", "low_wards", "qr_scans",
                          "drip_events"):
                db.execute(f"DROP TABLE IF EXISTS {table}")
            db.execute("CREATE TABLE wards(id TEXT PRIMARY KEY, name TEXT, place TEXT, rate_per_hour REAL,"
                       " safety_stock INT, counted_at INT, pending_count INT)")
            db.execute("CREATE TABLE batches(id INTEGER PRIMARY KEY, ward TEXT, qty INT, expires_in_days INT)")
            db.execute("CREATE TABLE tasks(id INTEGER PRIMARY KEY, src TEXT, dst TEXT, qty INT, rescued INT,"
                       " shortfall INT, days INT, status TEXT, approved_at INT, picked_up_at INT,"
                       " delivered_at INT, last_seen TEXT, last_seen_at INT, delay_texted INT DEFAULT 0)")
            db.execute("CREATE TABLE events(id INTEGER PRIMARY KEY, minute INT, actor TEXT, text TEXT,"
                       " client_id TEXT UNIQUE)")
            db.execute("CREATE TABLE meta(key TEXT PRIMARY KEY, value INT)")
            db.execute("CREATE TABLE sms(id INTEGER PRIMARY KEY, minute INT, recipient TEXT, text TEXT)")
            db.execute("CREATE TABLE low_wards(ward TEXT PRIMARY KEY)")   # already alerted
            db.execute("CREATE TABLE qr_scans(id INTEGER PRIMARY KEY, ward TEXT, row_id TEXT,"
                       " item_id TEXT, item_name TEXT, count INT, par_level INT,"
                       " below_par INT, batch_count INT, expiring_soon INT,"
                       " latency_ms INT, network TEXT, mec_node TEXT, minute INT)")
            db.execute("CREATE TABLE drip_events(event_id TEXT PRIMARY KEY, hour INT, device TEXT,"
                       " new_set INT, volume_ml INT)")
            for hour in (-2, -1, 0):
                self._save_drip(hour, dripfeed.batch(hour))
            db.executemany("INSERT INTO wards VALUES(?,?,?,?,?,0,NULL)", WARDS)
            db.executemany("INSERT INTO batches(ward,qty,expires_in_days) VALUES(?,?,?)", BATCHES)
            db.execute("INSERT INTO meta VALUES('now',0),('c_busy',0),('a_busy',0),('ai_forecast',1),('warning_min',0),('planned_out',0),('feed_running',0)")
            # Store opening stock per ward so the ledger can compute expected stock
            # correctly even after deliveries change the batch quantities.
            for wid, *_ in WARDS:
                if wid == "store":
                    continue
                stock = sum(b[1] for b in BATCHES if b[0] == wid)
                db.execute("INSERT INTO meta VALUES(?,?)", (f"opening_{wid}", stock))
            self._log("System", "Night shift starts. Shelf counts loaded (simulated).")
            self._alert_low_stock()

    # ---- reading ----------------------------------------------------------
    def _meta(self, key):
        return self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()[0]

    def _meta_exists(self, key):
        return self.db.execute("SELECT 1 FROM meta WHERE key=?", (key,)).fetchone() is not None

    def _set_meta(self, key, value):
        self.db.execute("UPDATE meta SET value=? WHERE key=?", (value, key))

    def wards(self):
        with self.lock:
            out = {}
            for row in self.db.execute("SELECT * FROM wards"):
                ward = dict(row)
                ward["batches"] = [dict(b) for b in self.db.execute(
                    "SELECT * FROM batches WHERE ward=? AND qty>0 ORDER BY expires_in_days", (row["id"],))]
                # Hourly forecasting only suits busy shelves; slow stock keeps its daily rate.
                fed = ward["id"] == dripfeed.WARD
                if (fed or ward["id"] in RECENT) and ward["rate_per_hour"] >= 1 and self._meta("ai_forecast"):
                    if fed:
                        recent = self._drip_recent()
                    elif ward["id"] == "C" and self._meta("c_busy"):
                        recent = RECENT_C_BUSY
                    elif ward["id"] == "A" and self._meta("a_busy"):
                        recent = RECENT_A_BUSY
                    else:
                        recent = RECENT[ward["id"]]
                    start_hour = (23 + ward["counted_at"] // 60) % 24
                    ward["demand"] = forecast.curve(ward["id"], start_hour, recent)
                out[row["id"]] = ward
            return out

    def active_task(self):
        row = self.db.execute("SELECT * FROM tasks WHERE status!='delivered' ORDER BY id DESC").fetchone()
        return dict(row) if row else None

    def snapshot(self):
        with self.lock:
            wards, now, task = self.wards(), self._meta("now"), self.active_task()
            latest = self.db.execute("SELECT * FROM tasks ORDER BY id DESC").fetchone()
            latest = dict(latest) if latest else None
            if latest:
                latest["state"] = engine.transfer_state(latest, now)
                latest["checkpoint"] = engine.checkpoint_name(wards[latest["src"]]["place"])
            cards = []
            for ward_id, ward in wards.items():
                card = {k: ward[k] for k in ("id", "name", "place", "safety_stock", "pending_count")}
                card["stock"] = engine.stock_of(ward)
                card["counted_at"] = engine.clock(ward["counted_at"])
                if ward_id != engine.STORE_ID:
                    card["batches"] = [{"qty": b["qty"], "expires_in_days": b["expires_in_days"]}
                                       for b in ward.get("batches", []) if b["qty"] > 0]
                    view = engine.forecast(ward)
                    card.update(view)
                    card["rate_per_hour"] = round(ward["rate_per_hour"], 2)
                    card["rate_per_day"] = round(ward["rate_per_hour"] * 24, 1)
                    card["empties_clock"] = engine.clock(view["empties_at"]) if view["empties_at"] else None
                    card["hours_left"] = (round((view["empties_at"] - ward["counted_at"]) / 60, 1)
                                          if view["empties_at"] else None)
                    card["hours_to_delivery"] = round(engine.hours_to_delivery(ward), 1)
                    if ward.get("demand"):
                        likely = engine.empties_at(ward, card["stock"], "expected")
                        plain = engine.empties_at({**ward, "demand": None}, card["stock"])
                        card["likely_clock"] = engine.clock(likely) if likely else None
                        card["rule_clock"] = engine.clock(plain) if plain else None
                    card["anomaly"] = engine.usage_anomaly(HISTORY.get(ward_id, []), ward["rate_per_hour"])
                    if ward_id == PLANNED_WARD and self._meta("planned_out"):
                        card["planned_out"] = self._meta("planned_out")
                        # What the same drop would look like if nothing said it was scheduled.
                        card["would_look_like"] = round(ward["rate_per_hour"] + card["planned_out"])
                cards.append(card)

            rec = None if task else engine.recommend(wards)
            if rec:
                rec["explanation"] = engine.explain_text(rec, wards)
                rec["lasts_clock"] = engine.clock(rec["lasts_until"]) if rec["lasts_until"] is not None else None

            clinical = [c for c in cards if c["id"] != engine.STORE_ID]
            delivered = self.db.execute(
                "SELECT COALESCE(SUM(rescued),0), COUNT(*), COALESCE(SUM(shortfall>0),0)"
                " FROM tasks WHERE status='delivered'").fetchone()
            events = [dict(e, clock=engine.clock(e["minute"])) for e in
                      self.db.execute("SELECT * FROM events ORDER BY id DESC LIMIT 40")]
            sms = [dict(m, clock=engine.clock(m["minute"])) for m in
                   self.db.execute("SELECT * FROM sms ORDER BY id DESC LIMIT 10")]
            qr_scans = self.qr_scans_recent()
            return {
                "sms": sms,
                "drip_feed": self._drip_view(),
                "qr_scans": qr_scans,
                "esg": self._esg(cards, rec),
                "ledger": self._reconcile(wards, now),
                "now": now,
                "clock": engine.clock(now),
                "delivery_clock": engine.clock(engine.DELIVERY_MINUTE),
                "wards": cards,
                "recommendation": rec,
                "task": latest,
                "events": events,
                "c_busy": bool(self._meta("c_busy")),
                "a_busy": bool(self._meta("a_busy")),
                "ai_forecast": bool(self._meta("ai_forecast")),
                "impact": {
                    "rescued": delivered[0],
                    "runs": delivered[1],
                    "shortages_covered": delivered[2],
                    "at_risk_now": sum(c["expiry"]["qty"] for c in clinical),
                    "short_now": sum(c["shortfall"] for c in clinical),
                },
            }

    # ---- simulated drip sensor feed ---------------------------------------
    def _save_drip(self, hour, events):
        """Store events, ignoring any already received. Returns how many were new."""
        return sum(self.db.execute(
            "INSERT OR IGNORE INTO drip_events VALUES(?,?,?,?,?)",
            (e["event_id"], hour, e["device"], int(e["new_set"]), e["volume_ml"])).rowcount for e in events)

    def _drip_hour(self):
        return self.db.execute("SELECT MAX(hour) FROM drip_events").fetchone()[0]

    def _drip_recent(self):
        """New sets opened in each of the last three hours, oldest first."""
        latest = self._drip_hour()
        return tuple(self.db.execute("SELECT COALESCE(SUM(new_set),0) FROM drip_events WHERE hour=?",
                                     (hour,)).fetchone()[0] for hour in range(latest - 2, latest + 1))

    def _drip_view(self):
        rows = self.db.execute("SELECT device, new_set FROM drip_events WHERE hour>0"
                               " ORDER BY rowid DESC LIMIT 5")
        state = "running" if self._meta("feed_running") else "done" if self._drip_hour() > 0 else "ready"
        return {"ward": dripfeed.WARD, "state": state, "recent": list(self._drip_recent()),
                "received": self.db.execute("SELECT COUNT(*) FROM drip_events WHERE hour>0").fetchone()[0],
                "latest": [dict(r) for r in rows]}

    def drip_events(self, hour, events):
        """Take one complete hour of sensor events. Safe to resend. Shelf stock is not changed."""
        with self.tx() as db:
            known = {r[0] for r in db.execute("SELECT event_id FROM drip_events")}
            if all(e["event_id"] in known for e in events):
                return 0
            if self.active_task():
                raise Conflict("Finish the current run first.")
            if hour != self._drip_hour() + 1:
                raise Conflict(f"Send hour {self._drip_hour() + 1} next, as one complete batch.")
            applied = self._save_drip(hour, events)
            used = self._drip_recent()[-1]
            db.execute("UPDATE wards SET rate_per_hour=? WHERE id=?", (float(used), dripfeed.WARD))
            self._log("Sensor", f"Simulated drip feed: Ward {dripfeed.WARD} opened {used} new sets "
                                "in the latest hour.")
            self._alert_low_stock()
            return applied

    def start_feed(self):
        """Begin the scripted playback. Returns a run number for play_feed_hour."""
        with self.tx():
            if self.active_task():
                raise Conflict("Finish the current run first.")
            if self._meta("feed_running") or self._drip_hour() > 0:
                raise Conflict("The drip feed has already played. Restart the story to repeat it.")
            self._set_meta("feed_running", 1)
            return self.feed_run

    def play_feed_hour(self, run, hour):
        """Play one scripted hour. False if the story was restarted since the feed began."""
        with self.tx():
            if run != self.feed_run or not self._meta("feed_running"):
                return False
            self.drip_events(hour, dripfeed.batch(hour))
            if hour == len(dripfeed.LIVE):
                self._set_meta("feed_running", 0)
            return True

    # ---- self-balancing movement ledger -----------------------------------
    def _reconcile(self, wards, now):
        """Compute reconciliation for every clinical ward and summarise.

        Returns a dict with per-ward verdicts and an overall summary.
        Pure derivation from stored data — no AI model involved.
        """
        tasks = [dict(t) for t in self.db.execute("SELECT * FROM tasks")]
        cards = []
        for ward_id, ward in wards.items():
            if ward_id == engine.STORE_ID:
                continue
            # Enrich the ward dict with the extra fields reconcile_ward needs.
            enriched = dict(ward)
            # Use the stored opening stock (set at reset) so deliveries don't
            # inflate the expected stock calculation.
            opening = self._meta(f"opening_{ward_id}") if self._meta_exists(f"opening_{ward_id}") else None
            enriched["_opening_stock"] = opening if opening is not None else engine.stock_of(ward)
            enriched["_anomaly"] = engine.usage_anomaly(
                HISTORY.get(ward_id, []), ward["rate_per_hour"])
            enriched["_planned_out"] = (self._meta("planned_out")
                                        if ward_id == PLANNED_WARD else 0)
            card = engine.reconcile_ward(ward_id, enriched, now, tasks)
            if card:
                cards.append(card)

        flagged = [c for c in cards if not c["ok"] and c["kind"] != "in_transit"]
        return {
            "wards": cards,
            "balanced": sum(1 for c in cards if c["ok"] and c["kind"] == "balanced"),
            "flagged": len(flagged),
            "in_transit": sum(1 for c in cards if c["kind"] == "in_transit"),
            "total": len(cards),
            "has_issues": bool(flagged),
        }

    # ---- ESG scorecard ----------------------------------------------------
    def _esg(self, cards, recommendation):
        """Figures for tonight, all taken from stored records. Nothing is estimated here."""
        one = lambda sql: self.db.execute(sql).fetchone()[0]
        task = self.active_task()
        wards = [c for c in cards if c["id"] != engine.STORE_ID]
        rescued = one("SELECT COALESCE(SUM(rescued),0) FROM tasks WHERE status='delivered'")
        moving = task["rescued"] if task and task["status"] == "in_transit" else 0
        short_now = sum(c["shortfall"] for c in wards)
        last = self.db.execute("SELECT approved_at, delivered_at FROM tasks WHERE status='delivered'"
                               " ORDER BY id DESC").fetchone()
        return {
            "rescued": rescued,
            "expiry_total": rescued + moving + sum(c["expiry"]["qty"] for c in wards),
            "pending_rescue": task["rescued"] if task else recommendation["rescued"] if recommendation else 0,
            "reused": one("SELECT COALESCE(SUM(qty),0) FROM tasks WHERE status='delivered' AND src!='store'"),
            "wards_covered": sum(1 for c in wards if not c["shortfall"]),
            "wards_total": len(wards),
            "short_before": short_now + one("SELECT COALESCE(SUM(shortfall),0) FROM tasks WHERE status='delivered'"),
            "short_now": short_now,
            "warning_minutes": self._meta("warning_min"),
            "delivery_minutes": last["delivered_at"] - last["approved_at"] if last else None,
            "approvals": one("SELECT COUNT(*) FROM tasks"),
            "handovers_due": 2 * one("SELECT COUNT(*) FROM tasks"),
            "handovers_scanned": one("SELECT COUNT(picked_up_at) + COUNT(delivered_at) FROM tasks"),
            "audit_records": one("SELECT COUNT(*) FROM events"),
            "counts_in_doubt": sum(1 for c in wards if c["pending_count"] is not None),
        }

    # ---- simulated SMS ----------------------------------------------------
    def _alert_low_stock(self):
        """Text staff once when a ward becomes low; again only if it recovers and drops later.

        SIMULATED: messages are stored and shown on screen. Nothing is sent to any phone network.
        """
        alerted = {r["ward"] for r in self.db.execute("SELECT ward FROM low_wards")}
        for ward_id, ward in self.wards().items():
            if ward_id == engine.STORE_ID:
                continue
            view = engine.forecast(ward)
            low = view["shortfall"] > 0 or view["stock"] <= ward.get("safety_stock", 0)
            if low and ward_id not in alerted:
                outlook = ""
                if view["shortfall"]:
                    outlook = (f" and could run out around {engine.clock(view['empties_at'])}, "
                               f"before the {engine.clock(engine.DELIVERY_MINUTE)} delivery")
                text = (f"LOW STOCK: {ward['name']} has {view['stock']} IV drip sets{outlook}. "
                        "Please check the dashboard.")
                for recipient in (f"{ward['name']} duty nurse", "Night supervisor"):
                    self.db.execute("INSERT INTO sms(minute,recipient,text) VALUES(?,?,?)",
                                    (self._meta("now"), recipient, text))
                self.db.execute("INSERT INTO low_wards VALUES(?)", (ward_id,))
                if view["shortfall"] and not self._meta("warning_min"):
                    self._set_meta("warning_min", max(0, int(view["empties_at"]) - self._meta("now")))
                self._log("SMS", f"Simulated low-stock text for {ward['name']}.")
            elif not low and ward_id in alerted:
                self.db.execute("DELETE FROM low_wards WHERE ward=?", (ward_id,))

    def _alert_delay(self):
        """Text staff once per run when it is still in transit past the limit. SIMULATED, as above."""
        task, now = self.active_task(), self._meta("now")
        if not task or task["delay_texted"] or engine.transfer_state(task, now) != "delayed":
            return
        wards = self.wards()
        src, dst = wards[task["src"]]["name"], wards[task["dst"]]["name"]
        text = (f"DELAYED: {task['qty']} IV drip sets from {src} to {dst} are not scanned in after "
                f"{now - task['picked_up_at']} minutes. Last seen: {task['last_seen']} at "
                f"{engine.clock(task['last_seen_at'])}. Please check on the runner.")
        for recipient in (f"{dst} duty nurse", "Night supervisor"):
            self.db.execute("INSERT INTO sms(minute,recipient,text) VALUES(?,?,?)", (now, recipient, text))
        self.db.execute("UPDATE tasks SET delay_texted=1 WHERE id=?", (task["id"],))
        self._log("SMS", f"Simulated delay text for the run to {dst}.")

    # ---- actions ----------------------------------------------------------
    def _log(self, actor, text, client_id=None):
        self.db.execute("INSERT INTO events(minute,actor,text,client_id) VALUES(?,?,?,?)",
                        (self._meta("now"), actor, text, client_id))

    def _tick(self, minutes):
        self._set_meta("now", self._meta("now") + minutes)

    def advance(self, minutes):
        with self.tx():
            self._tick(minutes)
            self._alert_delay()

    def set_c_busy(self, busy):
        with self.tx() as db:
            if self.active_task():
                raise Conflict("Finish the current run first.")
            db.execute("UPDATE wards SET rate_per_hour=? WHERE id='C'", (14.0 if busy else 2 / 24,))
            self._set_meta("c_busy", int(busy))
            self._log("Demo", "Ward C becomes busy (simulated surge)." if busy else "Ward C returns to normal.")
            self._alert_low_stock()

    def set_a_busy(self, busy):
        with self.tx() as db:
            if self.active_task():
                raise Conflict("Finish the current run first.")
            db.execute("UPDATE wards SET rate_per_hour=? WHERE id='A'", (10.0 if busy else 3.0,))
            self._set_meta("a_busy", int(busy))
            self._log("Demo", "Ward A becomes busy (simulated surge)." if busy else "Ward A returns to normal.")
            self._alert_low_stock()

    def set_ai_forecast(self, on):
        with self.tx():
            self._set_meta("ai_forecast", int(on))
            self._log("Demo", "Forecast method: AI model." if on else "Forecast method: simple rule.")
            self._alert_low_stock()

    def planned_transfer(self):
        """A scheduled bulk issue: stock goes down, but it is not demand, so usage is unchanged."""
        with self.tx() as db:
            ward = self.wards()[PLANNED_WARD]
            if self.active_task():
                raise Conflict("Finish the current run first.")
            if self._meta("planned_out"):
                raise Conflict("The planned transfer has already happened. Restart the story to repeat it.")
            if ward["pending_count"] is not None or engine.stock_of(ward) < PLANNED_QTY:
                raise Conflict(f"Recount {ward['name']} first. It cannot issue {PLANNED_QTY} sets.")
            left = PLANNED_QTY
            for batch in ward["batches"]:
                take = min(left, batch["qty"])
                db.execute("UPDATE batches SET qty=qty-? WHERE id=?", (take, batch["id"]))
                left -= take
            self._set_meta("planned_out", PLANNED_QTY)
            self._log("Schedule", f"Planned transfer: {PLANNED_QTY} sets from {ward['name']} to {PLANNED_TO}. "
                                  "Not counted as usage.")
            self._alert_low_stock()   # if the ward is now short, that shortage is real

    def approve(self, rec_id):
        with self.tx() as db:
            if self.active_task():
                raise Conflict("A run is already open.")
            if self._meta("feed_running"):
                raise Conflict("Wait for the drip feed to finish.")
            wards = self.wards()
            rec = engine.recommend(wards)
            if not rec or rec["id"] != rec_id:
                raise Conflict("The situation changed. Review the new recommendation.")
            if any(wards[w]["pending_count"] is not None for w in (rec["from"], rec["to"])):
                raise Conflict("Recount the ward first. Its stock record is in doubt.")
            self._tick(3)
            db.execute("INSERT INTO tasks(src,dst,qty,rescued,shortfall,days,status,approved_at)"
                       " VALUES(?,?,?,?,?,?,'approved',?)",
                       (rec["from"], rec["to"], rec["qty"], rec["rescued"], rec["shortfall"],
                        rec["expires_in_days"], self._meta("now")))
            self._log("Supervisor", f"Approved: {rec['qty']} sets, {wards[rec['from']]['name']} → "
                                    f"{wards[rec['to']]['name']}.")

    def scan(self, step, client_id, offline_time=None):
        """step: pickup | checkpoint | deliver. Safe to resend with the same client_id."""
        with self.tx() as db:
            if db.execute("SELECT 1 FROM events WHERE client_id=?", (client_id,)).fetchone():
                return False
            task = self.active_task()
            if not task:
                raise Conflict("There is no open run.")
            expected = {"pickup": "approved", "checkpoint": "in_transit", "deliver": "in_transit"}.get(step)
            if task["status"] != expected:
                raise Conflict("That scan is out of order.")
            wards = self.wards()
            note = " (saved offline, synced later)" if offline_time else ""
            if step == "pickup":
                self._tick(7)
                src = wards[task["src"]]
                if engine.stock_of(src) < task["qty"]:
                    raise Conflict("Not enough stock on the shelf. Recount before moving.")
                left = task["qty"]
                for batch in src["batches"]:
                    take = min(left, batch["qty"])
                    db.execute("UPDATE batches SET qty=qty-? WHERE id=?", (take, batch["id"]))
                    left -= take
                db.execute("UPDATE tasks SET status='in_transit', picked_up_at=?, last_seen=?, last_seen_at=?"
                           " WHERE id=?", (self._meta("now"), src["name"], self._meta("now"), task["id"]))
                self._log("Runner", f"Scanned out {task['qty']} sets at {src['name']}{note}.", client_id)
            elif step == "checkpoint":
                self._tick(4)
                lift = engine.checkpoint_name(wards[task["src"]]["place"])
                db.execute("UPDATE tasks SET last_seen=?, last_seen_at=? WHERE id=?",
                           (lift, self._meta("now"), task["id"]))
                self._log("Runner", f"Passed {lift}{note}.", client_id)
            else:
                self._tick(4)
                dst = wards[task["dst"]]
                db.execute("INSERT INTO batches(ward,qty,expires_in_days) VALUES(?,?,?)",
                           (task["dst"], task["qty"], task["days"] or 365))
                db.execute("UPDATE tasks SET status='delivered', delivered_at=?, last_seen=?, last_seen_at=?"
                           " WHERE id=?", (self._meta("now"), dst["name"], self._meta("now"), task["id"]))
                self._log("Runner", f"Scanned in {task['qty']} sets at {dst['name']}{note}.", client_id)
            self._alert_low_stock()
            self._alert_delay()
            return True

    def count(self, ward_id, qty, source):
        """A matching count confirms the record; a different one is held for a recount."""
        with self.tx() as db:
            ward = self.wards().get(ward_id)
            if not ward:
                raise Conflict("Unknown ward.")
            record = engine.stock_of(ward)
            if qty == record:
                db.execute("UPDATE wards SET pending_count=NULL, counted_at=? WHERE id=?",
                           (self._meta("now"), ward_id))
                self._log("Nurse", f"{ward['name']} count confirmed: {qty} sets ({source}).")
                self._alert_low_stock()
                return "confirmed"
            db.execute("UPDATE wards SET pending_count=? WHERE id=?", (qty, ward_id))
            self._log("Nurse", f"{ward['name']} needs a check: counted {qty}, record says {record} ({source}).")
            return "needs_check"

    def accept_count(self, ward_id):
        with self.tx() as db:
            ward = self.wards().get(ward_id)
            if not ward or ward["pending_count"] is None:
                raise Conflict("There is no count waiting.")
            diff = ward["pending_count"] - engine.stock_of(ward)
            if diff > 0:
                db.execute("INSERT INTO batches(ward,qty,expires_in_days) VALUES(?,?,365)", (ward_id, diff))
            for batch in ward["batches"]:
                take = min(max(-diff, 0), batch["qty"])
                db.execute("UPDATE batches SET qty=qty-? WHERE id=?", (take, batch["id"]))
                diff += take
            db.execute("UPDATE wards SET pending_count=NULL, counted_at=? WHERE id=?",
                       (self._meta("now"), ward_id))
            self._log("Nurse", f"{ward['name']} record corrected to {ward['pending_count']} after recount.")
            self._alert_low_stock()

    def qr_scan(self, ward_id, row_id, item_id, item_name, count, par_level,
                batches, latency_ms, network="5G", mec_node="umobile-mec-kl-01"):
        """Process a hybrid QR shelf scan (Row QR + Box QRs).

        SIMULATED: the QR data is pre-generated on the phone. The 5G + MEC path
        that delivers it is real — latency_ms is measured end-to-end.
        Feeds into the same count() logic so the ledger and alerts stay consistent.
        """
        with self.tx() as db:
            ward = self.wards().get(ward_id)
            if not ward:
                raise Conflict("Unknown ward.")

            below_par = count < par_level
            batch_count = len(batches) if batches else 0
            expiring_soon = sum(b.get("qty", 0) for b in (batches or [])
                                if b.get("expires_in_days", 999) <= 30)

            db.execute(
                "INSERT INTO qr_scans(ward,row_id,item_id,item_name,count,par_level,"
                "below_par,batch_count,expiring_soon,latency_ms,network,mec_node,minute)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (ward_id, row_id, item_id, item_name, count, par_level,
                 int(below_par), batch_count, expiring_soon,
                 latency_ms, network, mec_node, self._meta("now")))

            source = "QR scan via 5G + MEC"
            result = self.count(ward_id, count, source)

            expiry_note = f", {expiring_soon} expiring soon" if expiring_soon else ""
            self._log("Nurse",
                      f"{ward['name']} QR scan: {count} sets detected via {network} + {mec_node}"
                      f" ({latency_ms}ms){expiry_note}.")
            return {
                "result": result,
                "ward": ward_id,
                "count": count,
                "par_level": par_level,
                "below_par": below_par,
                "expiring_soon": expiring_soon,
                "latency_ms": latency_ms,
                "network": network,
                "mec_node": mec_node,
            }

    def qr_scans_recent(self, limit=10):
        """Recent QR scan events for the dashboard audit trail."""
        with self.lock:
            rows = self.db.execute(
                "SELECT * FROM qr_scans ORDER BY id DESC LIMIT ?", (limit,))
            return [dict(r, clock=engine.clock(r["minute"])) for r in rows]
