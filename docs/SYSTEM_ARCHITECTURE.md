# System architecture

The project compares three oracle policies on local Hardhat. The baseline lender uses one pool’s spot price. The single-pool protected lender uses that pool’s time-weighted average price (TWAP) with freshness and deviation checks. The enhanced lender uses the median of three TWAPs, each calculated from a separate pool trading the same two tokens. All three configurations use the same lending contract and 70% loan-to-value rule.

```mermaid
flowchart TD
    subgraph inputs["Historical ETH/USD replay inputs"]
        feeds["Coinbase · Kraken · Chainlink"]
        data["Saved ETH/USD observations<br/>eth-three-sources.json"]
        replay["Hardhat replay runner<br/>One target price per pool per timestamp"]
        feeds -->|"Fetch and align off-chain"| data
        data --> replay
    end

    subgraph stress["Local Hardhat stress tests"]
        runner["Demo or experiment runner"]
        sim["AttackSimulation or ExperimentAttacker"]
        flash["MockFlashLoan"]
        runner -->|"Starts test case"| sim
        flash -->|"Temporary mUSDC"| sim
        sim -->|"Repayment + fee"| flash
    end

    subgraph pools["Local simulated markets"]
        A["Pool A · SimpleAMM"]
        B["Pool B · SimpleAMM"]
        C["Pool C · SimpleAMM"]
        TA["TWAP A"]
        TB["TWAP B"]
        TC["TWAP C"]
        A -->|"Cumulative observations"| TA
        B -->|"Cumulative observations"| TB
        C -->|"Cumulative observations"| TC
    end

    replay -->|"Coinbase target"| A
    replay -->|"Kraken target"| B
    replay -->|"Chainlink target"| C

    A -->|"Current reserve price"| spot["SpotPriceOracle"]
    A -->|"Current reserve price"| adapter["OracleAdapter"]
    TA -->|"Price and timestamp"| adapter

    TA --> median["ThreeMarketMedianOracle"]
    TB --> median
    TC --> median

    subgraph lenders["Local lending instances"]
        L1["Baseline lender"]
        L2["Single-pool protected lender"]
        L3["Three-market protected lender"]
    end

    spot -->|"Spot price"| L1
    adapter -->|"Validated TWAP A"| L2
    median -->|"Validated median of A, B, C"| L3

    sim -.->|"Simulated trades in selected pools"| pools
    sim -.->|"Borrow request to lender under test"| lenders
```

## How historical ETH prices enter the simulation

The [data collection script](../scripts/fetchThreeEthSources.mjs) aligns Coinbase, Kraken, and Chainlink ETH/USD observations and saves them to the [three-source dataset](../data/eth-three-sources.json). The [replay test](../test/ETHThreeSourceReplay.test.ts) seeds each local pool at its source’s starting price. For each later observation, the runner uses simulated token swaps to move that pool toward its recorded target and saves a cumulative price observation. Each TWAP therefore reflects the **local pool’s price history**. The external data supplies targets; the local contracts supply the prices used in lending. The diagram shows the three policies compared across the project. Individual experiments can deploy a subset.

## How the lending decision changes

| Policy | Price used for collateral valuation | Acceptance rule |
| --- | --- | --- |
| Spot | Pool A’s current mUSDC price per unit of collateral | The pool must return a valid positive price. |
| Single-pool TWAP | Pool A’s TWAP | The observation history must cover the window, the latest observation must be fresh, and spot must be within the configured deviation from TWAP. |
| Three-market median | Middle value after sorting TWAPs A, B, and C | All three TWAPs must be available, positive, and fresh. At least one adjacent pair of sorted prices must agree within the configured tolerance. |

One outlying quote can leave the median unchanged when the other two sources agree. A stale source causes the median oracle to reject the read even if the other two agree. When an oracle rejects a price, the lender reverts the borrow before issuing funds. Each lending instance maintains its own collateral, debt, and available liquidity.
