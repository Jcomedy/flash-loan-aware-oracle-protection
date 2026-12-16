# System architecture

The project compares three oracle policies on local Hardhat. The baseline lender uses one pool’s spot price. The single-pool protected lender uses that pool’s time-weighted average price (TWAP) with freshness and deviation checks. The enhanced lender uses the median of three TWAPs, each calculated from a separate pool trading the same two tokens. All three configurations use the same lending contract and 70% loan-to-value rule.

```mermaid
---
config:
  flowchart:
    curve: stepAfter
    nodeSpacing: 24
    rankSpacing: 32
---
flowchart TD
    subgraph offchain["`**1. Off-chain scripts** · Local machine`"]
        direction LR
        deploy["Deployment script or test fixture"]
        experiment["Demo or experiment runner"]
    end

    subgraph interaction["`**2. Interactions** · Hardhat provider`"]
        provider["Hardhat provider"]
    end

    subgraph evm["`**3. Local Hardhat EVM** · Solidity contracts`"]
        direction TB
        subgraph tokens[" "]
            direction LR
            col["MockERC20<br/>Collateral token"]
            usd["MockERC20<br/>Lending token"]
        end
        flash["MockFlashLoan"]
        demo["AttackSimulation"]
        sim["ExperimentAttacker"]

        A["SimpleAMM · Pool A"]
        B["SimpleAMM · Pool B"]
        C["SimpleAMM · Pool C"]
        ta["TwapOracle · Pool A"]
        tb["TwapOracle · Pool B"]
        tc["TwapOracle · Pool C"]

        spot["SpotPriceOracle"]
        adapter["OracleAdapter"]
        median["ThreeMarketMedianOracle"]
        base["LendingProtocol<br/>Spot"]
        protected["LendingProtocol<br/>Checked TWAP"]
        enhanced["LendingProtocol<br/>Median TWAP"]

        flash -->|"Temporary mUSDC"| demo
        flash --> sim
        A -->|"Spot"| spot
        A -->|"Observations"| ta
        B --> tb
        C --> tc
        ta --> adapter
        A -.->|"Deviation check"| adapter
        ta --> median
        tb --> median
        tc --> median
        spot --> base
        adapter --> protected
        median --> enhanced
    end

    offchain --> interaction
    interaction -->|"Deploys contracts, submits tests, reads results"| evm

    linkStyle default stroke:#477399,stroke-width:1.75px

    style offchain fill:#EAF3FF,stroke:#315E96,stroke-width:3px,color:#142F50
    style interaction fill:#FFF3D9,stroke:#8B5A16,stroke-width:3px,color:#4A2E0B
    style evm fill:#EBF7EE,stroke:#336B46,stroke-width:3px,color:#193822
    style tokens fill:transparent,stroke:transparent
```

**EVM** means Ethereum Virtual Machine. Hardhat runs the EVM locally to execute the Solidity contracts. The off-chain scripts use the Hardhat provider to deploy contracts, submit transactions, and retrieve contract state and receipts. One arrow represents that shared connection. Inside the EVM, solid arrows show the main price and funding paths. The dashed arrow shows the adapter’s separate spot-price read for its deviation check. The AMMs and lenders use the same two mock tokens. Each test selects the pools and lender it needs.

## How historical ETH prices enter the simulation

The [data collection script](../scripts/fetchThreeEthSources.mjs) aligns historical ETH/USD observations and saves them to the [three-source dataset](../data/eth-three-sources.json). The [replay test](../test/ETHThreeSourceReplay.test.ts) seeds each local pool at its source’s starting price. For each later observation, the runner uses simulated token swaps to move that pool toward its recorded target and saves a cumulative price observation. Each TWAP therefore reflects the **local pool’s price history**. The external data supplies targets, and the local contracts supply the prices used in lending. Individual experiments can deploy a subset of the three policies shown. The implemented replay reads saved snapshots.

## How the flash-loan simulation connects

`MockFlashLoan` supplies temporary mock mUSDC and requires repayment plus the fee within the same transaction. The demo uses `AttackSimulation`, and the experiment suite also uses `ExperimentAttacker` for comparisons that involve multiple pools. The simulation contract interacts with the selected local pools and sends a borrow request to the lender under test. That lender reads its configured oracle to value the mock ERC-20 collateral.

[Mock flash-loan provider](../contracts/MockFlashLoan.sol) · [Demo simulation](../contracts/AttackSimulation.sol) · [Experiment simulator](../contracts/ExperimentAttacker.sol)

## How the lending decision changes

| Policy | Price used for collateral valuation | Acceptance rule |
| --- | --- | --- |
| Spot | Pool A’s current mUSDC price per unit of collateral | The pool must return a valid positive price. |
| Single-pool TWAP | Pool A’s TWAP | The observation history must cover the window, the latest observation must be fresh, and spot must be within the configured deviation from TWAP. |
| Three-market median | Middle value after sorting TWAPs A, B, and C | All three TWAPs must be available, positive, and fresh. At least one adjacent pair of sorted prices must agree within the configured tolerance. |

One outlying quote can leave the median unchanged when the other two sources agree. A stale source causes the median oracle to reject the read even if the other two agree. When an oracle rejects a price, the lender reverts the borrow before issuing funds. Each lending instance maintains its own collateral, debt, and available liquidity.

[Single-pool adapter](../contracts/OracleAdapter.sol) · [Three-market median oracle](../contracts/ThreeMarketMedianOracle.sol) · [Lending protocol](../contracts/LendingProtocol.sol)
