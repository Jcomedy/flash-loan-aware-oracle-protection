
# Core Protocol — Technical Handoff

## Flash-Loan-Aware Oracle Protection

CAS CS559 / QST IS795 — Fall 2026

Module: Member 1 — Core Protocol & Project Design

Status: Implemented, Tested, and Locally Deployed

---

## 1. Overview

The core protocol provides a reproducible local DeFi
lending environment for evaluating oracle protection
mechanisms.

The baseline system uses the current AMM spot price
to value collateral and determine borrowing limits.

The lending protocol depends on a common oracle
interface, allowing baseline and protected deployments
to share the same lending implementation.

All assets and transactions are simulated locally.
This system is not intended for production deployment.

---

## 2. Completed Deliverables

- ERC20 collateral token and Mock USDC
- Constant-product AMM
- Initial liquidity provision
- Bidirectional token swaps
- Configurable AMM trading fees
- Spot price calculation
- Standardized price oracle interface
- Baseline spot price oracle
- Collateralized lending protocol
- Collateral deposits and withdrawals
- Borrowing and repayment
- Cumulative debt accounting
- Fixed 70% loan-to-value ratio
- Automated contract tests
- Automated baseline deployment
- End-to-end lending demonstration

---

## 3. Core Contract Structure

| File | Responsibility |
| --- | --- |
| contracts/MockERC20.sol | ERC20 test assets |
| contracts/SimpleAMM.sol | AMM liquidity, swaps, reserves and spot price |
| contracts/interfaces/IPriceOracle.sol | Common oracle interface |
| contracts/SpotPriceOracle.sol | Baseline spot price provider |
| contracts/LendingProtocol.sol | Collateral and lending operations |

Two instances of MockERC20 are deployed:

- Collateral Token (COL)
- Mock USDC (mUSDC)

Both tokens use 18 decimals.

---

## 4. Development Environment

- Solidity
- Hardhat 3
- Ethers.js 6
- TypeScript
- OpenZeppelin Contracts 5.4.0
- Mocha
- Chai
- Node.js
- Git

The project was successfully compiled using
Solidity compiler 0.8.39 with the Osaka EVM target.

Install dependencies using the committed lockfile:

```bash
npm ci
```

Compile contracts:

```bash
npx hardhat compile
```

Run automated tests:

```bash
npx hardhat test
```

---

## 5. Shared Experimental Configuration

| Parameter | Baseline Default |
| --- | --- |
| Network | Local Hardhat |
| Chain ID | 31337 |
| RPC URL | http://127.0.0.1:8545 |
| Token decimals | 18 |
| Oracle price scale | 1e18 |
| Initial COL reserve | 100,000 COL |
| Initial mUSDC reserve | 100,000 mUSDC |
| Initial collateral price | 1 mUSDC per COL |
| AMM trading fee | 30 BPS (0.3%) |
| Lending liquidity | 500,000 mUSDC |
| Loan-to-value ratio | 7,000 BPS (70%) |
| Default user COL balance | 10,000 COL |
| Default user mUSDC balance | 10,000 mUSDC |

These are baseline deployment defaults.

Experiment-specific parameters may be configured
separately, but baseline and protected systems
must use matched conditions for valid comparisons.

---

## 6. Units and Price Conventions

Both test tokens use 18 decimals.

Example:

```typescript
const amount = ethers.parseUnits("1000", 18);
```

This represents 1,000 test tokens.

Oracle prices represent mUSDC per COL,
scaled by 1e18.

Examples:

- 1 mUSDC/COL = 1000000000000000000
- 2 mUSDC/COL = 2000000000000000000
- 0.5 mUSDC/COL = 500000000000000000

Use ethers.formatUnits(value, 18) for display.

Do not mix token quantities, scaled prices,
and basis-point values.

The mock USDC token intentionally uses 18 decimals.
This differs from real USDC.

---

## 7. MockERC20 Interface

Constructor:

```solidity
constructor(string memory name_, string memory symbol_)
```

Main custom function:

```solidity
function mint(address to, uint256 amount) external
```

Minting is restricted to the token owner.

Standard ERC20 functions include:

- balanceOf(address)
- transfer(address,uint256)
- approve(address,uint256)
- transferFrom(address,address,uint256)
- allowance(address,address)
- decimals()

The token owner can allocate simulated assets
for local experiments.

---

## 8. SimpleAMM Interface

Constructor:

```solidity
constructor(
    address collateralToken_,
    address usdcToken_,
    uint256 feeBps_
)
```

### Liquidity management

```solidity
function addLiquidity(
    uint256 collateralAmount,
    uint256 usdcAmount
) external
```

Only the AMM owner can add liquidity.

Additional liquidity must preserve the current
reserve ratio.

### Reserve query

```solidity
function getReserves()
    external
    view
    returns (
        uint256 collateralReserve,
        uint256 usdcReserve
    )
```

Reserve ordering is always:

1. Collateral token reserve
2. Mock USDC reserve

### Spot price

```solidity
function getSpotPrice()
    public
    view
    returns (uint256)
```

The collateral spot price is:

    reserveUSDC * 1e18 / reserveCollateral

### Swap quotation

```solidity
function getAmountOut(
    address tokenIn,
    uint256 amountIn
) public view returns (uint256 amountOut)
```

Returns the expected output after the configured
trading fee and integer rounding.

### Swap execution

```solidity
function swap(
    address tokenIn,
    uint256 amountIn,
    uint256 minAmountOut
) external returns (uint256 amountOut)
```

Supports both directions:

- COL to mUSDC
- mUSDC to COL

The caller must approve the input token before
executing a swap.

### Fee configuration

```solidity
function setFeeBps(
    uint256 newFeeBps
) external
```

Only the AMM owner can modify the fee.

The default fee is 30 basis points.

---

## 9. Oracle Interface

File:

contracts/interfaces/IPriceOracle.sol

```solidity
interface IPriceOracle {
    function getPrice()
        external
        view
        returns (uint256 price);
}
```

All oracle implementations must:

- Return the collateral price in mUSDC per COL.
- Use 1e18 price scaling.
- Return a positive price when valid.
- Revert when a valid price is unavailable.

The lending contract propagates oracle rejection
to price-dependent operations.

The getPrice function must remain compatible
with the view interface.

Any required state-changing oracle updates
should be implemented through separate functions.

---

## 10. Baseline SpotPriceOracle

Constructor:

```solidity
constructor(address amm_)
```

Price query:

```solidity
function getPrice()
    external
    view
    returns (uint256 price)
```

The baseline oracle reads SimpleAMM.getSpotPrice().

It does not implement:

- TWAP
- Freshness checks
- Deviation checks

This is intentional for the baseline comparison.

---

## 11. LendingProtocol Interface

Constructor:

```solidity
constructor(
    address collateralToken_,
    address usdcToken_,
    address oracle_
)
```

The oracle address is immutable.

Baseline and protected deployments should
instantiate the same lending contract using
different compatible oracle implementations.

### Core operations

```solidity
function fundLiquidity(uint256 amount) external

function depositCollateral(uint256 amount) external

function borrow(uint256 amount) external

function repay(uint256 amount) external

function withdrawCollateral(uint256 amount) external
```

Token approvals are required before funding,
collateral deposits, and repayments.

### Position queries

```solidity
function getPosition(address user)
    external
    view
    returns (
        uint256 collateralAmount,
        uint256 debtAmount
    )
```

Additional public queries:

- collateralBalances(address)
- debts(address)
- totalCollateral()
- totalDebt()
- availableLiquidity()
- getOraclePrice()
- getCollateralValue(address)
- getBorrowLimit(address)
- getAvailableBorrow(address)

getAvailableBorrow returns remaining borrowing
capacity under the LTV constraint.

It does not include the available lending
liquidity constraint.

### Borrowing rules

The maximum total debt is calculated from:

    collateralValue * 7000 / 10000

Collateral value is calculated from:

    collateralAmount * oraclePrice / 1e18

A borrow request is accepted only if:

- The amount is positive.
- Collateral exists.
- A valid oracle price is available.
- Cumulative debt remains within the LTV limit.
- Sufficient lending liquidity is available.

Repayment does not require a valid oracle price.

---

## 12. Member 2 — Oracle Integration

Both lenders use the same `LendingProtocol` implementation and fixed 70% LTV. The oracle address passed to each constructor selects the price path.

| Lender | Price path |
| --- | --- |
| Baseline | `SimpleAMM.getSpotPrice()` → `SpotPriceOracle.getPrice()` → lender |
| Protected | AMM observations → `TwapOracle.getTwap()` → `OracleAdapter.getPrice()` → lender |

The adapter also reads the current spot price from the same AMM to check deviation. When all checks pass, it returns the TWAP in mUSDC per COL, scaled by `1e18`. A rejected oracle read reverts the borrow before debt or token balances change.

| Interface | Behavior |
| --- | --- |
| `SimpleAMM.recordObservation()` | Saves a timestamp and cumulative price. The runner sends this transaction on its observation schedule, including during periods without swaps. |
| `TwapOracle.getTwap()` | Returns `(price, startTimestamp, endTimestamp)`. At least two observations must span the configured window. With irregular sampling, the actual averaging interval can exceed the configured minimum. |
| `OracleAdapter.getPrice()` | Checks the age of the ending observation and the absolute difference between spot and TWAP, measured relative to TWAP. Equality at either limit passes. |

The deployment defaults are a **120-second TWAP window**, **24-second maximum observation age**, and **1,000 bps (10%) maximum deviation**. The 24-second age limit assumes an intended observation cadence of 12 seconds. The runner controls that cadence.

[System architecture diagram](./SYSTEM_ARCHITECTURE)

---

## 13. Member 3 — Simulation and Demo Integration

The baseline system is available for controlled
local security experiments.

Relevant interfaces include:

- ERC20 balance and approval functions
- SimpleAMM reserve and quotation queries
- LendingProtocol collateral and debt queries
- Oracle price queries
- Borrowed and Swap events

Use only simulated assets on the local network.

The existing normal lending demonstration can
be used as a functional correctness reference.

The normal demo does not constitute an attack
simulation or an oracle protection evaluation.

### Update after member 3's tasks are done:

1. Start on local Hardhat chain `31337`. Use the shared deployment configuration in §5. Seed the AMM with 100,000 COL and 100,000 mUSDC at a 30 bps fee. Give Alice and Bob 10,000 of each token before invoking the helper.
2. Import the [deployment helper](../scripts/deployLendingPair.ts) into the demo or test runner. Pass the same Hardhat connection used to deploy the tokens and AMM. The default owner signer must be able to mint mUSDC.
3. Use the returned lender instances. The helper deploys and funds each with 500,000 mUSDC. Each lender requires its own collateral approval and deposit.
4. Record an initial observation after adding liquidity. Advance simulated time and record observations until the saved history spans the window. With equal reserves and 1,000 COL deposited in each lender, verify that both report a 700 mUSDC borrow limit.
5. Snapshot the initialized state. Run the baseline trial and save the result outside chain state. Restore the snapshot before the protected trial and replay the same actions at matching timestamps.

From a script under `scripts/`, the helper call is:

```ts
import { deployLendingPair } from "./deployLendingPair.js";

const { baselineLending, protectedLending, spotOracle, twapOracle, oracleAdapter } =
    await deployLendingPair(connection, collateralAddress, usdcAddress, ammAddress, {
        windowSeconds: 120,
        maxAgeSeconds: 24,
        maxDeviationBps: 1000,
    });
```

For a short protection demo, use the [protected borrowing tests](../test/DeployLendingPair.test.ts). With a stable price and eligible collateral, a borrow succeeds when the ending observation is exactly 24 seconds old. At 25 seconds the protected lender rejects the request. Measure age at the block containing the borrowing transaction.

---

## 14. Member 4 — Experimental Evaluation

Suggested data sources:

| Metric | Source |
| --- | --- |
| Spot price | amm.getSpotPrice() |
| Oracle price | oracle.getPrice() |
| AMM reserves | amm.getReserves() |
| User collateral | lending.collateralBalances(user) |
| Outstanding debt | lending.debts(user) |
| Borrowing limit | lending.getBorrowLimit(user) |
| Available borrowing | lending.getAvailableBorrow(user) |
| Lending liquidity | lending.availableLiquidity() |
| Gas usage | Transaction receipt gasUsed |
| Swap records | Swap events |
| Borrow records | Borrowed events |

Use matched initial conditions for baseline
and protected experiments.

Record the initial reference price independently
when calculating the reference safe borrowing
limit.

Do not treat excess borrowing as equivalent
to attacker profit or realized lender loss.

Experiment scripts should explicitly control
and record block timestamps, elapsed time,
initial state, and configuration.

### Update after member 2's tasks are done:

The baseline deployment does not enforce
a fixed 12-second block interval.

| Parameter | Values or convention |
| --- | --- |
| TWAP window | 60, 120, or 240 seconds for the proposed 5, 10, or 20 blocks at 12 seconds per block |
| Deviation threshold | 500, 1,000, or 2,000 bps for 5%, 10%, or 20% |
| Freshness | Record the maximum age and actual observation cadence separately |
| Liquidity | The helper asserts 100,000 units of each AMM token. The 500,000-reserve experiment requires configurable reserve assertions or a separate fixture. Preserve the initial 1:1 reserve ratio and record lender funding separately. |

Save the configuration and result for each trial. Include lender type, reserves, fee, LTV, configured window, actual TWAP start/end timestamps, observation age at borrow time, spot price, TWAP, pre-trial reference price, requested amount, collateral, debt before and after, and outcome. Record observation-update gas separately from borrowing gas. If history is insufficient, mark the TWAP unavailable.

Preserve the exact oracle rejection messages: `Insufficient History`, `Stale observation`, and `Price deviation is too big`. Record lending failures such as `Borrow exceeds LTV limit` and `Insufficient lending liquidity` separately so the evaluation can attribute each rejected request to its cause.

---

## 15. Local Deployment Instructions

Open two terminals.

Terminal 1:

```bash
npx hardhat node
```

Keep this terminal running.

Terminal 2:

```bash
npx hardhat run scripts/deployBaseline.ts --network localhost
```

The deployment script automatically:

1. Deploys both mock ERC20 tokens.
2. Deploys SimpleAMM.
3. Deploys SpotPriceOracle.
4. Deploys LendingProtocol.
5. Mints and distributes test assets.
6. Initializes AMM liquidity.
7. Funds the lending pool.
8. Verifies initial state.
9. Saves deployment information.

Generated deployment file:

    deployments/baseline.json

This file contains local contract addresses,
test account addresses, and configuration.

Contract addresses are only valid for the
corresponding local deployment state.

Redeploy after restarting the local node.

---

## 16. Normal Lending Demo

Run:

```bash
npx hardhat run scripts/demoBaseline.ts --network localhost
```

The demo connects to the existing deployment
and executes:

1. Verify initial state.
2. Deposit 1,000 COL.
3. Verify a borrowing limit of 700 mUSDC.
4. Borrow 300 mUSDC.
5. Repay 300 mUSDC.
6. Withdraw all deposited collateral.
7. Verify the final financial state.

Generated result file:

    results/baseline-demo.json

### Verified Demo Results

| Stage | Collateral | Debt | Borrow Limit | Available Borrow | Liquidity |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial | 0 | 0 | 0 | 0 | 500000 |
| Deposit | 1000 | 0 | 700 | 700 | 500000 |
| Borrow | 1000 | 300 | 700 | 400 | 499700 |
| Repayment | 1000 | 0 | 700 | 700 | 500000 |
| Withdrawal | 0 | 0 | 0 | 0 | 500000 |

All five final demo checks passed.

The demo restores the checked token balances
and accounting variables, but does not reverse
transaction history or gas expenditure.

If the demo fails midway, previously confirmed
transactions are not automatically reverted.

---

## 17. Verified Test Results

| Test Suite | Passed |
| --- | ---: |
| MockERC20 | 6 |
| SimpleAMM Basic Functions | 13 |
| SimpleAMM Swap Functions | 12 |
| SpotPriceOracle | 7 |
| LendingProtocol | 24 |
| Hardhat Template Tests | 5 |
| OracleProtection | 5 |
| Protected Lending Path | 2|
| Total | 74 |

Project-specific tests: 69/69 passed.

All tests including template tests: 74/74 passed.

Five contract instances were successfully
deployed to the local Hardhat network.

The normal lending lifecycle was successfully
executed against the deployed contracts.

These results establish functional correctness
for the tested cases, not comprehensive security.

### Details on test added by member 2:
Run from the repository root:

```bash
npx hardhat test mocha test/OracleProtection.test.ts
npx hardhat test mocha test/DeployLendingPair.test.ts --grep "protected lending"
```

The oracle suite contains five cases covering constant and changing prices, insufficient history, and deviation acceptance and rejection. The filtered lending suite contains two cases covering borrowing at the freshness limit and rejection one second beyond it. Record the tested commit and observed pass counts after running these commands.


---

## 18. Known Limitations

- Local simulation only.
- No production deployment.
- No real assets.
- Both mock tokens use 18 decimals.
- No interest accrual.
- No liquidation mechanism.
- No governance mechanism.
- No LP token issuance.
- No AMM liquidity withdrawal.
- Lending funding is non-redeemable.
- No support for fee-on-transfer tokens.
- No support for rebasing tokens.
- No production security audit.
- Oracle protection remains a separate module.
- Hardhat network.connect() emits a deprecation warning.
- Previously reported npm dependency audit findings
  remain subject to review.
- The runner must build and maintain observation history. Both spot and TWAP come from the same pool. A fresh observation establishes the recency of that pool's price history. Irregular sampling can lengthen the measured TWAP interval, so record the returned timestamps when comparing windows.

---

## 19. Integration Rules

1. Preserve the common IPriceOracle interface.
2. Preserve the shared LendingProtocol logic.
3. Use consistent token and price scaling.
4. Match baseline and protected initial conditions.
5. Reset experimental state between independent runs.
6. Record configuration and results for reproducibility.
7. Coordinate modifications to SimpleAMM with Member 1.
8. Do not commit private credentials or production keys.
9. Do not assume local deployment addresses persist
   after restarting the network.
10. Keep functional tests separate from security
    experiments and evaluation results.

---

## 20. Current Status

Core contract implementation: COMPLETE

Automated functional testing: COMPLETE

Baseline deployment: COMPLETE

Normal lending integration demo: COMPLETE

Oracle protection integration: COMPLETE

Security simulation: PENDING

Experimental evaluation: PENDING

Team integration requires coordination between
all four project members.

### Additional details on update from member 2
The paired deployment helper connects the baseline lender to the spot oracle and the protected lender to the validation adapter. Oracle and lending integration tests are available. David can reuse the returned contract instances for the demo, and Do can supply oracle settings and collect matched trial results. 