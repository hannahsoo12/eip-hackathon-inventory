"""SIMULATED drip sensor feed for one ward. No device is connected.

It stands in for a drip monitor (such as the open-source DripOMeter design) and is not
that device's software or data. The numbers are scripted so every rehearsal is the same.
One batch holds one complete hour. Only events with new_set=True count as sets used.
"""
WARD = "B"
HISTORY = (4, 4, 5)       # new sets in the three hours before the demo opens, oldest first
LIVE = (6, 7, 8)          # new sets in each hour played after "Start drip feed"
SECONDS_PER_HOUR = 3      # compressed time on screen


def batch(hour):
    """Events for one hour. Hours 1 to 3 are played live; -2 to 0 are the history."""
    sets = LIVE[hour - 1] if hour > 0 else HISTORY[hour + 2]
    return [{"event_id": f"SIM-{WARD}-{hour}-{n}", "device": f"SIM-DRIP-{WARD}-{n:02d}",
             "new_set": True, "volume_ml": 0} for n in range(1, sets + 1)]
