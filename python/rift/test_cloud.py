"""The cloud job's watcher (`rift.cloud.watch`): when it stops a run, and what it reports.

    cd python
    python -m unittest rift.test_cloud
"""
import json
import os
import tempfile
import unittest

from .cloud import watch


def update(n, **values):
    return dict(type="update", update=n, time=1000.0 + 60 * n, grad_norm=0.8, loss_scale=65536.0, **values)


class Verdict(unittest.TestCase):
    def test_a_healthy_run_goes_on(self):
        rows = [update(n) for n in range(30)]
        self.assertEqual(watch.verdict(rows, started=0, hours=24, now=3600), ("go", ""))

    def test_the_budget_stops_it(self):
        decision, why = watch.verdict([update(1)], started=0, hours=2, now=2 * 3600)
        self.assertEqual(decision, "stop")
        self.assertIn("2-hour", why)

    def test_a_run_going_bad_stops_it_but_one_bad_update_does_not(self):
        rows = [update(n) for n in range(20)] + [update(20, skipped_steps=3)]
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "go")
        rows += [update(21 + n, loss_scale_floored=1) for n in range(watch.BAD_UPDATES - 1)]
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "stop")

    def test_a_frozen_network_stops_it(self):
        # b8-2026-11-06: about 0.6 at first, 0.001 once the loss scale had collapsed.
        rows = [update(n) for n in range(watch.EARLY)] + [dict(update(watch.EARLY + n), grad_norm=0.001) for n in range(watch.RECENT)]
        decision, why = watch.verdict(rows, started=0, hours=None, now=1)
        self.assertEqual(decision, "stop")
        self.assertIn("stopped learning", why)
        rows[-1]["grad_norm"] = 0.5
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "go")

    def test_trouble_long_ago_does_not_count(self):
        rows = [update(n, nonfinite_chunks=2) for n in range(10)] + [update(10 + n) for n in range(watch.RECENT)]
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "go")


class Summary(unittest.TestCase):
    def test_it_lists_the_evaluations_and_the_pace(self):
        rows = [update(n) for n in range(12)]
        rows.append(dict(type="eval", update=10, benchmark_proper_greedy_win_rate=0.6, benchmark_proper_greedy_ci_low=0.55, benchmark_proper_greedy_ci_high=0.65))
        text = watch.summary(rows, started=0, now=7200)
        self.assertIn("Update 11", text)
        self.assertIn("2.0 hours", text)
        self.assertIn("1.0 minutes an update", text)
        self.assertIn("| 10 | 60.0% (55.0% to 65.0%) |  |", text)

    def test_the_league_loops_exploiters(self):
        rows = [update(n) for n in range(3)]
        rows[-1]["league_x-r1_win_rate"] = 0.42
        rounds = [dict(round=1, main_update=50, name="x-r1", updates=23, target_win_rate=0.651, reason="win rate 0.651 against the target, the bar is 0.65"), dict(round=2, main_update=100, name="x-r2", updates=50, target_win_rate=None, reason="updates done")]
        text = watch.summary(rows, league=rounds)
        self.assertIn("## Exploiters", text)
        self.assertIn("| x-r1 | 50 | 23 | 65.1% | win rate 0.651 against the target, the bar is 0.65 | 42.0% |", text)
        self.assertIn("| x-r2 | 100 | 50 | n/a | updates done | not played yet |", text)
        self.assertNotIn("Exploiters", watch.summary(rows), "nothing without the league loop")
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "league.jsonl")
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps(rounds[0]) + "\n" + '{"round": 2, "na')
            self.assertEqual(watch.read_league(path), rounds[:1])

    def test_the_match_decisions_health_and_gate(self):
        rows = [update(n, approx_kl=0.01, match_approx_kl=2.0 + n, match_entropy_order=0.5, match_log_ratio_max=30.0) for n in range(12)]
        rows[-1]["match_approx_kl"] = 4.85e8
        rows.append(dict(type="eval", update=10, gate_proper_win_rate=0.55, gate_proper_ci_low=0.5, gate_proper_ci_high=0.6, gate_exam_win_rate=0.52, gate_exam_ci_low=0.47, gate_exam_ci_high=0.57))
        text = watch.summary(rows, started=0, now=7200)
        self.assertIn("## Match decisions", text)
        self.assertIn("| KL, game rows | 0.0100 | 0.0100 |", text)
        self.assertIn("| KL, match rows | 4.85e+08 |", text)
        self.assertIn("| Entropy, turn order | 0.500 | 0.500 |", text)
        self.assertNotIn("sideboard", text, "only what the log has")
        self.assertIn("| 10 | 55.0% (50.0% to 60.0%) | 52.0% (47.0% to 57.0%) |", text)
        # A run without match decisions, or a log from before the split, has no such section unless it has a field.
        self.assertNotIn("Match decisions", watch.summary([update(n, approx_kl=0.01) for n in range(3)]))
        older = watch.summary([update(n, match_clip_fraction=0.1, match_log_ratio_max=250.0) for n in range(3)])
        self.assertIn("| Largest log-ratio | 250.0 | 250.0 |", older)

    def test_an_empty_or_cut_log(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(watch.read_log(folder), [])
            with open(os.path.join(folder, "log.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps(update(0)) + "\n" + '{"type": "upd')
            self.assertEqual(len(watch.read_log(folder)), 1)
        self.assertIn("No update yet", watch.summary([]))


if __name__ == "__main__":
    unittest.main()
