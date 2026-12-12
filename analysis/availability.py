"""Export borrowing availability measurements as CSV and charts."""

import csv
import hashlib
import json
import sqlite3
from pathlib import Path


def summarize(data):
    rows = []
    for run in data["runs"]:
        samples = run["samples"]
        rejected = [s for s in samples if s["protectedOutcome"] != "accepted"]
        accepted = [s for s in samples if s["protectedOutcome"] == "accepted"]
        recovery = next((s["elapsed"] for s in accepted if rejected and s["elapsed"] > rejected[-1]["elapsed"]), None)
        receipts = {r["oracle"]: r for r in run["borrowReceipts"]}
        rows.append({
            "scenario": run["scenario"], "window_seconds": run["window"], "threshold_bps": run["threshold"],
            "requests": len(samples), "spot_rejected": sum(s["spotOutcome"] != "accepted" for s in samples),
            "protected_rejected": len(rejected), "rejected_percent": round(100 * len(rejected) / len(samples), 2),
            "first_accepted_seconds": accepted[0]["elapsed"] if accepted else None,
            "recovered_seconds": recovery,
            "within_five_percent_seconds": next((s["elapsed"] for s in samples if s["withinFivePercent"]), None),
            "spot_borrow_gas": int(receipts["spot"]["gasUsed"]),
            "protected_borrow_gas": int(receipts["protected"]["gasUsed"]),
            "update_gas_min": min(int(u["gasUsed"]) for u in run["updates"]),
            "update_gas_max": max(int(u["gasUsed"]) for u in run["updates"]),
        })
    return rows


def plot(data, summary, out):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    plt.rcParams.update({"font.size": 11, "axes.spines.top": False, "axes.spines.right": False})
    config = data["config"]
    base = next(r for r in data["runs"] if r["scenario"] == "repricing"
                and r["window"] == config["baseWindowSeconds"] and r["threshold"] == config["baseThresholdBps"])
    base_summary = next(r for r in summary if r["scenario"] == "repricing"
                        and r["window_seconds"] == base["window"] and r["threshold_bps"] == base["threshold"])
    times = [s["elapsed"] for s in base["samples"]]
    fig, ax = plt.subplots(figsize=(9, 4.6))
    for field, label, style in [("spot", "Pool spot", "-"), ("twap", f'{base["window"]} s TWAP', "-"), ("reference", "Supplied reference", "--")]:
        ax.plot(times, [int(s[field]) / int(data["priceScale"]) for s in base["samples"]], style, label=label, linewidth=2)
    for field, label, color in [("recovered_seconds", "Borrowing resumes", "#2166ac"), ("within_five_percent_seconds", "TWAP within 5%", "#997000")]:
        value = base_summary[field]
        if value is not None:
            ax.axvline(value, color=color, linestyle=":", label=f"{label}: {value} s")
    ax.set(xlabel="Seconds after the ordinary purchase", ylabel="mUSDC per COL",
           title="Price response and borrowing recovery")
    ax.legend(loc="lower right", fontsize=9)
    fig.text(.12, .015, f'Local contracts • {base["threshold"] / 100:g}% deviation limit • reference {config["newReferencePrice"]} • samples every {config["observationSeconds"]} s', fontsize=9)
    fig.tight_layout(rect=(0, .05, 1, 1))
    fig.savefig(out / "response.png", dpi=180)
    plt.close(fig)

    groups = [
        (f'Window ({config["baseThresholdBps"] / 100:g}% deviation limit)', "window_seconds", [r for r in summary if r["scenario"] == "repricing" and r["threshold_bps"] == config["baseThresholdBps"]]),
        (f'Deviation limit ({config["baseWindowSeconds"]} s window)', "threshold_bps", [r for r in summary if r["scenario"] == "repricing" and r["window_seconds"] == config["baseWindowSeconds"]]),
    ]
    fig, axes = plt.subplots(1, 2, figsize=(10, 4.6), sharey=True)
    for ax, (title, parameter, rows) in zip(axes, groups):
        rows = sorted(rows, key=lambda row: row[parameter])
        labels = [f"{r[parameter]} s" if parameter == "window_seconds" else f"{r[parameter] / 100:g}%" for r in rows]
        bars = ax.bar(labels, [r["rejected_percent"] for r in rows], color="#346ca6", width=.55)
        ax.bar_label(bars, labels=[f'{r["protected_rejected"]}/{r["requests"]}' for r in rows], padding=5)
        ax.set(title=title, ylim=(0, 60), ylabel="Rejected eligible requests (%)")
    fig.suptitle("Borrowing rejections by oracle setting", fontsize=14)
    fig.text(.10, .015, f'Same {config["borrowMUSDC"]} mUSDC request • 0–{config["horizonSeconds"]} s, every {config["observationSeconds"]} s • one deterministic price path', fontsize=9)
    fig.tight_layout(rect=(0, .06, 1, .95))
    fig.savefig(out / "tradeoffs.png", dpi=180)
    plt.close(fig)


def main():
    out = Path("results/availability")
    raw = (out / "measurements.json").read_text()
    data = json.loads(raw)
    rows = summarize(data)
    with (out / "summary.csv").open("w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    digest = hashlib.sha256(raw.encode()).hexdigest()
    with sqlite3.connect(out / "runs.sqlite") as db:
        db.execute("CREATE TABLE IF NOT EXISTS runs(sha256 TEXT PRIMARY KEY, revision TEXT, measurements TEXT)")
        db.execute("INSERT OR IGNORE INTO runs VALUES(?,?,?)", (digest, data["revision"], raw))
    plot(data, rows, out)
    print(f"Saved {len(rows)} summaries and two figures; archived export {digest[:12]}")


if __name__ == "__main__":
    main()
