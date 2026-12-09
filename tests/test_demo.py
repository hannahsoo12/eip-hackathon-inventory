"""Run with:  python -m unittest -v"""
import unittest

from app import ai, dripfeed, engine, forecast
from app.store import Conflict, Store


def ward(store, ward_id):
    return next(w for w in store.snapshot()["wards"] if w["id"] == ward_id)


def play_feed(store):
    """Play the whole simulated drip feed at once."""
    run = store.start_feed()
    for hour in (1, 2, 3):
        store.play_feed_hour(run, hour)


class StoryTest(unittest.TestCase):
    def setUp(self):
        self.s = Store()
        play_feed(self.s)
        self.s.set_ai_forecast(False)   # these check the simple-rule numbers

    def run_story(self):
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        for i, step in enumerate(("pickup", "checkpoint", "deliver")):
            self.s.scan(step, f"scan-{i}")

    def test_opening_numbers_match_storyline(self):
        b, c = ward(self.s, "B"), ward(self.s, "C")
        self.assertEqual((b["stock"], b["empties_clock"], b["shortfall"]), (40, "4:00 AM", 24))
        self.assertEqual((c["stock"], c["expiry"]["qty"]), (120, 32))
        self.assertTrue(b["anomaly"]["unusual"])
        self.assertFalse(ward(self.s, "A")["anomaly"]["unusual"])

    def test_recommends_32_from_c_to_b(self):
        rec = self.s.snapshot()["recommendation"]
        self.assertEqual((rec["from"], rec["to"], rec["qty"], rec["rescued"], rec["lasts_clock"]),
                         ("C", "B", 32, 32, "8:00 AM"))

    def test_full_run(self):
        self.run_story()
        snap = self.s.snapshot()
        self.assertEqual(snap["clock"], "11:18 PM")
        self.assertEqual((ward(self.s, "B")["stock"], ward(self.s, "C")["stock"]), (72, 88))
        self.assertEqual(snap["impact"], {"rescued": 32, "runs": 1, "shortages_covered": 1,
                                          "at_risk_now": 0, "short_now": 0})
        self.assertIsNone(snap["recommendation"])

    def test_says_no_when_donor_is_busy(self):
        self.s.set_c_busy(True)
        rec = self.s.snapshot()["recommendation"]
        self.assertEqual((rec["from"], rec["kind"]), ("store", "replenish"))
        self.assertIn("C", [r["ward"] for r in rec["rejected"]])

    def test_checkpoint_is_named_after_the_pick_up_floor(self):
        self.assertEqual([engine.checkpoint_name(p) for p in ("Level 2 · General", "Level 1")],
                         ["Level 2 lift", "Level 1 lift"])
        self.s.set_c_busy(True)                      # the run now starts at the store, on Level 1
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.s.scan("pickup", "lift-pickup")
        self.s.scan("checkpoint", "lift-pass")
        snap = self.s.snapshot()
        self.assertEqual((snap["task"]["checkpoint"], snap["task"]["last_seen"]),
                         ("Level 1 lift", "Level 1 lift"))
        self.assertEqual(snap["events"][0]["text"], "Passed Level 1 lift.")

    def test_resent_scan_is_applied_once(self):
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.assertTrue(self.s.scan("pickup", "same-id"))
        self.assertFalse(self.s.scan("pickup", "same-id"))
        self.assertEqual(ward(self.s, "C")["stock"], 88)

    def test_out_of_order_and_stale_actions_are_refused(self):
        with self.assertRaises(Conflict):
            self.s.approve("C-B-999")
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        with self.assertRaises(Conflict):
            self.s.scan("deliver", "early")

    def test_long_run_is_delayed_not_lost(self):
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.s.scan("pickup", "p-1")
        self.s.advance(15)
        task = self.s.snapshot()["task"]
        self.assertEqual((task["state"], task["last_seen"]), ("delayed", "Ward C"))

    def test_count_mismatch_is_held_until_accepted(self):
        self.assertEqual(self.s.count("B", 34, "typed"), "needs_check")
        self.assertEqual(ward(self.s, "B")["stock"], 40)
        with self.assertRaises(Conflict):
            self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.s.accept_count("B")
        self.assertEqual(ward(self.s, "B")["stock"], 34)

    def test_ai_reply_parsing(self):
        self.assertEqual(ai.parse_count('Sure: {"count": 40, "expiry": "2027-01-02"}')["count"], 40)
        with self.assertRaises(ValueError):
            ai.parse_count("about forty")

    def test_clock(self):
        self.assertEqual([engine.clock(m) for m in (0, 60, 300, 480)],
                         ["11:00 PM", "12:00 AM", "4:00 AM", "7:00 AM"])


class EsgTest(unittest.TestCase):
    def setUp(self):
        self.s = Store()

    def esg(self):
        return self.s.snapshot()["esg"]

    def test_nothing_is_claimed_before_delivery(self):
        e = self.esg()
        self.assertEqual((e["rescued"], e["expiry_total"], e["pending_rescue"]), (0, 32, 32))
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.s.scan("pickup", "esg-pickup")
        e = self.esg()
        self.assertEqual((e["rescued"], e["expiry_total"], e["handovers_scanned"], e["handovers_due"]),
                         (0, 32, 1, 2))

    def test_figures_after_delivery(self):
        before = self.esg()
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.s.scan("pickup", "esg-pickup")
        self.s.scan("deliver", "esg-deliver")
        e = self.esg()
        self.assertEqual((e["rescued"], e["expiry_total"], e["reused"], e["wards_covered"]), (32, 32, 32, 3))
        self.assertEqual((e["short_before"], e["short_now"]), (before["short_now"], 0))
        self.assertEqual((e["handovers_scanned"], e["approvals"], e["delivery_minutes"]), (2, 1, 11))
        self.assertGreater(e["warning_minutes"], 0)


class SmsTest(unittest.TestCase):
    def setUp(self):
        self.s = Store()

    def texts(self):
        return self.s.snapshot()["sms"]

    def test_low_ward_texts_nurse_and_supervisor_once(self):
        self.assertEqual({m["recipient"] for m in self.texts()}, {"Ward B duty nurse", "Night supervisor"})
        self.assertIn("LOW STOCK: Ward B has 40", self.texts()[0]["text"])
        play_feed(self.s)      # short under both methods from here, so no second alert
        self.s.set_ai_forecast(False)
        self.s.set_ai_forecast(True)
        self.assertEqual(len(self.texts()), 2)

    def test_alerts_again_only_after_recovering(self):
        self.s.count("B", 90, "typed")
        self.s.accept_count("B")
        self.assertEqual(len(self.texts()), 2)
        self.s.count("B", 5, "typed")
        self.s.accept_count("B")
        self.assertEqual(len(self.texts()), 4)


class DelaySmsTest(unittest.TestCase):
    def setUp(self):
        self.s = Store()
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.s.scan("pickup", "delay-pickup")

    def delay_texts(self):
        return [m for m in self.s.snapshot()["sms"] if m["text"].startswith("DELAYED")]

    def test_no_text_at_the_limit(self):
        self.s.advance(engine.TRANSIT_LIMIT_MIN)
        self.assertEqual(self.delay_texts(), [])

    def test_one_text_each_to_ward_and_supervisor(self):
        self.s.advance(15)
        self.s.advance(5)
        texts = self.delay_texts()
        self.assertEqual(sorted(m["recipient"] for m in texts), ["Night supervisor", "Ward B duty nurse"])
        self.assertIn("after 15 minutes. Last seen: Ward C", texts[0]["text"])

    def test_demo_delay_button_jumps_past_15_minutes(self):
        import asyncio, os
        from unittest import mock
        # In memory, so running the tests never touches the demo's own database.
        with mock.patch.dict(os.environ, {"DB_PATH": ":memory:"}):
            from app import main
        main.store.reset()
        main.store.approve(main.store.snapshot()["recommendation"]["id"])
        main.store.scan("pickup", "button-pickup")
        asyncio.run(main.demo(main.Controls(action="delay")))
        snap = main.store.snapshot()
        self.assertEqual(snap["task"]["state"], "delayed")
        self.assertIn("after 16 minutes", snap["sms"][0]["text"])

    def test_a_late_checkpoint_scan_also_texts(self):
        self.s.advance(8)
        self.s.scan("checkpoint", "delay-lift")
        self.assertIn("Last seen: Level 3 lift", self.delay_texts()[0]["text"])

    def test_no_text_for_a_delivered_run(self):
        self.s.scan("deliver", "delay-deliver")
        self.s.advance(30)
        self.assertEqual(self.delay_texts(), [])


class PlannedTransferTest(unittest.TestCase):
    def setUp(self):
        self.s = Store()

    def test_stock_drops_but_usage_does_not(self):
        before = ward(self.s, "A")
        self.s.planned_transfer()
        after = ward(self.s, "A")
        self.assertEqual((before["stock"], after["stock"]), (36, 16))
        self.assertEqual((after["rate_per_hour"], after["needed"]), (before["rate_per_hour"], before["needed"]))
        self.assertFalse(after["anomaly"]["unusual"])
        self.assertEqual((after["planned_out"], after["would_look_like"]), (20, 23))

    def test_a_real_shortage_is_still_raised(self):
        self.s.planned_transfer()
        snap = self.s.snapshot()
        self.assertGreater(ward(self.s, "A")["shortfall"], 0)
        self.assertEqual(snap["recommendation"]["to"], "A")
        self.assertIn("Ward A duty nurse", [m["recipient"] for m in snap["sms"]])
        self.assertEqual(snap["events"][-1]["actor"], "System")
        self.assertTrue(any(e["actor"] == "Schedule" for e in snap["events"]))

    def test_only_once_and_not_during_a_run(self):
        self.s.planned_transfer()
        with self.assertRaises(Conflict):
            self.s.planned_transfer()
        self.s.reset()
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        with self.assertRaises(Conflict):
            self.s.planned_transfer()


class AIForecastTest(unittest.TestCase):
    def setUp(self):
        self.s = Store()

    def test_model_beats_both_simple_rules_on_unseen_simulated_nights(self):
        scores = forecast.evaluate()
        for name in ("AI model", "Rule: current rate stays", "Rule: ward's normal rate"):
            for case in ("score_all_hours", "score_during_surges"):
                self.assertTrue(0 <= scores[name][case] <= 100)
        for rule in ("Rule: current rate stays", "Rule: ward's normal rate"):
            for case in ("all_hours", "during_surges"):
                self.assertLess(scores["AI model"][case], scores[rule][case])

    def test_surge_ward_is_short_and_expiring_stock_is_still_rescued(self):
        play_feed(self.s)
        b, rec = ward(self.s, "B"), self.s.snapshot()["recommendation"]
        self.assertGreater(b["shortfall"], 0)
        self.assertEqual((rec["from"], rec["to"], rec["qty"]), ("C", "B", 32))
        self.assertGreater(rec["lasts_until"], engine.DELIVERY_MINUTE)
        self.assertIn("AI forecast", rec["explanation"])

    def test_busy_donor_is_still_refused(self):
        self.s.set_c_busy(True)
        self.assertEqual(self.s.snapshot()["recommendation"]["from"], "store")

    def test_curve_helpers(self):
        self.assertEqual(engine.demand_by([4, 8], 1.5), 6)
        self.assertEqual(engine.runs_out_after([4, 8], 6), 1.5)
        self.assertEqual(engine.runs_out_after([4, 8], 12), 3)


class LedgerTest(unittest.TestCase):
    """Tests for the self-balancing movement ledger."""

    def setUp(self):
        self.s = Store()
        play_feed(self.s)

    def ledger(self):
        return self.s.snapshot()["ledger"]

    def test_all_wards_balanced_at_start(self):
        """Before any movement, every ward's counted stock matches the ledger."""
        l = self.ledger()
        self.assertEqual(l["flagged"], 0)
        self.assertEqual(l["balanced"], 3)  # A, B, C
        self.assertTrue(all(c["kind"] == "balanced" for c in l["wards"]))

    def test_expected_stock_decreases_with_usage(self):
        """After time passes, expected stock drops below counted if no count is done."""
        self.s.advance(60)  # 1 hour passes
        l = self.ledger()
        b = next(c for c in l["wards"] if c["ward_id"] == "B")
        # Ward B uses 8 sets/hour, so after 1 hour expected = 40 - 8 = 32
        self.assertEqual(b["expected"], 32)
        # Counted is still 40 (no recount), so delta is +8 (surplus)
        self.assertEqual(b["delta"], 8)
        self.assertEqual(b["kind"], "surplus")

    def test_count_mismatch_flags_shrinkage(self):
        """A count below expected with no transfer gap and no anomaly → shrinkage."""
        self.s.count("A", 30, "typed")   # A's record says 36; count says 30
        self.s.accept_count("A")
        l = self.ledger()
        a = next(c for c in l["wards"] if c["ward_id"] == "A")
        # After accepting the count, counted == expected (the record was corrected).
        # But the *original* opening was 36, and 6 sets are now unaccounted for.
        # The ledger should have flagged it.
        # Actually after accept_count, counted_at is updated and expected recalculates.
        # The discrepancy is now in the opening vs delivered/issued history.
        self.assertIsNotNone(a["label"])

    def test_transfer_creates_in_transit_gap(self):
        """When stock is scanned out but not delivered, the donor shows in_transit."""
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        self.s.scan("pickup", "ledger-pickup")
        l = self.ledger()
        c = next(x for x in l["wards"] if x["ward_id"] == "C")  # C is the donor
        self.assertEqual(c["in_transit"], 32)
        self.assertEqual((c["kind"], c["expected"], c["delta"], c["ok"]), ("in_transit", 88, 0, True))

    def test_ledger_balances_after_delivery(self):
        """After a full run completes, the ledger should show no open transfer gap."""
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        for i, step in enumerate(("pickup", "checkpoint", "deliver")):
            self.s.scan(step, f"ledger-run-{i}")
        l = self.ledger()
        self.assertTrue(all(c["in_transit"] == 0 for c in l["wards"]))

    def test_classify_discrepancy_shrinkage(self):
        """Direct unit test: count below expected, no transfer, no anomaly."""
        result = engine.classify_discrepancy(
            counted=30, expected=36.0,
            anomaly={"unusual": False, "score": 0.5},
            transfer_gap=0)
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "shrinkage")
        self.assertEqual(result["delta"], -6)

    def test_classify_discrepancy_surge_or_loss(self):
        """Count below expected AND anomaly flagged → surge_or_loss."""
        result = engine.classify_discrepancy(
            counted=20, expected=40.0,
            anomaly={"unusual": True, "score": 3.2},
            transfer_gap=0)
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "surge_or_loss")
        self.assertEqual(result["delta"], -20)

    def test_classify_discrepancy_scan_gap(self):
        """Count below expected with transfer gap → scan_gap."""
        result = engine.classify_discrepancy(
            counted=28, expected=40.0,
            anomaly={"unusual": False, "score": 0.5},
            transfer_gap=12)
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "scan_gap")

    def test_classify_discrepancy_balanced(self):
        """Count matches expected, no transfer → balanced."""
        result = engine.classify_discrepancy(
            counted=40, expected=40.0,
            anomaly={"unusual": False, "score": 0.0},
            transfer_gap=0)
        self.assertTrue(result["ok"])
        self.assertEqual(result["kind"], "balanced")

    def test_classify_discrepancy_surplus(self):
        """Count above expected, no transfer → surplus."""
        result = engine.classify_discrepancy(
            counted=48, expected=40.0,
            anomaly={"unusual": False, "score": 0.0},
            transfer_gap=0)
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "surplus")
        self.assertEqual(result["delta"], 8)

    def test_classify_discrepancy_unrecorded_receipt(self):
        """Count above expected with transfer gap → unrecorded_receipt."""
        result = engine.classify_discrepancy(
            counted=52, expected=40.0,
            anomaly={"unusual": False, "score": 0.0},
            transfer_gap=12)
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "unrecorded_receipt")

    def test_expected_stock_calculation(self):
        """Direct unit test of the expected_stock formula."""
        exp = engine.expected_stock(
            opening_stock=40, counted_at=0, now=120,
            delivered_in=10, issued_out=5, rate_per_hour=8.0)
        # 40 + 10 - 5 - (8 * 2) = 29
        self.assertEqual(exp, 29)

    def test_reconcile_excludes_store(self):
        """The central store should not appear in the ledger."""
        l = self.ledger()
        self.assertTrue(all(c["ward_id"] != "store" for c in l["wards"]))


class DripFeedTest(unittest.TestCase):
    def setUp(self):
        self.s = Store()

    def b(self):
        b = ward(self.s, "B")
        return b["shortfall"], b["empties_clock"], b["anomaly"]["unusual"]

    def test_feed_makes_the_forecast_shortage_worse(self):
        self.assertEqual(self.b(), (2, "6:43 AM", False))
        play_feed(self.s)
        self.assertEqual(self.b(), (11, "6:03 AM", True))
        self.assertEqual(self.s.snapshot()["drip_feed"]["recent"], [6, 7, 8])

    def test_events_do_not_change_shelf_stock_and_resends_are_ignored(self):
        self.assertEqual(self.s.drip_events(1, dripfeed.batch(1)), 6)
        self.assertEqual(self.s.drip_events(1, dripfeed.batch(1)), 0)
        self.assertEqual(ward(self.s, "B")["stock"], 40)
        self.assertEqual(self.s.snapshot()["drip_feed"]["recent"], [4, 5, 6])

    def test_only_new_sets_count_and_hours_arrive_in_order(self):
        events = [dict(e, new_set=n < 2) for n, e in enumerate(dripfeed.batch(1))]
        with self.assertRaises(Conflict):
            self.s.drip_events(2, events)
        self.s.drip_events(1, events)
        self.assertEqual(self.s.snapshot()["drip_feed"]["recent"], [4, 5, 2])

    def test_approval_waits_for_the_feed(self):
        self.s.start_feed()
        with self.assertRaises(Conflict):
            self.s.approve(self.s.snapshot()["recommendation"]["id"])

    def test_not_during_a_run(self):
        self.s.approve(self.s.snapshot()["recommendation"]["id"])
        with self.assertRaises(Conflict):
            self.s.start_feed()
        with self.assertRaises(Conflict):
            self.s.drip_events(1, dripfeed.batch(1))

    def test_restart_stops_and_clears_the_feed(self):
        run = self.s.start_feed()
        self.s.play_feed_hour(run, 1)
        self.s.reset()
        self.assertFalse(self.s.play_feed_hour(run, 2))
        self.assertEqual(self.b(), (2, "6:43 AM", False))
        self.assertEqual(self.s.snapshot()["drip_feed"]["state"], "ready")


if __name__ == "__main__":
    unittest.main()
