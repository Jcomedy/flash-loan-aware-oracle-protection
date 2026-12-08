"""Replay a controlled price history at fixed block intervals."""

import argparse
import csv
import json
import sqlite3
from collections import deque
from fractions import Fraction
from pathlib import Path
from typing import NamedTuple

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt


class Quote(NamedTuple):
    scenario: str
    duration_blocks: int
    threshold_bps: int
    seconds: int
    spot: float
    twap: float
    reference: float
    gate: str


def replay(config, scenario, duration, threshold):
    step = config["blockSeconds"]
    window = config["windowSeconds"]
    if min(window, step, duration) <= 0 or window % step:
        raise ValueError("Use a positive window divisible by the block interval.")
    window_blocks = window // step
    price_scale = 10**18
    base_price = int(Fraction(str(config["referenceMUSDCperCOL"])) * price_scale)
    changed_price = int(base_price * (1 + Fraction(str(config["priceChangePercent"])) / 100))

    # The full window before the first quote trades at the reference price.
    history = deque([base_price] * window_blocks, maxlen=window_blocks)
    for block in range(duration + window_blocks + 1):
        spot_price = base_price
        if scenario == "legitimate_step" or (scenario == "temporary" and block < duration):
            spot_price = changed_price

        # This quote uses completed intervals. The current spot enters the next average.
        twap_price = sum(history) // window_blocks
        reference_price = spot_price if scenario == "legitimate_step" else base_price
        # Match the adapter's integer deviation check; freshness is not modeled here.
        allowed_difference = twap_price * threshold // 10_000
        accepted = abs(spot_price - twap_price) <= allowed_difference
        yield Quote(
            scenario, duration, threshold, block * step,
            spot_price / price_scale, twap_price / price_scale, reference_price / price_scale,
            "accept" if accepted else "reject",
        )
        history.append(spot_price)


def main(config_path, out):
    config = json.loads(config_path.read_text())
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    for threshold in config["thresholdBps"]:
        for duration in config["durationBlocks"]:
            rows.extend(replay(config, "temporary", duration, threshold))
        for scenario in ["ordinary", "legitimate_step"]:
            rows.extend(replay(config, scenario, max(config["durationBlocks"]), threshold))
    with (out / "quotes.csv").open("w", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(Quote._fields)
        writer.writerows(rows)
    with sqlite3.connect(out / "runs.sqlite") as db:
        db.execute("CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY, config TEXT, source TEXT)")
        run_id = db.execute(
            "INSERT INTO runs(config, source) VALUES (?, ?)",
            (json.dumps(config), "fixed history"),
        ).lastrowid
        db.execute("""CREATE TABLE IF NOT EXISTS quotes(run_id INTEGER, scenario TEXT,
            duration_blocks INTEGER, threshold_bps INTEGER, seconds INTEGER,
            spot REAL, twap REAL, reference REAL, gate TEXT)""")
        db.executemany(
            "INSERT INTO quotes VALUES (?,?,?,?,?,?,?,?,?)",
            [(run_id, *quote) for quote in rows],
        )
    plot_duration(rows, config, out / "duration.png")
    print(f"Archived run {run_id}: {len(rows)} quote decisions")


def plot_duration(rows, config, destination):
    fig, ax = plt.subplots(figsize=(7, 4))
    for duration in config["durationBlocks"]:
        # Thresholds change the decision, not the TWAP, so plot each duration once.
        series = [
            quote for quote in rows
            if quote.scenario == "temporary" and quote.duration_blocks == duration
            and quote.threshold_bps == config["thresholdBps"][0]
        ]
        ax.plot(
            [quote.seconds for quote in series], [quote.twap for quote in series],
            marker="o", label=f"{duration} blocks",
        )
    ax.axhline(float(config["referenceMUSDCperCOL"]), color="gray", linestyle="--", label="Reference")
    ax.set(
        xlabel="Seconds since price changed", ylabel="TWAP (mUSDC per COL)",
        title="Response to a temporary price change",
    )
    ax.legend()
    fig.tight_layout()
    fig.savefig(destination, dpi=180)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, default=Path("experiments/settings.json"))
    parser.add_argument("--out", type=Path, default=Path("results/duration"))
    args = parser.parse_args()
    main(args.config, args.out)
