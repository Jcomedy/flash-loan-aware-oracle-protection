# Flash-Loan-Aware Oracle Protection

We study how manipulated AMM prices affect collateral-based lending. The project combines controlled Solidity experiments with a historical replay of the April 2022 Inverse Finance oracle exploit.

## Implementation

The local testbed compares three price sources: AMM spot price, TWAP with freshness and deviation checks, and the median of three TWAPs. Custom AMM and lending contracts allow matched attack and borrowing tests.

Separately, we use a historical Ethereum mainnet fork to execute transactions against deployed Inverse Finance contracts. These tests use the real INV/WETH pool, lending oracle, Comptroller, and lending markets. Our defensive oracle is experimental and was installed only on the fork.

The historical Inverse incident was not a flash-loan attack.

## Setup

Requires Node.js 22+, Python 3.9+, and Git.

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r analysis/requirements.txt
npm run check
npm test
```

The mock tests do not require an Ethereum RPC provider.

## Reproduce the experiments

```sh
npx hardhat run scripts/compareOracles.ts
.venv/bin/python analysis/compare_oracles.py

npx hardhat run scripts/securityExperiments.ts
.venv/bin/python analysis/security_report.py

.venv/bin/python -m unittest discover -s analysis
```

Experiment settings are in `experiments/config.json`. Generated tables, figures, and measurements are in `results/`.

## Historical Ethereum replay

An archive-capable Ethereum mainnet RPC endpoint is required. Create a local `.env.inverse` file containing `MAINNET_RPC_URL`. Do not commit credentials.

```sh
set -a
source .env.inverse
set +a

npx hardhat run scripts/historical/testRealPoolSwap.ts --network inverseFork
npx hardhat run scripts/historical/replayCompetingTrade.ts --network inverseCorrectiveFork
npx hardhat run scripts/historical/testNormalGuard.ts --network inverseCorrectiveFork
npx hardhat run scripts/historical/testStaleGuard.ts --network inverseFork
npx hardhat run scripts/historical/testRealLendingDefense.ts --network inverseCorrectiveFork

unset MAINNET_RPC_URL
```

Fork blocks are pinned in `hardhat.config.ts`. The scripts reproduce the pool manipulation, a later competing trade, and original versus guarded borrowing.

## Findings

The historical pool's spot price increased from approximately 0.107 to 5.998 WETH per INV. A separate trader subsequently sold INV before the borrowing transaction. The lending oracle's xINV valuation increased approximately 53-fold.

The original borrowing transaction succeeded in our local replay. With a hypothetical deviation guard installed, the borrowing attempt was rejected.

Historical event logs record about $14.85 million in gross borrowing across four markets. The local transaction replay emitted Borrow events from three markets. Gross borrowing is not realized attacker profit.

See `results/real-world/FINDINGS.md` for the historical measurements and limitations.

## Limitations

The mock experiments use controlled liquidity and scripted trades. Their outcomes are not estimates of real-world attack probabilities.

The historical defense uses a reference from the same oracle family, not an independent feed. A stale reference can prevent legitimate borrowing. The replay is partial, and attacker profitability has not been fully established.

This is research code, not a production lending system.
