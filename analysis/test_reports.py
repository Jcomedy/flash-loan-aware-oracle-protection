"""Regression tests for the modeled results and saved-demo reports."""

import csv
import io
import json
import sqlite3
import tempfile
import unittest
from contextlib import redirect_stdout
from decimal import Decimal
from pathlib import Path

from baseline_report import COLUMNS, report
from duration import main, replay

SETTINGS = Path(__file__).resolve().parents[1] / "experiments/settings.json"


class DurationTests(unittest.TestCase):
    def setUp(self):
        self.config = json.loads(SETTINGS.read_text())

    def test_ordinary_quotes_stay_at_reference_and_pass(self):
        for threshold in [500, 1000, 2000]:
            quotes = list(replay(self.config, "ordinary", 10, threshold))
            self.assertTrue(all(q.spot == q.twap == q.reference == 1 for q in quotes))
            self.assertTrue(all(q.gate == "accept" for q in quotes))

    def test_temporary_peaks_and_recovery(self):
        for duration, peak in [(1, 1.02), (5, 1.10), (10, 1.20)]:
            with self.subTest(duration=duration):
                quotes = list(replay(self.config, "temporary", duration, 1000))
                self.assertEqual(max(q.twap for q in quotes), peak)
                self.assertEqual(quotes[0].twap, 1)
                self.assertEqual(quotes[0].spot, 1.2)
                self.assertEqual(quotes[-1].twap, 1)
                self.assertTrue(all(q.reference == 1 for q in quotes))

    def test_persistent_step_acceptance_and_response_time(self):
        quotes = list(replay(self.config, "legitimate_step", 10, 1000))
        self.assertEqual(next(q.seconds for q in quotes if q.gate == "accept"), 60)
        # Decimal avoids moving the 5% boundary through binary float rounding.
        settled = next(q.seconds for q in quotes
                       if abs(Decimal(str(q.twap)) - Decimal("1.2")) <= Decimal("0.06"))
        self.assertEqual(settled, 84)
        self.assertTrue(all(q.reference == 1.2 for q in quotes))

    def test_deviation_boundary_is_inclusive(self):
        self.assertEqual(next(replay(self.config, "temporary", 1, 2000)).gate, "accept")
        self.assertEqual(next(replay(self.config, "temporary", 1, 1999)).gate, "reject")

    def test_invalid_intervals_are_rejected(self):
        for overrides in [{"windowSeconds": 0}, {"windowSeconds": 119}, {"blockSeconds": 0}]:
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                list(replay(dict(self.config, **overrides), "temporary", 1, 1000))

    def test_exports_agree_and_archive_each_run(self):
        with tempfile.TemporaryDirectory() as directory, redirect_stdout(io.StringIO()):
            out = Path(directory)
            main(SETTINGS, out)
            first_csv = (out / "quotes.csv").read_bytes()
            with (out / "quotes.csv").open(newline="") as file:
                rows = list(csv.reader(file))
            self.assertEqual(len(rows) - 1, 273)
            self.assertTrue((out / "duration.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))
            main(SETTINGS, out)
            self.assertEqual((out / "quotes.csv").read_bytes(), first_csv)
            with sqlite3.connect(out / "runs.sqlite") as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM runs").fetchone()[0], 2)
                self.assertEqual(db.execute("SELECT run_id, COUNT(*) FROM quotes GROUP BY run_id").fetchall(),
                                 [(1, 273), (2, 273)])
                cursor = db.execute("SELECT scenario, duration_blocks, threshold_bps, seconds, spot, twap, reference, gate FROM quotes WHERE run_id = 1")
                self.assertEqual(rows[0], [column[0] for column in cursor.description])
                self.assertEqual(rows[1:], [[str(value) for value in row] for row in cursor])


class BaselineReportTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.source = Path(self.directory.name) / "demo.json"
        self.out = Path(self.directory.name) / "report"
        self.data = {
            "status": "PASS", "chainId": "31337", "timestamp": "2026-12-08T12:00:00Z",
            "states": [{"Stage": "After Borrow", "DepositedCollateral": "1000.0",
                        "OutstandingDebt": "300.0", "BorrowLimit": "700.0",
                        "AvailableBorrow": "400.0", "LendingLiquidity": "499700.0",
                        "OraclePrice": "1.0"}],
        }

    def render(self):
        self.source.write_text(json.dumps(self.data))
        with redirect_stdout(io.StringIO()):
            report(self.source, self.out)

    def test_csv_preserves_recorded_values_and_units(self):
        self.render()
        with (self.out / "baseline.csv").open(newline="") as file:
            rows = list(csv.reader(file))
        self.assertEqual(rows[0], list(COLUMNS.values()))
        self.assertEqual(rows[1], ["After Borrow", "1000.0", "300.0", "700.0", "400.0", "499700.0", "1.0"])

    def test_html_escapes_source_text(self):
        self.data["states"][0]["Stage"] = "<script>alert(1)</script>"
        self.render()
        html = (self.out / "baseline.html").read_text()
        self.assertNotIn("<script>", html)
        self.assertIn("&lt;script&gt;", html)

    def test_identical_export_is_archived_once(self):
        self.render()
        self.render()
        with sqlite3.connect(self.out / "runs.sqlite") as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM runs").fetchone()[0], 1)
            self.assertEqual(json.loads(db.execute("SELECT demo_json FROM runs").fetchone()[0]), self.data)

    def test_different_exports_are_retained(self):
        self.render()
        self.data["timestamp"] = "2026-12-08T13:00:00Z"
        self.render()
        with sqlite3.connect(self.out / "runs.sqlite") as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM runs").fetchone()[0], 2)

    def test_incomplete_demo_is_rejected(self):
        valid_demo = self.data.copy()
        for invalid in [{"status": "FAIL"}, {"states": []}]:
            self.data = dict(valid_demo, **invalid)
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.render()


if __name__ == "__main__":
    unittest.main()
