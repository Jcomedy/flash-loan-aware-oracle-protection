"""Summarize spot, guarded TWAP and three-market median measurements."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[1]
NAMES = {"spot": "Spot", "twap": "TWAP + checks", "median": "Three-market median"}
COLORS = {"spot": "#737373", "twap": "#c17a28", "median": "#286a9c"}
SCENARIOS = ["stable", "rise", "fall", "regular_trading", "all_updates_paused", "one_source_paused", "fixed_purchase"]


def summarize(data):
    rows = []
    for run in data["runs"]:
        receipts = {r["oracle"]: r for r in run["receipts"]}
        for name in NAMES:
            decisions = [next(d for d in s["decisions"] if d["oracle"] == name) for s in run["samples"]]
            rejected = [i for i, d in enumerate(decisions) if d["outcome"] != "accepted"]
            errors = []
            for s in run["samples"]:
                price = int(s["quotes"][0]["spot" if name == "spot" else "twap"])
                if name == "median": price = sorted(int(q["twap"]) for q in s["quotes"])[1]
                errors.append(100 * abs(price - int(s["reference"])) / int(s["reference"]))
            inaccurate = [i for i, error in enumerate(errors) if error > 5]
            def recovery(failures):
                if not failures: return 0
                i = failures[-1] + 1
                return run["samples"][i]["elapsed"] + 5 if i < len(decisions) else None
            update_gas = sum(sum(int(u["gas"]) for u in run["updates"] if u["pool"] == p)
                             / sum(u["pool"] == p for u in run["updates"]) for p in (range(3) if name == "median" else [0])) if name != "spot" else 0
            rows.append({"scenario": run["scenario"], "pool_depth": run["depth"], "window_seconds": run["window"],
                "tolerance_bps": run["threshold"], "oracle": name, "requests": len(decisions), "rejected": len(rejected),
                "rejected_percent": 100 * len(rejected) / len(decisions), "recovery_seconds": recovery(rejected),
                "sustained_accuracy_seconds": recovery(inaccurate), "mean_price_error_percent": sum(errors) / len(errors),
                "maximum_price_error_percent": max(errors), "borrow_gas": int(receipts[name]["gas"]),
                "observation_gas_per_cycle": round(update_gas), "ordinary_excess_debt_wei": int(receipts[name]["ordinaryExcessDebt"]),
                "stale_rejections": sum("Stale" in d["outcome"] for d in decisions),
                "deviation_rejections": sum(d["outcome"] == "Price deviation is too big" for d in decisions),
                "agreement_rejections": sum(d["outcome"] == "No agreeing market pair" for d in decisions)})
    return pd.DataFrame(rows)


def validate(data):
    for path, digest in data["hashes"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest, path
    seen = set()
    for r in data["runs"]:
        key = (r["scenario"], r["depth"], r["window"], r["threshold"])
        assert key not in seen
        seen.add(key)
        assert {p["oracle"] for p in r["receipts"]} == set(NAMES)
        for receipt in r["receipts"]:
            assert int(receipt["debt"]) == 300 * 10**18 and receipt["ordinaryExcessDebt"] == "0" and int(receipt["gas"]) > 0
        assert [s["elapsed"] for s in r["samples"]] == list(range(0, r["samples"][-1]["elapsed"] + 1, 12))
        for s in r["samples"]:
            assert int(s["referenceLimit"]) >= 300 * 10**18
            q = s["quotes"]; prices = sorted(int(p["twap"]) for p in q)
            pair = any((b-a)*10000 <= a*r["threshold"] for a,b in zip(prices,prices[1:]))
            expected = {"spot": "accepted", "twap": "accepted", "median": "accepted"}
            if q[0]["age"] > data["settings"]["maxAgeSeconds"]: expected["twap"] = "Stale observation"
            elif abs(int(q[0]["spot"])-int(q[0]["twap"])) > int(q[0]["twap"])*r["threshold"]//10000:
                expected["twap"] = "Price deviation is too big"
            if any(p["age"] > data["settings"]["maxAgeSeconds"] for p in q): expected["median"] = "Stale market observation"
            elif not pair: expected["median"] = "No agreeing market pair"
            assert {d["oracle"]:d["outcome"] for d in s["decisions"]} == expected
            quoted = {"spot": int(q[0]["spot"]), "twap": int(q[0]["twap"]), "median": prices[1]}
            assert all(d["price"] is None if expected[d["oracle"]] != "accepted"
                       else int(d["price"]) == quoted[d["oracle"]] for d in s["decisions"])
            assert all(p["end"]-p["start"] >= r["window"] and p["age"] == s["timestamp"]-p["end"] for p in q)
    settings=data["settings"]
    b=settings["baseline"]
    pairs={(w,b["thresholdBps"]) for w in settings["windowSeconds"]}|{(b["windowSeconds"],t) for t in settings["thresholdBps"]}
    expected_runs = {(scenario, depth, window, threshold) for scenario in SCENARIOS
                     for depth in [100000, 500000] for window, threshold in pairs}
    expected_runs.add(("eth_history", 1000, 120, 1000))
    assert seen == expected_runs, "Scenario or parameter coverage differs from the ordinary-market design"


def plots(data, frame, out):
    plt.rcParams.update({"font.size": 10, "axes.spines.top": False, "axes.spines.right": False})
    center=frame[(frame.pool_depth==100000)&(frame.window_seconds==120)&(frame.tolerance_bps==1000)]
    order=SCENARIOS
    labels=["Stable","Rise","Fall","Regular\ntrading","All updates\npaused","One source\npaused","Fixed\npurchase"]
    fig, ax=plt.subplots(figsize=(11,4.7))
    for j,name in enumerate(NAMES):
        values=[center[(center.scenario==s)&(center.oracle==name)].rejected_percent.iloc[0] for s in order]
        pos=[i+(j-1)*.23 for i in range(len(order))]
        ax.bar(pos,values,width=.23,label=NAMES[name],color=COLORS[name])
        for x,v in zip(pos,values):
            if v==0: ax.text(x,0,'0',ha='center',va='bottom',fontsize=7,color=COLORS[name])
    ax.set(xticks=list(range(len(order))),xticklabels=labels,ylabel="Eligible sampled requests rejected (%)",title="Borrowing availability under ordinary market conditions")
    ax.legend();fig.text(.12,.01,"120-second window; 10% tolerance; 24-second maximum age; 21 requests per scenario",fontsize=9)
    fig.tight_layout(rect=(0,.04,1,1));fig.savefig(out/'availability.png',dpi=180);plt.close(fig)

    fig,axes=plt.subplots(1,2,figsize=(11,4.4))
    for ax,variable,title,subset in [(axes[0],"window_seconds","Legitimate +20% rise: window",frame[(frame.tolerance_bps==1000)&(frame.pool_depth==100000)&(frame.scenario=="rise")]),
                                  (axes[1],"tolerance_bps","Legitimate +20% rise: tolerance",frame[(frame.window_seconds==120)&(frame.pool_depth==100000)&(frame.scenario=="rise")])]:
        for name in NAMES:
            rows=subset[subset.oracle==name].sort_values(variable)
            ax.plot(rows[variable]/(100 if variable=="tolerance_bps" else 1),rows.rejected_percent,'o-',label=NAMES[name],color=COLORS[name])
        ax.set(title=title,xlabel="Tolerance (%)" if variable=="tolerance_bps" else "Window (seconds)",ylabel="Eligible requests rejected (%)")
        ax.legend(fontsize=8)
    fig.text(.5,.01,'Spot and median refuse nothing here, so their lines overlap at 0. 21 requests per point.',ha='center',fontsize=8)
    fig.tight_layout(rect=(0,.04,1,1));fig.savefig(out/'parameters.png',dpi=180);plt.close(fig)

    fig,axes=plt.subplots(1,3,figsize=(12,4.3))
    rows=center[center.scenario=="stable"].set_index('oracle').loc[list(NAMES)]
    for ax,col,title in [(axes[0],'borrow_gas','Borrowing gas'),(axes[1],'observation_gas_per_cycle','Observation gas per cycle')]:
        bars=ax.bar(['Spot','TWAP','Median'],rows[col],color=list(COLORS.values()));ax.bar_label(bars,fmt='%.0f',padding=3,fontsize=8)
        ax.set(title=title,ylim=(0,rows[col].max()*1.2))
    rows=frame[(frame.scenario=='fixed_purchase')&(frame.window_seconds==120)&(frame.tolerance_bps==1000)]
    for name in NAMES:
        r=rows[rows.oracle==name].sort_values('pool_depth')
        axes[2].plot(r.pool_depth,r.rejected_percent,'o-',label=NAMES[name],color=COLORS[name])
    axes[2].set(title='Same ordinary purchase',xlabel='Reserve per pool token',ylabel='Requests rejected (%)',xticks=[100000,500000],xticklabels=['100,000','500,000'])
    axes[2].legend(fontsize=8);fig.tight_layout();fig.savefig(out/'gas-liquidity.png',dpi=180);plt.close(fig)

    r=next(r for r in data['runs'] if r['scenario']=='eth_history')
    fig,ax=plt.subplots(figsize=(10,4.4))
    times=[s['elapsed']/60 for s in r['samples']]
    ax.step(times,[int(s['reference'])/1e18 for s in r['samples']],where='post',label='Snapshot median reference',color='black',linestyle='--')
    for name in NAMES:
        values=[]
        for s in r['samples']:
            q=s['quotes'];values.append((sorted(int(p['twap']) for p in q)[1] if name=='median' else int(q[0]['spot' if name=='spot' else 'twap']))/1e18)
        ax.plot(times,values,label=NAMES[name],color=COLORS[name])
    ax.set(title='Local replay of the committed ETH/USD snapshot',xlabel='Simulated minutes',ylabel='Mock USD per mock ETH')
    ax.legend(fontsize=8);fig.tight_layout();fig.savefig(out/'eth-replay.png',dpi=180);plt.close(fig)


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--input',type=Path,default=ROOT/'results/final/measurements.json.gz')
    parser.add_argument('--out',type=Path,default=ROOT/'results/final');args=parser.parse_args()
    raw=gzip.decompress(args.input.read_bytes()) if args.input.suffix=='.gz' else args.input.read_bytes()
    data=json.loads(raw);validate(data)
    args.out.mkdir(parents=True,exist_ok=True);frame=summarize(data);frame.to_csv(args.out/'summary.csv',index=False,float_format='%.6g')
    plots(data,frame,args.out)
    (args.out/'provenance.json').write_text(json.dumps({'hashes':data['hashes'],'measurementsSha256':hashlib.sha256(raw).hexdigest(),
        'runs':len(data['runs']),'threeWaySamples':sum(len(r['samples']) for r in data['runs']),'receipts':sum(len(r['receipts']) for r in data['runs']),
        'historicalData':data['historicalData']},indent=2)+'\n')
    print(f"Validated {len(data['runs'])} runs; wrote {len(frame)} summaries and four figures to {args.out}")
