"""Demand forecasting model: scikit-learn gradient boosting on SIMULATED ward usage.

It predicts how many sets a ward will use over the next H hours from its normal pattern
and what it has used in the last few hours. It learns the behaviour of the simulator
below, so its scores say nothing about accuracy in a real hospital.

Evaluate with:  python -m app.forecast
"""
from functools import lru_cache
from math import cos, pi

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

BASE = {"A": 3.0, "B": 4.4, "C": 0.1}     # usual sets per hour at 11 PM
MAX_HOURS = 12
SEED = 32


def normal_rate(ward, hour):
    """Usual usage by hour of day: busiest mid-afternoon, quietest around 3 AM."""
    cycle = lambda h: 1 + 0.25 * cos((h - 15) / 24 * 2 * pi)
    return BASE[ward] * cycle(hour % 24) / cycle(23)


def simulate(ward, days, rng):
    """Hourly usage with occasional surges that persist for a while and fade."""
    usage, surge = np.zeros(days * 24), 0.0
    for t in range(days * 24):
        if surge and (rng.random() < 0.07 or surge < 0.5):
            surge = 0.0
        elif surge:
            surge *= rng.uniform(0.88, 1.06)
        elif rng.random() < 0.025:
            surge = rng.uniform(1.5, 14.0)
        usage[t] = rng.poisson(normal_rate(ward, t) + surge)
    return usage


def features(ward, start_hour, recent, hours):
    """recent: usage in the last three hours, oldest first."""
    usual = [normal_rate(ward, start_hour - 3 + i) for i in range(3)]
    extra = [r - u for r, u in zip(recent, usual)]
    usual_ahead = sum(normal_rate(ward, start_hour + i) for i in range(hours))
    return [hours, start_hour % 24, extra[-1], sum(extra) / 3, usual_ahead], usual_ahead


def dataset(days, seed, hours_choices):
    """Rows for training or testing. Target: use above normal over the next H hours."""
    rng = np.random.default_rng(seed)
    rows, targets, meta = [], [], []
    for ward in BASE:
        usage = simulate(ward, days, rng)
        for t in range(3, len(usage) - MAX_HOURS):
            hours = int(rng.choice(hours_choices))
            row, usual = features(ward, t % 24, usage[t - 3:t], hours)
            total = usage[t:t + hours].sum()
            rows.append(row)
            targets.append(total - usual)
            meta.append((ward, t % 24, hours, total, usage[t - 1], usual))
    return np.array(rows), np.array(targets), meta


class Forecaster:
    def __init__(self, days=500):
        x, y, _ = dataset(days, SEED, range(1, MAX_HOURS + 1))
        common = dict(max_iter=150, learning_rate=0.08, min_samples_leaf=40, random_state=SEED)
        self.expected = HistGradientBoostingRegressor(**common).fit(x, y)
        # "High" estimate: demand should stay below this about 8 times in 10.
        self.high = HistGradientBoostingRegressor(loss="quantile", quantile=0.8, **common).fit(x, y)

    def curve(self, ward, start_hour, recent):
        """Cumulative demand after 1..12 hours, as expected and high estimates."""
        rows, usual = zip(*(features(ward, start_hour, recent, h) for h in range(1, MAX_HOURS + 1)))
        x, usual = np.array(rows), np.array(usual)
        out = {}
        for name, model in (("expected", self.expected), ("high", self.high)):
            total = np.maximum.accumulate(np.maximum(model.predict(x) + usual, 0))
            out[name] = [round(float(v), 2) for v in total]
        out["high"] = [max(a, b) for a, b in zip(out["expected"], out["high"])]
        return out


@lru_cache(maxsize=1)
def get():
    return Forecaster()


@lru_cache(maxsize=256)
def curve(ward, start_hour, recent):
    return get().curve(ward, start_hour, recent)


@lru_cache(maxsize=1)
def evaluate(days=120, hours=8):
    """Compare with two simple methods on newly simulated nights the model never saw."""
    model = get()
    x, _, meta = dataset(days, SEED + 1, [hours])
    usual = np.array([m[5] for m in meta])
    truth = np.array([m[3] for m in meta])
    guesses = {
        "AI model": model.expected.predict(x) + usual,
        "Rule: current rate stays": np.array([m[4] * hours for m in meta]),
        "Rule: ward's normal rate": usual,
    }
    surge = np.array([m[4] - normal_rate(m[0], m[1] - 1) >= 3 for m in meta])
    result = {name: {"all_hours": round(float(np.abs(g - truth).mean()), 1),
                     "during_surges": round(float(np.abs(g - truth)[surge].mean()), 1) if surge.any() else 0.0}
              for name, g in guesses.items()}
    # Percentage score: 100 minus the total miss as a share of the sets actually used.
    for name, g in guesses.items():
        for key, rows in (("score_all_hours", slice(None)), ("score_during_surges", surge)):
            total_used = float(truth[rows].sum())
            if total_used > 0:
                miss = np.abs(g - truth)[rows].sum() / total_used
                result[name][key] = max(0, round(100 * (1 - float(miss))))
            else:
                result[name][key] = 100
    covered = (truth <= model.high.predict(x) + usual)
    result["high_estimate_coverage"] = {"all_hours": round(float(covered.mean()), 2),
                                        "during_surges": round(float(covered[surge].mean()), 2) if surge.any() else 1.0}
    return result


if __name__ == "__main__":
    print("Average error in sets over the next 8 hours (lower is better), simulated data:")
    for name, scores in evaluate().items():
        print(f"  {name:28} {scores}")
    for label, ward, recent in (("Ward B surge", "B", [6, 7, 8]), ("Ward A normal", "A", [3, 3, 3]),
                                ("Ward C normal", "C", [0, 0, 0]), ("Ward C busy", "C", [12, 13, 14])):
        curve = get().curve(ward, 23, recent)
        print(f"{label:14} next 8 h: expected {curve['expected'][7]}, high {curve['high'][7]}")
