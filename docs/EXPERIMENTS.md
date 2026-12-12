# Experiment notes

The scripts use the existing contracts and deployment. Contract interfaces, baseline parameters, and screenshots are in the [protocol documentation](CORE_PROTOCOL_HANDOFF.md).

## Borrowing availability

Run `npx hardhat run scripts/measureAvailability.ts`, then `python analysis/availability.py`. No separate node is needed. Results go to `results/availability/`: raw measurements, CSV, two charts and a SQLite archive.

Both lenders start with equal collateral and funding. It checks stable prices, a price rise and missed observations. Settings in `experiments/settings.json` compare 60/120/240-second windows at 10% deviation, and 5/10/20% limits at a 120-second window. Observations are normally 12 seconds apart; maximum age is 24 seconds.

The price-rise case assumes an independent reference rising from 1 to 1.20. A 10,000 mUSDC purchase moves the pool from 1 to about 1.20967. The 300 mUSDC request remains eligible. This models a legitimate change; it does not establish a real market price.

Each run samples borrowing with `eth_call` every 12 seconds over 0–240 seconds. These calls create no debt. Separate transactions measure borrowing gas after recovery and observation gas. Exports include observation bounds, age and source revision; the selected TWAP interval can exceed the configured window.

Run `python -m unittest analysis.test_workflow.AvailabilityTests -v` for recovery and repeatability checks. Rejection rates describe the sampled requests, not a population estimate. These results cover borrowing availability; security, capital/duration and liquidity comparisons remain separate. Regenerate final results from a clean commit.

## Run locally

Use Node.js 24, npm, and Python 3.9 or later. From the repository root, run:

```sh
npm ci
npm run check
npm test
npx hardhat node
```

Leave the node running. In a second terminal at the repository root:

```sh
npx hardhat run scripts/deployBaseline.ts --network localhost
npx hardhat run scripts/demoBaseline.ts --network localhost
python3 analysis/baseline_report.py
npx hardhat run scripts/measureBaseline.ts --network localhost
npx hardhat run scripts/compareOrdinaryBorrow.ts --network localhost
```

Redeploy after restarting the node. Run measurement scripts one at a time on an idle local node; both restore their starting snapshot even on failure. The comparison uses read-only calls; the measurement script submits transactions for gas receipts.

For the duration replay and Python tests (macOS or Linux):

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r analysis/requirements.txt
python analysis/duration.py
```

Defaults in `experiments/settings.json`: 12-second blocks, a 120-second TWAP window, 5/10/20% deviation thresholds, and 1/5/10-block price changes.

## Results and limits

| Output | Contents |
| --- | --- |
| `results/baseline/baseline.html` and `baseline.csv` | Five account states from the demo. The adjacent SQLite database archives each distinct export once. |
| `results/baseline/receipts.json` | Transaction gas, block times, debt, borrowing limit, and excess debt. |
| `results/baseline/ordinary-comparison.json` | Both lenders' read-only decisions, threshold, block, spot, TWAP, observation times, and source revision. |
| `results/duration/` | Modeled quotes in CSV, a TWAP plot, and SQLite history with each run's configuration. |

Open the HTML and `results/duration/duration.png` for presentation. Files show the latest run; copy exports before rerunning if needed. SQLite retains previous runs.

With 1,000 COL, an independent reference price of 1 mUSDC/COL, and 70% LTV, the reference limit is 700 mUSDC. Borrowing 300 produced zero excess debt and used 104,185 gas. Excess debt is borrowing above the reference limit, not realized profit or loss.

Both lenders accept ordinary borrowing at all three thresholds when spot = TWAP = 1. This one scenario does not establish a general false-rejection rate. The integrated test also checks a matched 50,000 mUSDC atomic attack: spot permits 300 mUSDC excess debt; protected rejects for price deviation and rolls back state.

The Python replay supplies prices, starting with a full reference-price window. A 20% rise lasting 1/5/10 blocks gives peak TWAPs of 1.02/1.10/1.20. For a persistent rise to 1.20, the 10% deviation gate accepts at 60 seconds; TWAP is within 5% of the new reference at 84 seconds.

The replay models integer deviation decisions; it does not exercise contract freshness/history checks. Capital sweeps, trading costs, realized losses, and the integrated multi-block scenario remain to be measured.

## Development checks

`npm run check` compiles and type-checks. `npm test` runs contract and integrated attack tests, including oracle boundaries. After the Python setup above, use the default experiment settings and run:

```sh
python -m unittest discover -s analysis -p 'test_reports.py' -v
python -m unittest discover -s analysis -p 'test_workflow.py' -v
```

The workflow tests require the idle local node and deployment above. They temporarily change settings for rounding/failure cases and restore settings, outputs, and chain state. Do not use that node concurrently.

CI runs these checks on pushes and pull requests, reproduces the demo, and saves downloadable results. It deploys only to its temporary local test chain.
