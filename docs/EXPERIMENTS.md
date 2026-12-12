# Experiments

Two scripts measure the three oracles (spot, TWAP + checks, three-market median) on a local Hardhat chain. Each case deploys fresh contracts from a snapshot, so cases never affect each other, and block timestamps are set explicitly (12 s between keeper updates), so reruns give identical data.

## Run

Node.js 22+ and Python 3.9+:

```sh
npm ci
python -m pip install -r analysis/requirements.txt

npx hardhat run scripts/compareOracles.ts          # ordinary market, ~20 s
python analysis/compare_oracles.py

npx hardhat run scripts/securityExperiments.ts     # attacks, ~1 min
python analysis/security_report.py                 # results/security, attack-demos, tradeoff, runs.sqlite

python -m unittest discover -s analysis
```

No separate node is needed; both scripts start their own chain. The Python step only reads the saved raw data, so it can be rerun on its own.

## Setup

Same deployment as the baseline: 100k COL / 100k mUSDC pools (500k for the liquidity comparison), 0.3% swap fee, 500k mUSDC lending liquidity, 70% LTV, 1,000 COL collateral, 9 bps flash-loan fee. Max observation age is 24 s. All parameters are in `experiments/config.json`.

The reference price stays at 1 mUSDC/COL, so an honest borrower can take at most 700 mUSDC. Excess debt is anything above that. It measures how much the lender over-lent, not attacker profit.

## Ordinary market (`compareOracles.ts`)

Seven scenarios (stable, ±20% rise/fall, regular trading, all updates paused, one source paused, a fixed 10k purchase) across 60/120/240 s windows, 5/10/20% tolerances and both pool sizes, plus a replay of 12 committed ETH/USD snapshots. Each run asks every lender for the same eligible 300 mUSDC loan every 12 s and records accept/reject, prices and gas.

## Attacks (`securityExperiments.ts`)

The attacker optionally buys COL in one or two of the three pools and holds the price for 1/5/10/20 blocks (0/10k/50k/100k mUSDC per pool). It then takes a 0/1k/10k/50k flash loan through `ExperimentAttacker.sol`, buys, borrows as much as the lender allows, sells back and repays. Every combination runs against every oracle: 3,120 runs, including 60 with no manipulation as controls. Cost is the flash fee plus swap fees and slippage, including unwinding the held position.

The same script replays the attack demos with `AttackSimulation.sol` and the demo tests' setup, adding gas and excess debt to each.

## Limits

- No arbitrageurs, so a held price costs only fees. Real manipulation would cost more.
- Success rates are shares of the tested grid, not probabilities.
- Gas is from the local EVM with the default (unoptimized) compiler settings. Compare between oracles, not as real fees.
