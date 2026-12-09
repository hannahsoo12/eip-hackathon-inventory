"""Decision engine: plain, predictable rules. No AI model chooses quantities.

All functions are pure so they can be tested and explained to judges.
Time is minutes since 11:00 PM on the demo night.
"""
from math import ceil, floor, sqrt

DELIVERY_MINUTE = 480        # 7:00 AM
TRANSIT_LIMIT_MIN = 10       # a run open longer than this is flagged as delayed
STORE_ID = "store"


def clock(minute):
    total = (23 * 60 + int(round(minute))) % (24 * 60)
    hour, mins = divmod(total, 60)
    return f"{(hour % 12) or 12}:{mins:02d} {'AM' if hour < 12 else 'PM'}"


def checkpoint_name(place):
    """The lift on the pick-up floor. place looks like "Level 3 · Day care"."""
    return f"{(place or '').split('·')[0].strip()} lift"


def stock_of(ward):
    return sum(b["qty"] for b in ward["batches"])


def hours_to_delivery(ward):
    return max(0, DELIVERY_MINUTE - ward.get("counted_at", 0)) / 60


def expiry_risk(ward):
    """Units that will expire unused, assuming first-expiry-first-out."""
    per_day = ward.get("rate_per_hour", 0) * 24
    cumulative, already_lost, risky = 0, 0, []
    for batch in sorted(ward["batches"], key=lambda b: b["expires_in_days"]):
        cumulative += batch["qty"]
        lost = max(0, floor(cumulative - per_day * batch["expires_in_days"] - already_lost + 1e-9))
        if lost:
            risky.append({"qty": min(lost, batch["qty"]), "days": batch["expires_in_days"]})
            already_lost += lost
    return {"qty": already_lost, "batches": risky}


def demand_by(curve, hours):
    """Interpolate a cumulative demand curve (values after 1, 2, ... hours)."""
    points = [0.0] + list(curve)
    if hours >= len(curve):
        return points[-1] + (hours - len(curve)) * points[-1] / len(curve)
    low = int(hours)
    return points[low] + (points[low + 1] - points[low]) * (hours - low)


def runs_out_after(curve, stock):
    """Hours until a cumulative demand curve uses up the stock, or None if never."""
    previous = 0.0
    for hour, total in enumerate(curve, start=1):
        if total >= stock and total > previous:
            return hour - 1 + (stock - previous) / (total - previous)
        previous = total
    average = curve[-1] / len(curve)
    return len(curve) + (stock - curve[-1]) / average if average > 0 else None


def empties_at(ward, stock, which="high"):
    """Minute the ward runs out: from the AI forecast if present, else the current rate."""
    if ward.get("demand"):
        hours = runs_out_after(ward["demand"][which], stock)
    else:
        rate = ward.get("rate_per_hour", 0) or 0
        hours = stock / rate if rate > 0 else None
    return None if hours is None else ward["counted_at"] + hours * 60


def forecast(ward):
    stock = stock_of(ward)
    hours = hours_to_delivery(ward)
    by_rule = ward.get("rate_per_hour", 0) * hours
    # Plan on the model's high estimate so a busy night is not under-stocked.
    needed = demand_by(ward["demand"]["high"], hours) if ward.get("demand") else by_rule
    runs_out = empties_at(ward, stock)
    shortfall = max(0, ceil(needed - stock - 1e-9))
    # A donor keeps enough for whichever estimate is higher.
    reserve = ceil(max(needed, by_rule) + ward.get("safety_stock", 0) - 1e-9)
    return {
        "stock": stock,
        "needed": ceil(needed - 1e-9),
        "shortfall": shortfall,
        "empties_at": runs_out,
        "surplus": max(0, stock - reserve),
        "expiry": expiry_risk(ward),
        "status": "short" if shortfall else "expiring" if expiry_risk(ward)["qty"] else "ok",
    }


def usage_anomaly(history, current):
    """Statistical check: how far is current usage from this ward's own history?"""
    if len(history) < 3:
        return {"unusual": False, "normal": None, "ratio": None, "score": 0.0}
    mean = sum(history) / len(history)
    spread = sqrt(sum((x - mean) ** 2 for x in history) / (len(history) - 1)) or 0.5
    score = (current - mean) / spread
    return {
        "unusual": score >= 3,
        "normal": round(mean, 1),
        "ratio": round(current / mean, 1) if mean else None,
        "score": round(score, 1),
    }


def _check(label, ok, detail):
    return {"label": label, "ok": ok, "detail": detail}


def recommend(wards):
    """Return the single most urgent move, or None.

    wards: dict of id -> ward. The central store has rate 0 and is the fallback.
    """
    clinical = {k: w for k, w in wards.items() if k != STORE_ID}
    views = {k: forecast(w) for k, w in clinical.items()}
    short = sorted((k for k, v in views.items() if v["shortfall"]), key=lambda k: views[k]["empties_at"])

    if short:
        to_id = short[0]
    else:
        # No shortage: rescue expiring stock to the fastest-using ward.
        if not any(v["expiry"]["qty"] for v in views.values()):
            return None
        to_id = max(clinical, key=lambda k: clinical[k]["rate_per_hour"])

    receiver, need = clinical[to_id], views[to_id]["shortfall"]
    rejected, candidates = [], []
    for ward_id, view in views.items():
        if ward_id == to_id:
            continue
        name = clinical[ward_id]["name"]
        at_risk = view["expiry"]["qty"]
        if not need and not at_risk:
            continue
        if view["surplus"] < max(need, 1):
            rejected.append({"ward": ward_id, "reason":
                             f"{name} can safely spare {view['surplus']}, but {need or at_risk} are needed."})
            continue
        candidates.append((at_risk, view["surplus"], ward_id))

    if candidates:
        at_risk, surplus, from_id = max(candidates)
        donor = clinical[from_id]
        qty = min(max(need, at_risk), surplus)
        days = None
        if at_risk:
            days = views[from_id]["expiry"]["batches"][0]["days"]
            usable = floor(receiver["rate_per_hour"] * 24 * days)
            qty = min(qty, max(usable, need))
        if qty <= 0:
            return None
    elif need:
        from_id, donor, days, at_risk = STORE_ID, wards[STORE_ID], None, 0
        qty = min(need + receiver["safety_stock"], stock_of(donor))
        if qty <= 0:
            return None
    else:
        return None

    left = stock_of(donor) - qty
    rescued = min(qty, at_risk)
    new_stock = views[to_id]["stock"] + qty
    lasts_until = empties_at(receiver, new_stock)
    checks = [
        _check("Covers the gap", qty >= need,
               f"{receiver['name']} would last until {clock(lasts_until)}"),
        _check("Donor stays safe", left >= 0,
               f"{donor['name']} keeps {left} sets" if from_id != STORE_ID
               else f"Central store keeps {left} sets"),
    ]
    if rescued:
        checks.append(_check("Used before expiry", True,
                             f"{rescued} sets expiring in {days} days get used"))
    return {
        "id": f"{from_id}-{to_id}-{qty}",
        "from": from_id,
        "to": to_id,
        "qty": qty,
        "shortfall": need,
        "rescued": rescued,
        "expires_in_days": days,
        "kind": "replenish" if from_id == STORE_ID else "redistribute",
        "lasts_until": lasts_until,
        "checks": checks,
        "rejected": rejected,
    }


def explain_text(rec, wards):
    """Template explanation used when no AI language model is configured."""
    src, dst = wards[rec["from"]], wards[rec["to"]]
    view = forecast(dst)
    parts = []
    if rec["shortfall"]:
        empties = view.get("empties_at")
        if dst.get("demand"):
            outlook = (f"could run out around {clock(empties)} on a busy night (AI forecast)"
                       if empties is not None else "could run out before the delivery (AI forecast)")
        else:
            outlook = (f"is on course to run out at {clock(empties)}"
                       if empties is not None else "is on course to run out before the delivery")
        parts.append(f"{dst['name']} {outlook}, before the {clock(DELIVERY_MINUTE)} delivery.")
    if rec["rescued"]:
        parts.append(f"{src['name']} has {rec['rescued']} sets it is unlikely to use "
                     f"before they expire in {rec['expires_in_days']} days.")
    if rec["from"] == STORE_ID:
        parts.append("No ward can safely spare enough, so replenish from the central store.")
    parts.append(f"Move {rec['qty']} sets from {src['name']} to {dst['name']}.")
    return " ".join(parts)


def transfer_state(task, now):
    if task["status"] == "in_transit" and now - task["picked_up_at"] > TRANSIT_LIMIT_MIN:
        return "delayed"
    return task["status"]


# ---- Self-balancing movement ledger ---------------------------------------
# Pure functions: compute expected stock from the movement history and
# classify discrepancies against the counted stock.  No AI model is involved.

def expected_stock(opening_stock, counted_at, now, delivered_in, issued_out, rate_per_hour):
    """How many sets a ward *should* hold, based on movements and usage.

    opening_stock   – stock recorded at the last count
    counted_at      – minute the count was done
    now             – current story minute
    delivered_in    – sum of qty from completed transfers where dst == ward
    issued_out      – sum of qty scanned out of the ward, delivered or still in
                      transit (includes planned bulk transfers)
    rate_per_hour   – the ward's usage rate (sets consumed per hour)
    Returns a float; round for display.
    """
    rate = rate_per_hour or 0
    elapsed_hours = max(0, (now - (counted_at or 0)) / 60)
    used = rate * elapsed_hours
    return (opening_stock or 0) + delivered_in - issued_out - used


def classify_discrepancy(counted, expected, anomaly, transfer_gap):
    """Return a dict describing *why* counted stock does not match.

    counted        – physical count (int)
    expected       – ledger calculation (float)
    anomaly        – output of usage_anomaly() for this ward
    transfer_gap   – sum of in-transit quantities: scanned out but not
                     scanned in yet (int, 0 if all movements closed)
    """
    drift = counted - round(expected)

    # Everything balances — no action needed.
    if drift == 0 and transfer_gap == 0:
        return {"ok": True, "kind": "balanced", "delta": 0, "label": "Balanced",
                "detail": "Counted stock matches the movement ledger."}

    # Count matches expected, but there is an open transfer — items in limbo.
    if drift == 0 and transfer_gap > 0:
        return {"ok": True, "kind": "in_transit", "delta": 0, "label": "In transit",
                "detail": f"{transfer_gap} sets scanned out but not yet scanned in elsewhere."}

    # Count is lower than the ledger predicts.
    if drift < 0:
        if anomaly.get("unusual"):
            return {"ok": False, "kind": "surge_or_loss", "delta": drift, "label": "Surge or loss",
                    "detail": (f"Counted {counted}, ledger expected {round(expected)}. "
                               f"Usage is also unusually high (z={anomaly.get('score')}). "
                               "Could be a real surge or items are missing.")}
        if transfer_gap > 0:
            return {"ok": False, "kind": "scan_gap", "delta": drift, "label": "Scan gap",
                    "detail": (f"Counted {counted}, ledger expected {round(expected)}. "
                               f"{transfer_gap} sets are in transit — the gap may be an "
                               "unrecorded delivery.")}
        return {"ok": False, "kind": "shrinkage", "delta": drift, "label": "Shrinkage",
                "detail": (f"Counted {counted}, ledger expected {round(expected)}. "
                           "No open transfers explain the difference — items may be "
                           "missing, damaged, or used without being recorded.")}

    # Count is higher than expected — surplus or unrecorded receipt.
    if transfer_gap > 0:
        return {"ok": False, "kind": "unrecorded_receipt", "delta": drift, "label": "Unrecorded receipt",
                "detail": (f"Counted {counted}, ledger expected {round(expected)}. "
                           f"{transfer_gap} sets in transit may have arrived without a scan.")}
    return {"ok": False, "kind": "surplus", "delta": drift, "label": "Surplus",
            "detail": (f"Counted {counted}, ledger expected {round(expected)}. "
                       "More sets than expected — possibly an unrecorded delivery "
                       "or a previous count that was too low.")}


def reconcile_ward(ward_id, ward, now, tasks):
    """Compute the full reconciliation for one ward.

    ward   – ward dict with batches, rate_per_hour, counted_at
    tasks  – list of task dicts (all tasks, any status)
    now    – current story minute
    """
    if ward_id == STORE_ID:
        return None  # the store has no usage; reconciliation is not meaningful

    counted = stock_of(ward)
    delivered_in = sum(t["qty"] for t in tasks
                       if t.get("dst") == ward_id and t.get("status") == "delivered")
    # Sets leave the shelf at the pick-up scan, so a run in transit has already left.
    issued_out = sum(t["qty"] for t in tasks
                     if t.get("src") == ward_id and t.get("status") in ("in_transit", "delivered"))
    # Planned bulk transfers also remove stock (they are not tasks).
    planned_out = ward.get("_planned_out", 0)

    exp = expected_stock(
        ward.get("_opening_stock", counted),
        ward["counted_at"], now, delivered_in, issued_out + planned_out,
        ward["rate_per_hour"],
    )
    # transfer_gap: sets scanned out of this ward but not yet delivered anywhere
    transfer_gap = sum(t["qty"] for t in tasks
                       if t.get("src") == ward_id and t.get("status") == "in_transit")
    anomaly = ward.get("_anomaly", {"unusual": False, "score": 0})
    verdict = classify_discrepancy(counted, exp, anomaly, transfer_gap)
    return {
        "ward_id": ward_id,
        "name": ward["name"],
        "counted": counted,
        "expected": round(exp),
        "delta": verdict["delta"],
        "kind": verdict["kind"],
        "label": verdict["label"],
        "ok": verdict["ok"],
        "detail": verdict["detail"],
        "in_transit": transfer_gap,
    }
