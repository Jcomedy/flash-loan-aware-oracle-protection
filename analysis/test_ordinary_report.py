"""Checks for the ordinary-market report."""

import copy
import gzip
import json
import unittest
from pathlib import Path

from compare_oracles import summarize, validate

SETTINGS = Path(__file__).resolve().parents[1] / "experiments/config.json"


class ComparisonReportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = SETTINGS.parents[1] / "results/final/measurements.json.gz"
        cls.data = json.loads(gzip.decompress(source.read_bytes()))

    def test_saved_results_match_code_and_central_findings(self):
        validate(self.data)
        frame = summarize(self.data)
        self.assertEqual(len(frame), 213)
        center = frame[(frame.pool_depth == 100000) & (frame.window_seconds == 120) & (frame.tolerance_bps == 1000)]
        for scenario, counts in [("rise", [0, 5, 0]), ("one_source_paused", [0, 0, 3])]:
            rows = center[center.scenario == scenario].set_index("oracle")
            self.assertEqual([int(rows.loc[n, "rejected"]) for n in ["spot", "twap", "median"]], counts)

    def test_unknown_scenario_cannot_replace_a_missing_case(self):
        data = copy.deepcopy(self.data)
        data["runs"][0]["scenario"] = "unmeasured"
        with self.assertRaises(AssertionError):
            validate(data)

    def test_accepted_price_must_match_the_oracle_calculation(self):
        data = copy.deepcopy(self.data)
        data["runs"][0]["samples"][0]["decisions"][0]["price"] = "1"
        with self.assertRaises(AssertionError):
            validate(data)


if __name__ == "__main__":
    unittest.main()
