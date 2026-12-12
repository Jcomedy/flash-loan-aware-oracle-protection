"""Checks that the security report rejects inconsistent records and reproduces the saved tables."""
import copy
import gzip
import json
import tempfile
import unittest
from pathlib import Path

import security_report as sr

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "results/security/measurements.json.gz"


class SecurityReportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = json.loads(gzip.open(RAW).read())

    def test_saved_records_validate(self):
        sr.validate(self.data)

    def test_rejects_wrong_excess(self):
        bad = copy.deepcopy(self.data)
        bad["grid"][5]["excessDebt"] = str(int(bad["grid"][5]["excessDebt"]) + 1)
        with self.assertRaises(AssertionError):
            sr.validate(bad, check_hashes=False)

    def test_rejects_median_moved_by_one_market(self):
        bad = copy.deepcopy(self.data)
        row = next(r for r in bad["grid"] if r["oracle"] == "median" and r["markets"] == 1 and r["prefundPerMarket"] > 0)
        row["debt"] = str(800 * 10**18); row["excessDebt"] = str(100 * 10**18)
        with self.assertRaises(AssertionError):
            sr.validate(bad, check_hashes=False)

    def test_rejects_missing_attack(self):
        bad = copy.deepcopy(self.data)
        bad["grid"].pop()
        with self.assertRaises(AssertionError):
            sr.validate(bad, check_hashes=False)

    def test_tables_reproduce(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, A, B, C, D, M = sr.report(self.data, Path(tmp))
            for name in ["A-windows.csv", "B-thresholds.csv", "C-capital-duration.csv", "D-liquidity.csv", "median-one-vs-two-markets.csv"]:
                self.assertEqual((Path(tmp) / name).read_text(), (ROOT / "results/security" / name).read_text(), name)


if __name__ == "__main__":
    unittest.main()
