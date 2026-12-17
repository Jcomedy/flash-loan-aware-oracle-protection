# Results

These are controlled mock-market benchmarks, not estimates of real-world attack frequency or profitability. See `real-world/` for the historical Ethereum findings.

All numbers come from `scripts/compareOracles.ts` and `scripts/securityExperiments.ts` (see [docs/EXPERIMENTS.md](../docs/EXPERIMENTS.md)). Amounts are mUSDC; the honest borrowing limit is 700. Rates are shares of the tested settings, not probabilities.

## `final/` – ordinary users

At the central setting (120 s window, 10% tolerance, 100k pools), 21 eligible requests per scenario:

| Scenario | Spot | TWAP + checks | Median |
|---|---:|---:|---:|
| Stable, regular trading | 0 | 0 | 0 |
| +20% rise / −20% fall | 0 | 5 | 0 |
| Fixed 10k purchase | 0 | 5 | 0 |
| All updates paused | 0 | 3 | 3 |
| One source paused | 0 | 0 | 3 |

- TWAP refusals during a legitimate rise grow with the window (3 → 5 → 10 of 21 at 60/120/240 s), and borrowing recovers after 41 / 65 / 125 s. Looser tolerance helps (8 → 5 → 1 at 5/10/20%).
- Responsiveness: the TWAP gets within 5% of the new price 53 / 89 / 173 s after the rise; spot does so immediately.
- In 500k pools the same 10k purchase is refused 0 times instead of 5.
- Borrow gas 121k / 181k / 302k; keeper gas per 12 s update 0 / 85k / 256k.

## `security/` – attacks (3,060 attacks + 60 controls)

Proposal baseline (50k held 5 blocks, then the best final flash loan), one setting changed at a time (`proposal-baseline.csv`):

| | Spot | TWAP + checks | Median |
|---|---:|---:|---:|
| 120 s, 10%, 100k (baseline) | +2,095 | blocked | blocked |
| 60 s window | +2,095 | +873 | blocked |
| 240 s window | +2,095 | blocked | blocked |
| 5% or 20% tolerance | +2,095 | blocked | blocked |
| 500k pools | +307 | +75 | blocked |

Across the full grid:

- **Spot:** every tested attack over-borrowed. A 50k atomic flash loan gives 873 excess for 245 in fees; the worst case reaches 3,666.
- **TWAP + checks:** every atomic flash-loan attack was rejected, but holding the price works. The hold needed is about one window (5 / 10 / 20 blocks at 60 / 120 / 240 s for 50k), after which the TWAP equals the manipulated price (`C-twap-distortion.png`). The smallest successful tested budget at the baseline setting is 10k held for 5 or more blocks; held for 1 block, no tested budget succeeds (`C-smallest-budget.csv`). Worst case: 2,096 excess.
  - Window: 35% → 25% → 14% of attacks succeed at 60 / 120 / 240 s.
  - Tolerance: 24% → 25% → 41% at 5 / 10 / 20%; at 20% even a 10k final flash loan gets through.
- **Median:** 0 of 51 attacks succeeded with one pool manipulated, at any setting. With two of three pools held, 48 of 51 succeeded (min 10k per pool, worst case 2,096 excess).
- **Liquidity:** 500k pools cut worst-case excess from 3,666 to 482 (spot) and 2,096 to 308 (TWAP), and no attack paid off even if the attacker defaulted. TWAP success rose from 25% to 51%, because smaller price moves pass the deviation check.
- Gas per accepted attack transaction: 297k / 388k / 592k.

## `tradeoff/` – security vs usability

`defense-summary.png` is the one-slide answer: which attacks each oracle blocks at the baseline setting, how often it refuses honest borrowers, and its gas cost.

| Setting | Oracle | Attacks (1 pool) | Attacks (2 pools) | Honest refusals |
|---|---|---:|---:|---:|
| any | Spot | 100% | 100% | 0% |
| 60 s / 10% | TWAP | 35% | 53% | 8.2% |
| 120 s / 10% | TWAP | 25% | 37% | 12.2% |
| 240 s / 10% | TWAP | 14% | 20% | 22.4% |
| 120 s / 5% | TWAP | 24% | 24% | 18.4% |
| 120 s / 20% | TWAP | 41% | 45% | 3.4% |
| any | Median | 0% | 94% | 4.1% |

For TWAP, every setting that stops more attacks also refuses more honest borrowers. The median beats it on both counts as long as only one pool is manipulated, at about 2.5× spot's borrow gas and 3× TWAP's keeper gas.

## `attack-demos/` – demo scenarios with numbers

Replays Demos I–III and the median demos with their original setup. All outcomes match the demo tests:

- **Atomic 50k flash loan:** spot over-lends by 300; TWAP rejects it.
- **Prefund then 50k flash (27 cases):** TWAP rejects all 27. With a small 1k final flash loan, a 10k or 50k position held 10 blocks gets through.
- **Median:** blocks the one-pool attack; two pools get through.

`runs.sqlite` holds every run (attacks, demo replay, ordinary summary) in one database.

## Limits

There are no arbitrageurs, so manipulation costs are lower bounds. The reference price is fixed by the experiment, and gas comes from a local EVM without the optimizer.
