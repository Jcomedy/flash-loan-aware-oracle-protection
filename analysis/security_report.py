"""Validate the attack measurements and write the CSVs, charts and trade-off table."""
import argparse
import gzip
import hashlib
import json
import sqlite3
from pathlib import Path

import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[1]
WEI = 10**18
NAMES = {"spot": "Spot", "twap": "TWAP + checks", "median": "Three-market median"}
COLORS = {"spot": "#737373", "twap": "#c17a28", "median": "#286a9c"}
plt.rcParams.update({"figure.dpi": 130, "axes.spines.top": False, "axes.spines.right": False, "font.size": 9})


def load(path):
    return json.loads(gzip.open(path).read())


def validate(data, check_hashes=True):
    required = {"contracts/ExperimentAttacker.sol", "contracts/LendingProtocol.sol", "contracts/OracleAdapter.sol", "contracts/TwapOracle.sol",
                "contracts/ThreeMarketMedianOracle.sol", "contracts/SimpleAMM.sol", "scripts/securityExperiments.ts", "experiments/config.json"}
    assert required <= set(data["hashes"]), "missing source hashes"
    if check_hashes:
        for path, digest in data["hashes"].items():
            assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest, f"{path} differs from the measured source"
    limit, value = int(data["referenceLimit"]), int(data["collateralValue"])
    assert limit == 700 * WEI and value == 1000 * WEI
    seen = set()
    for r in data["grid"]:
        key = (r["depth"], r["window"], r["threshold"], r["markets"], r["prefundPerMarket"], r["blocks"], r["flash"], r["oracle"])
        assert key not in seen, key
        seen.add(key)
        debt = int(r["debt"])
        assert int(r["excessDebt"]) == max(0, debt - limit)
        assert int(r["badDebtIfDefault"]) == max(0, debt - value)
        assert int(r["manipulationCost"]) == int(r["flashLegCost"]) + int(r["prefundCost"]) >= 0
        assert int(r["gas"]) > 0
        if not r["accepted"]:
            assert debt == 0 and r["reason"], r
        if r["prefundPerMarket"] == 0 and r["flash"] == 0:  # no manipulation
            assert r["accepted"] and debt == limit, r
        if r["oracle"] == "median" and r["markets"] == 1:  # one moved market can't lift the median
            assert int(r["excessDebt"]) == 0, r
        if r["oracle"] == "median":  # flash loans don't affect the median
            twin = [x for x in data["grid"] if x["oracle"] == "median" and x["flash"] == 0 and
                    all(x[k] == r[k] for k in ("depth", "window", "threshold", "markets", "prefundPerMarket", "blocks"))]
            assert twin and twin[0]["debt"] == r["debt"], r
    s = data["settings"]
    expected = len(s["poolDepths"]) * 5 * len(s["attacks"]["manipulatedMarkets"]) * (1 + (len(s["attacks"]["prefundPerMarketMUSDC"]) - 1) * len(s["attacks"]["durationBlocks"])) \
        * len(s["attacks"]["flashMUSDC"]) * 3
    assert data["quick"] or len(data["grid"]) == expected, (len(data["grid"]), expected)
    if not data["quick"]:
        configs = {(w, s["baseline"]["thresholdBps"]) for w in s["windowSeconds"]} | {(s["baseline"]["windowSeconds"], t) for t in s["thresholdBps"]}
        want = {(d, w, t, m, p, b, f, o) for d in s["poolDepths"] for w, t in configs for m in s["attacks"]["manipulatedMarkets"]
                for p in s["attacks"]["prefundPerMarketMUSDC"] for b in ([0] if p == 0 else s["attacks"]["durationBlocks"]) for f in s["attacks"]["flashMUSDC"]
                for o in ("spot", "twap", "median")}
        assert seen == want, "grid does not match the declared settings"
    for r in data["demoReplay"]:
        if r["outcome"] != "success":
            assert int(r["debt"]) == 0 and r["gas"] is None
        else:
            assert int(r["debt"]) == r["borrow"] * WEI


def frame(data):
    df = pd.DataFrame(data["grid"]).drop(columns=["preAttack"], errors="ignore")
    for c in ["capital", "debt", "excessDebt", "badDebtIfDefault", "flashFee", "flashLegCost", "prefundCost", "manipulationCost", "oraclePriceAtBorrow"]:
        df[c] = df[c].map(lambda v: int(v) / WEI).astype(float)
    df["gas"] = df["gas"].astype(int)
    df["attack"] = ~((df.prefundPerMarket == 0) & (df.flash == 0))
    df["success"] = df.excessDebt > 0
    df["netIfDefault"] = df.debt - 1000 - df.manipulationCost
    df["profitable"] = df.netIfDefault > 0
    df["outcome"] = df.reason.where(~df.accepted, "accepted")
    return df


def summary(df, by):
    a = df[df.attack]
    g = a.groupby(by + ["oracle"])
    out = pd.DataFrame({
        "attempts": g.size(),
        "successes": g.success.sum(),
        "success_rate_percent": (100 * g.success.mean()).round(1),
        "rejected_by_oracle": g.accepted.apply(lambda s: int((~s).sum())),
        "mean_excess_debt": g.excessDebt.mean().round(2),
        "max_excess_debt": g.excessDebt.max().round(2),
        "profitable_if_default": g.profitable.sum(),
    })
    def min_capital(x):
        s = x[x.success]
        return s.capital.min() if len(s) else float("nan")
    def cost_at_min(x):
        s = x[x.success]
        return s.sort_values(["capital", "manipulationCost"]).manipulationCost.iloc[0] if len(s) else float("nan")
    out["min_capital_for_success"] = g.apply(min_capital, include_groups=False)
    out["cost_at_min_capital"] = g.apply(cost_at_min, include_groups=False).round(2)
    return out.reset_index()


def bars(ax, table, xcol, ycol, title, ylabel, order=None):
    xs = order or sorted(table[xcol].unique())
    w = 0.26
    for k, name in enumerate(NAMES):
        t = table[table.oracle == name].set_index(xcol).reindex(xs)
        pos = [i + (k - 1) * w for i in range(len(xs))]
        ax.bar(pos, t[ycol], w, color=COLORS[name], label=NAMES[name])
        for x, v in zip(pos, t[ycol]):
            if v == 0: ax.text(x, 0, "0", ha="center", va="bottom", fontsize=7, color=COLORS[name])
    ax.set_xticks(range(len(xs)), [str(x) for x in xs])
    ax.set_title(title, fontsize=10)
    ax.set_ylabel(ylabel)


def report(data, out):
    out.mkdir(parents=True, exist_ok=True)
    s = data["settings"]
    df = frame(data)
    cw, ct = s["baseline"]["windowSeconds"], s["baseline"]["thresholdBps"]
    one = df[df.markets == 1]
    df.drop(columns=["attack"]).to_csv(out / "attacks.csv", index=False)

    # A: windows (threshold fixed), B: thresholds (window fixed); one manipulated market, 100k pools
    A = summary(one[(one.threshold == ct) & (one.depth == 100000)], ["window"])
    B = summary(one[(one.window == cw) & (one.depth == 100000)], ["threshold"])
    D = summary(one[(one.window == cw) & (one.threshold == ct)], ["depth"])
    M = summary(df[(df.window == cw) & (df.threshold == ct) & (df.depth == 100000)], ["markets"])
    A.to_csv(out / "A-windows.csv", index=False)
    B.to_csv(out / "B-thresholds.csv", index=False)
    D.to_csv(out / "D-liquidity.csv", index=False)
    M.to_csv(out / "median-one-vs-two-markets.csv", index=False)

    fig, axes = plt.subplots(2, 2, figsize=(10, 6.4))
    bars(axes[0, 0], A, "window", "success_rate_percent", "A. TWAP window: attacks producing excess debt", "% of attack attempts")
    bars(axes[1, 0], B, "threshold", "success_rate_percent", "B. Deviation tolerance (bps): attack success", "% of attack attempts")
    tw = one[(one.oracle == "twap") & (one.depth == 100000)]
    # A right: how long a 50k position must be held before the TWAP lender over-lends
    h = tw[(tw.threshold == ct) & (tw.prefundPerMarket == 50000)].groupby(["window", "blocks"]).excessDebt.max().unstack()
    ax = axes[0, 1]
    ax.imshow(h.values, cmap="Oranges", vmin=0, aspect="auto")
    ax.set_xticks(range(len(h.columns)), [f"{b} ({12*b}s)" for b in h.columns])
    ax.set_yticks(range(len(h.index)), [f"{w} s" for w in h.index])
    for i in range(h.shape[0]):
        for j in range(h.shape[1]):
            v = h.values[i, j]
            ax.text(j, i, f"{v:.0f}" if v else "blocked", ha="center", va="center", fontsize=8, color="white" if v else "black")
    ax.set_title("A. TWAP: excess debt after holding 50k (best flash)", fontsize=10)
    ax.set_xlabel("blocks held"); ax.set_ylabel("window")
    # B right: which final flash sizes slip past the deviation check
    f = tw[(tw.window == cw) & ((tw.prefundPerMarket > 0) | (tw.flash > 0))].groupby(["threshold", "flash"]).success.mean().unstack()
    ax = axes[1, 1]
    for t, row in f.iterrows():
        ax.plot([str(int(x / 1000)) + "k" for x in row.index], 100 * row.values, marker="o", label=f"{t / 100:.0f}%")
    ax.set_title("B. TWAP: success by final flash-loan size", fontsize=10)
    ax.set_xlabel("final flash loan (mUSDC)"); ax.set_ylabel("% of attempts"); ax.legend(title="tolerance", frameon=False, fontsize=8)
    axes[0, 0].legend(frameon=False, fontsize=8)
    axes[0, 0].set_xlabel("window (s), tolerance 10%")
    axes[1, 0].set_xlabel("tolerance (bps), window 120 s")
    fig.suptitle(f"One manipulated market, 100k pools, {int(A.attempts.iloc[0])} attempts per oracle and setting", fontsize=9)
    fig.tight_layout(); fig.savefig(out / "A-B-windows-thresholds.png"); plt.close(fig)

    # A extra: time to breach (shortest hold that gave excess) and oracle price error on accepted attacks
    acc = one[one.accepted & one.attack & (one.depth == 100000)]
    acc = acc.assign(price_error_percent=100 * (acc.oraclePriceAtBorrow - 1).abs())
    rows = []
    for (w, t, o), g in one[(one.depth == 100000) & one.attack].groupby(["window", "threshold", "oracle"]):
        a = acc[(acc.window == w) & (acc.threshold == t) & (acc.oracle == o)]
        breach = {p: g[(g.prefundPerMarket == p) & g.success].blocks.min() for p in s["attacks"]["prefundPerMarketMUSDC"] if p}
        rows.append({"window": w, "threshold": t, "oracle": o, "accepted_attacks": len(a),
                     "mean_price_error_percent": round(a.price_error_percent.mean(), 2) if len(a) else 0,
                     "max_price_error_percent": round(a.price_error_percent.max(), 2) if len(a) else 0,
                     **{f"blocks_to_breach_{p // 1000}k": (None if pd.isna(v) else int(v)) for p, v in breach.items()}})
    pd.DataFrame(rows).to_csv(out / "A-B-response-and-price-error.csv", index=False)

    # C extra: TWAP distortion before the final flash loan (read from the pre-attack quotes)
    dist = []
    for r in data["grid"]:
        q = r.get("preAttack")
        if q and r["markets"] == 1 and r["depth"] == 100000 and r["threshold"] == ct:
            dist.append({"window": r["window"], "prefund": r["prefundPerMarket"], "blocks": r["blocks"],
                         "twap_distortion_percent": round(100 * (int(q["markets"][0]["twap"]) / WEI - 1), 2),
                         "spot_distortion_percent": round(100 * (int(q["markets"][0]["spot"]) / WEI - 1), 2),
                         "spot_vs_twap_percent": round(100 * (int(q["markets"][0]["spot"]) / int(q["markets"][0]["twap"]) - 1), 2)})
    dist = pd.DataFrame(dist).drop_duplicates().sort_values(["window", "prefund", "blocks"])
    dist.to_csv(out / "C-twap-distortion.csv", index=False)
    fig, axes = plt.subplots(1, 3, figsize=(11, 3.3), sharey=True)
    for ax, w in zip(axes, s["windowSeconds"]):
        for p, g in dist[(dist.window == w) & (dist.prefund > 0)].groupby("prefund"):
            ax.plot(g.blocks, g.twap_distortion_percent, marker="o", label=f"{p // 1000}k held")
            ax.axhline(g.spot_distortion_percent.iloc[0], ls=":", lw=.8, color=ax.lines[-1].get_color())
        ax.set_title(f"{w} s window", fontsize=10); ax.set_xlabel("blocks held"); ax.set_xticks(s["attacks"]["durationBlocks"])
    axes[0].set_ylabel("TWAP above reference (%)"); axes[0].legend(frameon=False, fontsize=8)
    fig.suptitle("C. TWAP distortion while a position is held (dotted = spot); 100k pools", fontsize=9)
    fig.tight_layout(); fig.savefig(out / "C-twap-distortion.png"); plt.close(fig)

    # C: capital x duration, attacker best response over flash sizes (central config, 100k pools, one market)
    c = one[(one.window == cw) & (one.threshold == ct) & (one.depth == 100000) & (one.prefundPerMarket > 0)]
    idx = c.sort_values(["excessDebt", "manipulationCost"], ascending=[False, True]).groupby(["oracle", "prefundPerMarket", "blocks"]).head(1)
    best = idx[["oracle", "prefundPerMarket", "blocks", "flash", "excessDebt", "manipulationCost", "outcome"]].rename(
        columns={"flash": "best_flash", "excessDebt": "max_excess", "manipulationCost": "cost_of_best_attack"}).sort_values(
        ["oracle", "prefundPerMarket", "blocks"]).round(2)
    best.to_csv(out / "C-capital-duration.csv", index=False)
    fig, axes = plt.subplots(1, 3, figsize=(11, 3.4), sharey=True)
    for ax, name in zip(axes, NAMES):
        p = best[best.oracle == name].pivot(index="prefundPerMarket", columns="blocks", values="max_excess")
        im = ax.imshow(p.values, cmap="Reds", vmin=0, vmax=best.max_excess.max(), aspect="auto", origin="lower")
        ax.set_xticks(range(len(p.columns)), [f"{b}\n({12*b}s)" for b in p.columns])
        ax.set_yticks(range(len(p.index)), [f"{int(v/1000)}k" for v in p.index])
        for i in range(p.shape[0]):
            for j in range(p.shape[1]):
                ax.text(j, i, f"{p.values[i, j]:.0f}", ha="center", va="center", fontsize=8)
        ax.set_title(NAMES[name], fontsize=10); ax.set_xlabel("blocks held before borrowing")
    axes[0].set_ylabel("prefunded mUSDC")
    fig.colorbar(im, ax=axes, label="max excess debt (mUSDC)", shrink=.8)
    fig.suptitle("C. Prefunding x duration (attacker picks best flash size; 120 s window, 10% tolerance, 100k pools)", fontsize=9)
    fig.savefig(out / "C-capital-duration.png", bbox_inches="tight"); plt.close(fig)

    # D: liquidity - worst-case excess vs prefund, both depths
    fig, axes = plt.subplots(1, 3, figsize=(14, 3.6), gridspec_kw={"width_ratios": [1, 1, .8]})
    axes[1].sharey(axes[0])
    for ax, depth in zip(axes[:2], s["poolDepths"]):
        d = one[(one.window == cw) & (one.threshold == ct) & (one.depth == depth) & ((one.blocks == 10) | (one.prefundPerMarket == 0))]
        t = d.groupby(["oracle", "prefundPerMarket"]).excessDebt.max().reset_index()
        bars(ax, t, "prefundPerMarket", "excessDebt", f"D. {depth//1000}k-token pools", "max excess debt (mUSDC)")
        ax.set_xlabel("prefunded mUSDC (held 10 blocks), best flash size")
    axes[0].legend(frameon=False, fontsize=8)
    bars(axes[2], D, "depth", "success_rate_percent", "D. How often attacks succeed", "% of attack attempts")
    axes[2].set_xticks(range(len(s["poolDepths"])), [f"{d // 1000}k pools" for d in s["poolDepths"]])
    for p in axes[2].patches:
        if p.get_height(): axes[2].text(p.get_x() + p.get_width() / 2, p.get_height() + 1, f"{p.get_height():.0f}%", ha="center", fontsize=7)
    fig.suptitle("Deeper pools shrink the damage but not how often TWAP is beaten (120 s window, 10% tolerance)", fontsize=10)
    fig.tight_layout(); fig.savefig(out / "D-liquidity.png"); plt.close(fig)

    # Median 1 vs 2 markets
    m = df[(df.window == cw) & (df.threshold == ct) & (df.oracle == "median") & (df.blocks.isin([0, 10]))]
    t = m.groupby(["depth", "markets", "prefundPerMarket"]).excessDebt.max().reset_index()
    fig, ax = plt.subplots(figsize=(6.5, 3.4))
    for (depth, markets), g in t.groupby(["depth", "markets"]):
        ax.plot(g.prefundPerMarket / 1000, g.excessDebt, marker="o", ls="-" if markets == 2 else "--",
                color="#286a9c" if depth == 100000 else "#7fb0d4", label=f"{markets} of 3 markets, {depth//1000}k pools")
    ax.set_xlabel("prefunded mUSDC per manipulated market (thousands), held 10 blocks")
    ax.set_ylabel("max excess debt (mUSDC)")
    ax.set_title("Median oracle: one vs two manipulated markets", fontsize=10)
    ax.legend(frameon=False, fontsize=8)
    fig.tight_layout(); fig.savefig(out / "median-one-vs-two-markets.png"); plt.close(fig)

    # gas of attack transactions
    gas = df[df.attack].groupby(["oracle", "accepted"]).gas.median().unstack()
    gas.to_csv(out / "attack-gas.csv")
    # Smallest tested prefund that over-borrowed, per oracle, setting and hold time (any final flash size)
    pre = df[(df.markets == 1) & (df.prefundPerMarket > 0)]
    smallest = pre[pre.success].groupby(["oracle", "depth", "window", "threshold", "blocks"]).prefundPerMarket.min()
    smallest = smallest.reindex(pre.groupby(["oracle", "depth", "window", "threshold", "blocks"]).size().index).astype("Int64")
    smallest.rename("smallest_successful_prefund").reset_index().to_csv(out / "C-smallest-budget.csv", index=False, na_rep="none")

    # Proposal baseline: 50k prefund held 5 blocks, varying one setting at a time (best final flash per case)
    base = df[(df.markets == 1) & (df.prefundPerMarket == 50000) & (df.blocks == 5)]
    rows = []
    for label, q in [("A window", (base.threshold == ct) & (base.depth == 100000)), ("B tolerance", (base.window == cw) & (base.depth == 100000)),
                     ("D liquidity", (base.window == cw) & (base.threshold == ct))]:
        for key, g in base[q].groupby(["window", "threshold", "depth", "oracle"]):
            top = g.sort_values("excessDebt", ascending=False).iloc[0]
            rows.append({"experiment": label, "window": key[0], "threshold": key[1], "depth": key[2], "oracle": key[3],
                         "attempts": len(g), "successes": int(g.success.sum()), "max_excess": round(top.excessDebt, 2),
                         "best_flash": top.flash, "cost": round(top.manipulationCost, 2)})
    pd.DataFrame(rows).to_csv(out / "proposal-baseline.csv", index=False)
    return df, A, B, best, D, M


def demo_replay(data, out):
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    for r in data["demoReplay"]:
        q = r["preAttack"]["markets"]
        rows.append({"id": r["id"], "demo": r["demo"], "oracle": r["oracle"], "prefund": r["capital"], "blocks": r["blocks"],
                     "manipulated_markets": len(r["markets"]) if r["capital"] else 0, "threshold_bps": r["threshold"], "max_age_s": r["maxAge"],
                     "flash": r["flash"], "requested_borrow": r["borrow"], "outcome": r["outcome"], "debt": int(r["debt"]) / WEI,
                     "excess_debt": int(r["excessDebt"]) / WEI, "gas": int(r["gas"]) if r["gas"] else None,
                     "market0_spot_before_flash": int(q[0]["spot"]) / WEI, "market0_twap": int(q[0]["twap"]) / WEI,
                     "median_twap": sorted(int(x["twap"]) for x in q)[1] / WEI})
    df = pd.DataFrame(rows)
    df.to_csv(out / "replay.csv", index=False)
    grid = df[df.id.str.startswith("multiblock")]
    if len(grid):
        piv = grid[grid.oracle == "twap"].assign(ok=lambda x: x.outcome == "success").pivot_table(
            index=["prefund", "blocks"], columns="threshold_bps", values="ok", aggfunc="first")
        fig, ax = plt.subplots(figsize=(5.5, 3.6))
        ax.imshow(piv.values.astype(float), cmap="RdYlGn_r", vmin=0, vmax=1, aspect="auto")
        ax.set_xticks(range(len(piv.columns)), [f"{c/100:.0f}%" for c in piv.columns])
        ax.set_yticks(range(len(piv.index)), [f"{int(p/1000)}k / {b} blk" for p, b in piv.index])
        for i in range(piv.shape[0]):
            for j in range(piv.shape[1]):
                ax.text(j, i, "borrowed" if piv.values[i, j] else "rejected", ha="center", va="center", fontsize=7)
        ax.set_xlabel("deviation tolerance"); ax.set_title("Demo III replay: TWAP lender vs prefund + 50k flash", fontsize=9)
        fig.tight_layout(); fig.savefig(out / "demo3-twap-grid.png"); plt.close(fig)
    return df


def tradeoff(sec, out, final_csv):
    out.mkdir(parents=True, exist_ok=True)
    o = pd.read_csv(final_csv)
    o = o[(o.pool_depth == 100000)]
    rows = []
    for (w, t), g in sec[(sec.depth == 100000) & (sec.markets == 1)].groupby(["window", "threshold"]):
        for name in NAMES:
            a = g[(g.oracle == name) & g.attack]
            u = o[(o.window_seconds == w) & (o.tolerance_bps == t) & (o.oracle == name)]
            if u.empty: continue
            two = sec[(sec.depth == 100000) & (sec.markets == 2) & (sec.window == w) & (sec.threshold == t) & (sec.oracle == name) & sec.attack]
            rows.append({"window_seconds": w, "tolerance_bps": t, "oracle": name,
                         "attack_success_percent_1_market": round(100 * a.success.mean(), 1),
                         "attack_success_percent_2_markets": round(100 * two.success.mean(), 1),
                         "max_excess_debt_1_market": round(a.excessDebt.max(), 2),
                         "max_excess_debt_2_markets": round(two.excessDebt.max(), 2),
                         "ordinary_rejected_percent_rise": float(u[u.scenario == "rise"].rejected_percent.iloc[0]),
                         "ordinary_rejected_percent_all_scenarios": round(100 * u.rejected.sum() / u.requests.sum(), 1),
                         "recovery_seconds_rise": u[u.scenario == "rise"].recovery_seconds.iloc[0],
                         "borrow_gas": int(u[u.scenario == "stable"].borrow_gas.iloc[0]),
                         "observation_gas_per_cycle": int(u[u.scenario == "stable"].observation_gas_per_cycle.iloc[0])})
    t = pd.DataFrame(rows)
    t.to_csv(out / "security-vs-usability.csv", index=False)
    fig, axes = plt.subplots(1, 2, figsize=(11, 4), sharey=True)
    for name in NAMES:
        g = t[t.oracle == name]
        for ax, col, mk in [(axes[0], "attack_success_percent_1_market", "o"), (axes[1], "attack_success_percent_2_markets", "s")]:
            ax.scatter(g.ordinary_rejected_percent_all_scenarios, g[col], color=COLORS[name], s=g.borrow_gas / 3000, marker=mk,
                       label=NAMES[name], alpha=.85, edgecolor="k", lw=.4)
            for _, r in (g.head(1) if name != "twap" else g).iterrows():
                if name != "twap":
                    ax.annotate("all 5 settings", (r.ordinary_rejected_percent_all_scenarios, r[col]), fontsize=6, xytext=(6, 2), textcoords="offset points")
                    continue
                ax.annotate(f"{r.window_seconds}s/{r.tolerance_bps/100:.0f}%", (r.ordinary_rejected_percent_all_scenarios, r[col]),
                            fontsize=6, xytext=(4, 2), textcoords="offset points")
    axes[0].set_title("One manipulated market", fontsize=10); axes[1].set_title("Two of three markets manipulated", fontsize=10)
    for ax in axes:
        ax.set_xlabel("legitimate requests refused, all ordinary scenarios (%)")
        ax.set_ylabel("attack attempts producing excess debt (%)")
    axes[0].legend(frameon=False, fontsize=8, markerscale=.5)
    axes[0].set_ylim(-5, 105)
    fig.suptitle("Security vs usability (marker size = successful-borrow gas; 100k pools). Lower-left is better.", fontsize=9)
    fig.tight_layout(); fig.savefig(out / "security-vs-usability.png"); plt.close(fig)
    defense_summary(sec, o, out)
    return t


def defense_summary(sec, o, out):
    """One figure for the evaluation slide: which attacks each oracle stops, and what it costs honest users."""
    c = sec[(sec.depth == 100000) & (sec.window == 120) & (sec.threshold == 1000)]
    attacks = [("Flash loan only (50k, one tx)", (c.markets == 1) & (c.prefundPerMarket == 0) & (c.flash == 50000)),
               ("50k held 1 block + flash", (c.markets == 1) & (c.prefundPerMarket == 50000) & (c.blocks == 1)),
               ("50k held 5 blocks + flash", (c.markets == 1) & (c.prefundPerMarket == 50000) & (c.blocks == 5)),
               ("50k held 10 blocks (= window)", (c.markets == 1) & (c.prefundPerMarket == 50000) & (c.blocks == 10)),
               ("Two pools, 50k each, 10 blocks", (c.markets == 2) & (c.prefundPerMarket == 50000) & (c.blocks == 10))]
    grid = pd.DataFrame([[c[q & (c.oracle == n)].excessDebt.max() for n in NAMES] for _, q in attacks],
                        index=[a for a, _ in attacks], columns=list(NAMES))
    u = o[(o.window_seconds == 120) & (o.tolerance_bps == 1000)].set_index(["scenario", "oracle"])
    fig = plt.figure(figsize=(13, 4.6))
    g = fig.add_gridspec(1, 3, width_ratios=[1.5, 1, 1])
    ax = fig.add_subplot(g[0])
    ax.imshow(grid.values, cmap="Reds", vmin=0, vmax=grid.values.max(), aspect="auto")
    ax.set_xticks(range(3), [NAMES[n] for n in NAMES], fontsize=8)
    ax.set_yticks(range(len(grid)), grid.index, fontsize=8)
    for i in range(grid.shape[0]):
        for j in range(grid.shape[1]):
            v = grid.values[i, j]
            ax.text(j, i, f"+{v:,.0f}" if v else "blocked", ha="center", va="center", fontsize=9,
                    color="white" if v > grid.values.max() / 2 else "black", fontweight="bold" if not v else "normal")
    ax.set_title("Security: excess debt (mUSDC above the 700 limit)", fontsize=10)
    ax = fig.add_subplot(g[1])
    scen = [("rise", "Legit +20%\nrise"), ("fixed_purchase", "Large honest\ntrade"), ("one_source_paused", "One feed\npaused")]
    w = .26
    for k, n in enumerate(NAMES):
        vals = [u.loc[(sc, n), "rejected_percent"] for sc, _ in scen]
        pos = [i + (k - 1) * w for i in range(len(scen))]
        ax.bar(pos, vals, w, color=COLORS[n], label=NAMES[n])
        for x, v in zip(pos, vals):
            ax.text(x, v + .5, f"{v:.0f}", ha="center", fontsize=7)
    ax.set_xticks(range(len(scen)), [l for _, l in scen], fontsize=8)
    ax.set_ylabel("% of eligible loans refused"); ax.set_title("Usability: honest borrowers refused", fontsize=10)
    ax.set_ylim(0, 34); ax.legend(frameon=False, fontsize=7, loc="upper right")
    ax = fig.add_subplot(g[2])
    st = [u.loc[("stable", n)] for n in NAMES]
    ax.bar([0, 1, 2], [r.borrow_gas / 1000 for r in st], .4, color=[COLORS[n] for n in NAMES], label="borrow")
    ax.bar([0.4, 1.4, 2.4], [r.observation_gas_per_cycle / 1000 for r in st], .4, color=[COLORS[n] for n in NAMES], alpha=.45, hatch="//", label="keeper update")
    for x, r in zip([0, 1, 2], st):
        ax.text(x, r.borrow_gas / 1000 + 5, f"{r.borrow_gas / 1000:.0f}k", ha="center", fontsize=7)
        ax.text(x + .4, r.observation_gas_per_cycle / 1000 + 5, f"{r.observation_gas_per_cycle / 1000:.0f}k", ha="center", fontsize=7)
    ax.set_xticks([.2, 1.2, 2.2], ["Spot", "TWAP", "Median"], fontsize=8)
    ax.set_ylabel("thousand gas"); ax.set_title("Cost: gas per borrow and per update", fontsize=10)
    ax.legend(frameon=False, fontsize=7)
    fig.suptitle("Which defense helps, under what assumptions, and at what cost (120 s window, 10% tolerance, 100k pools)", fontsize=11)
    fig.tight_layout(); fig.savefig(out / "defense-summary.png", dpi=150); plt.close(fig)
    grid.round(2).to_csv(out / "defense-summary.csv")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=str(ROOT / "results/security/measurements.json.gz"))
    ap.add_argument("--skip-hash-check", action="store_true")
    a = ap.parse_args()
    data = load(a.input)
    validate(data, not a.skip_hash_check)
    sec, *_ = report(data, ROOT / "results/security")
    raw = Path(a.input).read_bytes()
    (ROOT / "results/security/provenance.json").write_text(json.dumps({"measurements_sha256": hashlib.sha256(raw).hexdigest(),
        "grid_attacks": len(data["grid"]), "demo_replay_attacks": len(data["demoReplay"]), "source_sha256": data["hashes"]}, indent=2) + "\n")
    demo_replay(data, ROOT / "results/attack-demos")
    tradeoff(sec, ROOT / "results/tradeoff", ROOT / "results/final/summary.csv")
    # One SQLite file with every run, for querying across experiments
    db = ROOT / "results/runs.sqlite"
    db.unlink(missing_ok=True)
    with sqlite3.connect(db) as con:
        sec.drop(columns=["attack"]).to_sql("attacks", con, index=False)
        pd.read_csv(ROOT / "results/attack-demos/replay.csv").to_sql("demo_replay", con, index=False)
        pd.read_csv(ROOT / "results/final/summary.csv").to_sql("ordinary", con, index=False)
    print(f"validated {len(data['grid'])} grid attacks and {len(data['demoReplay'])} replay attacks; reports written")


if __name__ == "__main__":
    main()
