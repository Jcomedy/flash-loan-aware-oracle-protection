import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const read = path => JSON.parse(readFileSync(path, "utf8"));

const timeline = read("data/historical/inverse_price_timeline.json");
const oracle = read("data/historical/inverse_oracle_math.json");
const market = read("data/historical/market_correction.json");

const get = block => {
  const row = timeline.find(x => x.block === block);
  assert(row, `Missing block ${block}`);
  return row;
};

const before = get(14506357);
const inflated = get(14506358);
const corrected = get(14506359);

const quote = (amountIn, reserveIn, reserveOut) => {
  const effective = amountIn * 0.997;
  return effective * reserveOut / (reserveIn + effective);
};

const purchaseWeth = 300;
const invPurchased = quote(
  purchaseWeth,
  before.wethReserve,
  before.invReserve
);

const historicalPurchase = 374.385477084842174221;
assert(Math.abs(invPurchased - historicalPurchase) < 0.000001);

const correctiveTrade = market.events.find(
  x => x.block === 14506359 && x.event === "Swap"
);

assert(correctiveTrade, "Missing real competing trade");

const competingInvSold = Number(correctiveTrade.amount0In);
const competingWethReceived = Number(correctiveTrade.amount1Out);

assert(competingInvSold > 0 && competingWethReceived > 0);

const unwindWithoutInterference = quote(
  invPurchased,
  inflated.invReserve,
  inflated.wethReserve
);

const unwindAfterCorrection = quote(
  invPurchased,
  corrected.invReserve,
  corrected.wethReserve
);

const summary = {
  source: "Ethereum historical blocks 14506357-14506359",
  pool: "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821",
  originalPurchaseWeth: purchaseWeth,
  originalInvReceived: invPurchased,
  initialSpotWethPerInv: before.spotWethPerInv,
  manipulatedSpotWethPerInv: inflated.spotWethPerInv,
  correctedSpotWethPerInv: corrected.spotWethPerInv,
  spotInflationFactor:
    inflated.spotWethPerInv / before.spotWethPerInv,
  originalXinvOracleUsd: before.xinvOraclePrice,
  inflatedXinvOracleUsd: corrected.xinvOraclePrice,
  oracleInflationFactor:
    corrected.xinvOraclePrice / before.xinvOraclePrice,
  observedCompetingTrade: {
    transaction: correctiveTrade.transaction,
    invSold: competingInvSold,
    wethReceived: competingWethReceived
  },
  counterfactualUnwind: {
    wethRecoveredWithoutInterference: unwindWithoutInterference,
    wethRecoveredAfterCorrection: unwindAfterCorrection,
    costWithoutInterferenceWeth:
      purchaseWeth - unwindWithoutInterference,
    costAfterCorrectionWeth:
      purchaseWeth - unwindAfterCorrection,
    additionalCostFromCorrectionWeth:
      unwindWithoutInterference - unwindAfterCorrection
  },
  limitations: [
    "Counterfactual unwind, not observed attacker net profit",
    "Assumes the original buyer still controls the acquired INV",
    "Uses real end-of-block reserves and 0.3% AMM swap fee",
    "Does not include gas, other attack legs, or collateral obligations",
    "Competing trader identity and motivation not established"
  ]
};

writeFileSync(
  "results/real-world/economic_results.json",
  JSON.stringify(summary, null, 2)
);

const csv = [
  "block,spot_weth_per_inv,xinv_oracle_usd",
  ...timeline.map(x =>
    `${x.block},${x.spotWethPerInv},${x.xinvOraclePrice}`
  )
].join("\n");

writeFileSync(
  "results/real-world/price_timeline.csv",
  csv + "\n"
);

const f = (value, digits = 3) =>
  Number(value).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });

const report = `# Historical Inverse Finance Findings

## Evidence

Source: Ethereum mainnet, April 2, 2022, blocks 14506357-14506359.

The deployed INV/WETH pool was tested on a local mainnet fork.
A 300 WETH swap returned 374.385477 INV, matching the recorded historical swap.

| Measurement | Result |
|---|---:|
| Initial spot price (WETH/INV) | ${f(before.spotWethPerInv, 6)} |
| Manipulated spot price | ${f(inflated.spotWethPerInv, 6)} |
| Spot inflation | ${f(summary.spotInflationFactor, 2)}x |
| Original xINV oracle value (USD) | ${f(before.xinvOraclePrice, 2)} |
| Inflated xINV oracle value (USD) | ${f(corrected.xinvOraclePrice, 2)} |
| Oracle inflation | ${f(summary.oracleInflationFactor, 2)}x |

## Observed competing trade

Transaction: ${correctiveTrade.transaction}

- Sold ${f(competingInvSold, 6)} INV.
- Received ${f(competingWethReceived, 6)} WETH.
- Executed before the borrowing transaction in block 14506359.
- Trader motivation is unverified.

## Economic sensitivity: hypothetical unwind

Starting with 300 WETH spent to buy ${f(invPurchased, 6)} INV:

| Scenario | WETH recovered | Purchase minus recovery |
|---|---:|---:|
| Immediate reverse swap, no interference | ${f(unwindWithoutInterference)} | ${f(purchaseWeth - unwindWithoutInterference)} WETH |
| Reverse swap using corrected historical reserves | ${f(unwindAfterCorrection)} | ${f(purchaseWeth - unwindAfterCorrection)} WETH |

The competing-trade scenario reduces hypothetical recoverable WETH by
${f(summary.counterfactualUnwind.additionalCostFromCorrectionWeth)}.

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
`;

writeFileSync("results/real-world/FINDINGS.md", report);

console.log("\n=== VERIFIED HISTORICAL RESULTS ===");
console.log("Spot inflation:", f(summary.spotInflationFactor, 2) + "x");
console.log("Oracle inflation:", f(summary.oracleInflationFactor, 2) + "x");
console.log("Competing INV sold:", f(competingInvSold, 3));
console.log("Competing WETH received:", f(competingWethReceived, 3));

console.log("\n=== COUNTERFACTUAL UNWIND ===");
console.log(
  "No interference: recover",
  f(unwindWithoutInterference), "WETH"
);
console.log(
  "After correction: recover",
  f(unwindAfterCorrection), "WETH"
);
console.log(
  "Additional hypothetical loss:",
  f(summary.counterfactualUnwind.additionalCostFromCorrectionWeth),
  "WETH"
);

console.log("\nSaved:");
console.log("results/real-world/economic_results.json");
console.log("results/real-world/price_timeline.csv");
console.log("results/real-world/FINDINGS.md");
console.log("\nAll calculations completed.");
