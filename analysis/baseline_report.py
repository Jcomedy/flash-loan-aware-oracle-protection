"""Export the saved Hardhat baseline as CSV, HTML, and a run archive."""

import argparse
import csv
import hashlib
import json
import sqlite3
from html import escape
from pathlib import Path

COLUMNS = {
    "Stage": "Stage",
    "DepositedCollateral": "Collateral (COL)",
    "OutstandingDebt": "Debt (mUSDC)",
    "BorrowLimit": "Limit (mUSDC)",
    "AvailableBorrow": "Available (mUSDC)",
    "LendingLiquidity": "Liquidity (mUSDC)",
    "OraclePrice": "Price (mUSDC/COL)",
}


def report(source, folder):
    data = json.loads(source.read_text())
    if data.get("status") != "PASS" or not data.get("states"):
        raise ValueError("Expected a completed baseline demo with recorded states.")
    rows = [[str(state[key]) for key in COLUMNS] for state in data["states"]]
    headings = list(COLUMNS.values())
    # A stable ID prevents archiving the same demo export more than once.
    demo_json = json.dumps(data, sort_keys=True)
    run_id = hashlib.sha256(demo_json.encode()).hexdigest()
    folder.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(folder / "runs.sqlite") as db:
        db.execute("""CREATE TABLE IF NOT EXISTS runs(
            id TEXT PRIMARY KEY, recorded_at TEXT, demo_json TEXT)""")
        db.execute(
            "INSERT OR IGNORE INTO runs VALUES (?, ?, ?)",
            (run_id, data["timestamp"], demo_json),
        )

    with (folder / "baseline.csv").open("w", newline="") as file:
        csv.writer(file).writerows([headings, *rows])

    write_html(folder / "baseline.html", headings, rows, data, run_id)
    print(f"Saved HTML, CSV and run database in {folder}")


def write_html(path, headings, rows, data, run_id):
    def table_row(values, tag):
        return "<tr>" + "".join(f"<{tag}>{escape(v)}</{tag}>" for v in values) + "</tr>"

    table = table_row(headings, "th") + "".join(table_row(row, "td") for row in rows)
    page = f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Baseline lending results</title>
<style>
body{{font:16px system-ui;color:#162837;max-width:1080px;margin:6vh auto;padding:0 20px}}
section{{overflow-x:auto}}table{{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}}
th,td{{padding:12px 8px;text-align:right;border-bottom:1px solid #ccd5db}}
th{{background:#edf3f6}}td:first-child,th:first-child{{text-align:left;white-space:nowrap}}
</style><h1>Baseline lending results</h1>
<p>Spot oracle · Local chain {escape(str(data["chainId"]))} · {escape(data["timestamp"])}</p>
<section><table>{table}</table></section>
<p>Source: Hardhat lending demo, run {run_id[:12]}.</p></html>"""
    path.write_text(page)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?", default=Path("results/baseline-demo.json"))
    parser.add_argument("--out", type=Path, default=Path("results/baseline"))
    args = parser.parse_args()
    report(args.source, args.out)
