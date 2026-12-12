# System Architecture

Both lending instances use the same tokens, AMM, and 70% loan-to-value rule. Each has its own collateral balances, debts, and lending liquidity. The arrows show how prices reach each lender.

```mermaid
flowchart TD
    trader["Trader"]
    runner["Hardhat experiment script"]
    borrower["Borrower"]

    subgraph market["Shared market on local Hardhat"]
        amm["SimpleAMM<br/>Initial reserves: 100,000 COL and 100,000 mUSDC<br/>Swap fee: 0.30%"]
        spot["Current spot price<br/>mUSDC reserve / COL reserve"]
        history["Saved observations<br/>Timestamp and cumulative price"]
        amm -->|"Reads current reserves"| spot
        amm -->|"Saves an observation when requested"| history
    end

    trader -->|"Swaps COL and mUSDC"| amm
    runner -->|"Calls recordObservation()"| amm

    subgraph baseline["Baseline lending"]
        spotOracle["SpotPriceOracle"]
        baselineLender["LendingProtocol<br/>Initial liquidity: 500,000 mUSDC"]
        spotOracle -->|"Returns spot price"| baselineLender
    end

    subgraph protected["Protected lending"]
        twap["TwapOracle<br/>Averages price over at least 120 seconds"]
        adapter["OracleAdapter<br/>Maximum observation age: 24 seconds<br/>Maximum deviation from TWAP: 10%"]
        protectedLender["LendingProtocol<br/>Initial liquidity: 500,000 mUSDC"]
        twap -->|"TWAP and latest observation timestamp"| adapter
        adapter -->|"Returns TWAP or reverts"| protectedLender
    end

    spot --> spotOracle
    spot -->|"Current price for deviation check"| adapter
    history -->|"Two cumulative price observations"| twap

    borrower -->|"Deposits COL and borrows mUSDC"| baselineLender
    borrower -->|"Deposits COL and borrows mUSDC"| protectedLender
```