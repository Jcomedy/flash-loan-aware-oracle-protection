"""Exercise the actual scripts on an idle localhost node after deployBaseline.ts.

Run separately from test_reports.py. Settings, output files, and chain state are
restored after each test so existing demo results are preserved.
"""

import json
import subprocess
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SETTINGS = ROOT / "experiments/settings.json"
RECEIPTS = ROOT / "results/baseline/receipts.json"
COMPARISON = ROOT / "results/baseline/ordinary-comparison.json"


def rpc(method, params):
    request = urllib.request.Request(
        "http://127.0.0.1:8545",
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        result = json.load(response)
    if "error" in result:
        raise RuntimeError(result["error"])
    return result["result"]


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.assertEqual(rpc("eth_chainId", []), "0x7a69", "Use the local Hardhat node")
        snapshot = rpc("evm_snapshot", [])
        self.addCleanup(rpc, "evm_revert", [snapshot])
        for path in [SETTINGS, RECEIPTS, COMPARISON]:
            original = path.read_bytes() if path.exists() else None
            self.addCleanup(self.restore_file, path, original)
        self.config = json.loads(SETTINGS.read_text())

    @staticmethod
    def restore_file(path, content):
        if content is None:
            path.unlink(missing_ok=True)
        else:
            path.write_bytes(content)

    def run_script(self, name, success=True):
        before = rpc("eth_getBlockByNumber", ["latest", False])["hash"]
        result = subprocess.run(
            ["npx", "hardhat", "run", f"scripts/{name}.ts", "--network", "localhost"],
            cwd=ROOT, text=True, capture_output=True, timeout=90,
        )
        self.assertEqual(rpc("eth_getBlockByNumber", ["latest", False])["hash"], before)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result

    def test_receipts_are_repeatable_and_use_real_gas(self):
        self.run_script("measureBaseline")
        first = json.loads(RECEIPTS.read_text())
        self.assertEqual([r["elapsedSeconds"] for r in first["records"]], [12, 24, 36])
        borrow = first["records"][-1]
        self.assertEqual(borrow["debt"], "300.0")
        self.assertEqual(borrow["referenceLimit"], "700.0")
        self.assertEqual(borrow["excessDebt"], "0.0")
        self.assertTrue(all(int(r["gasUsed"]) > 0 for r in first["records"]))
        self.run_script("measureBaseline")
        self.assertEqual(json.loads(RECEIPTS.read_text()), first)

    def test_ordinary_comparison_accepts_both_at_each_threshold(self):
        self.run_script("compareOrdinaryBorrow")
        results = json.loads(COMPARISON.read_text())["results"]
        self.assertEqual(len(results), 6)
        for threshold in [500, 1000, 2000]:
            pair = [r for r in results if r["thresholdBps"] == threshold]
            self.assertEqual([r["oracle"] for r in pair], ["spot", "protected"])
            self.assertEqual(pair[0]["block"], pair[1]["block"])
            for quote in pair:
                self.assertEqual(quote["outcome"], "accepted")
                self.assertEqual(quote["spot"], quote["twap"])
                self.assertEqual(quote["timestamp"], quote["end"])
                self.assertEqual(quote["end"] - quote["start"], 120)

    def test_reference_limit_rounds_collateral_value_before_ltv(self):
        SETTINGS.write_text(json.dumps(dict(
            self.config, collateralCOL="0.000000000000000003",
            borrowMUSDC="0.000000000000000001", referenceMUSDCperCOL="0.5",
        )))
        self.run_script("measureBaseline")
        borrow = json.loads(RECEIPTS.read_text())["records"][-1]
        self.assertEqual(borrow["referenceLimit"], "0.0")
        self.assertEqual(borrow["excessDebt"], "0.000000000000000001")

    def test_failed_borrow_restores_chain_and_does_not_replace_receipts(self):
        SETTINGS.write_text(json.dumps(dict(self.config, borrowMUSDC="1000")))
        previous = RECEIPTS.read_bytes() if RECEIPTS.exists() else None
        failure = self.run_script("measureBaseline", success=False)
        self.assertIn("Borrow exceeds LTV limit", failure.stderr)
        self.assertEqual(RECEIPTS.read_bytes() if RECEIPTS.exists() else None, previous)


class AvailabilityTests(unittest.TestCase):
    """The runner uses an isolated chain and checks time integrals and receipt debt."""

    @classmethod
    def setUpClass(cls):
        cls.runs = []
        output = ROOT / "results/availability/measurements.json"
        original = output.read_bytes() if output.exists() else None
        cls.addClassCleanup(WorkflowTests.restore_file, output, original)
        for _ in range(2):
            result = subprocess.run(["npx", "hardhat", "run", "scripts/measureAvailability.ts"],
                                    cwd=ROOT, text=True, capture_output=True, timeout=120)
            if result.returncode:
                raise AssertionError(result.stdout + result.stderr)
            cls.runs.append(json.loads(output.read_text())["runs"])

    def test_decisions_and_recovery(self):
        self.assertEqual(len(self.runs[0]), 11)
        for run in self.runs[0]:
            samples = run["samples"]
            self.assertEqual([s["elapsed"] for s in samples], list(range(0, 241, 12)))
            self.assertTrue(all(s["spotOutcome"] == "accepted" for s in samples))
            rejected = [s["elapsed"] for s in samples if s["protectedOutcome"] != "accepted"]
            if run["scenario"] == "stable":
                self.assertEqual(rejected, [])
            elif run["scenario"] == "missed_updates":
                self.assertEqual(rejected, [24, 36])
                self.assertEqual(samples[1]["age"], 24)
            else:
                expected = {(60, 1000): 36, (120, 1000): 60, (240, 1000): 120,
                            (120, 500): 96, (120, 2000): 12}[(run["window"], run["threshold"])]
                self.assertEqual(rejected, list(range(0, expected, 12)))
            self.assertEqual({r["oracle"] for r in run["borrowReceipts"]}, {"spot", "protected"})

    def test_measurements_repeat_without_wall_clock_metadata(self):
        def values(runs):
            return [[(s["elapsed"], s["spot"], s["twap"], s["age"], s["end"] - s["start"],
                      s["spotOutcome"], s["protectedOutcome"]) for s in r["samples"]] for r in runs]
        self.assertEqual(values(self.runs[0]), values(self.runs[1]))


if __name__ == "__main__":
    unittest.main()
