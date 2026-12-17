# Historical Inverse Finance Findings

## Evidence

Source: Ethereum mainnet, April 2, 2022, blocks 14506357-14506359.

The deployed INV/WETH pool was tested on a local mainnet fork.
A 300 WETH swap returned 374.385477 INV, matching the recorded historical swap.

| Measurement | Result |
|---|---:|
| Initial spot price (WETH/INV) | 0.106685 |
| Manipulated spot price | 5.998243 |
| Spot inflation | 56.22x |
| Original xINV oracle value (USD) | 394.23 |
| Inflated xINV oracle value (USD) | 20,926.79 |
| Oracle inflation | 53.08x |

## Observed competing trade

Transaction: 0x7a7ebe24dcccef3caefc6c5f1c0e3584f4fe06bef9b3e5a59cde94f9d1f2725d

- Sold 245.675517 INV.
- Received 280.111485 WETH.
- Executed before the borrowing transaction in block 14506359.
- Trader motivation is unverified.

## Economic sensitivity: hypothetical unwind

Starting with 300 WETH spent to buy 374.385477 INV:

| Scenario | WETH recovered | Purchase minus recovery |
|---|---:|---:|
| Immediate reverse swap, no interference | 299.759 | 0.241 WETH |
| Reverse swap using corrected historical reserves | 36.400 | 263.600 WETH |

The competing-trade scenario reduces hypothetical recoverable WETH by
263.359.

**These are analytical counterfactuals, not realized attacker losses.**
They use the deployed pool's actual historical reserves and 0.3% fee formula.

They do not include the attacker's other transactions, collateral,
borrowed assets, financing costs, or gas.

## Research conclusion

The historical oracle overvalued xINV dramatically.
A real separate trader sold INV before the borrowing transaction.
The price manipulation was not occurring in an isolated market.

A complete profitability conclusion requires accounting for the
attacker's other assets, debt, collateral and execution costs.

## Lending replay and defense

The original borrowing transaction succeeded when replayed against
the deployed Inverse Comptroller and lending markets on a local fork.

After installing a hypothetical guarded oracle, the borrowing transaction
reverted with `ORACLE_DEVIATION`.

The fresh-reference control passed and the stale-reference control
reverted with `STALE_REFERENCE`.

Historical event logs show borrowing from four markets. The local
transaction replay emitted Borrow events from three. It is therefore
a partial reconstruction, not an exact reproduction of every borrowing
event or the attacker's realized profit.

The reference quote comes from the same oracle family. These results
do not establish that the guard is production-ready.
