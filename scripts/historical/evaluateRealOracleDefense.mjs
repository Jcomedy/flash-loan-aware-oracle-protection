import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const replay = JSON.parse(
  readFileSync(
    "results/real-world/competing_trade_replay.json",
    "utf8"
  )
);

assert.equal(replay.replaySuccessful, true);
assert(replay.historicalQuote, "Missing historical oracle quote");

const before = Number(replay.oracleBeforeUsd);
const after = Number(replay.oracleAfterUsd);
const reference = replay.historicalQuote.priceUsd;

assert([before, after, reference].every(
  x => Number.isFinite(x) && x > 0
));

const deviation = price =>
  100 * Math.abs(price - reference) / reference;

const beforeDeviation = deviation(before);
const afterDeviation = deviation(after);

const thresholds = [5, 10, 20];

const results = thresholds.map(threshold => ({
  thresholdPercent: threshold,
  beforeTrade: beforeDeviation <= threshold
    ? "ACCEPT" : "REJECT",
  afterTrade: afterDeviation <= threshold
    ? "ACCEPT" : "REJECT"
}));

assert(beforeDeviation < 5, "Unexpected initial deviation");
assert(afterDeviation > 20, "Expected manipulated deviation");

const report = {
  type: "Counterfactual defense evaluation",
  network: "Historical Ethereum mainnet fork",
  forkBlock: 14506358,
  actualDeployedOracle: true,
  referenceSource: "Keep3r quote() with 2 observations",
  historicalQuoteAgeSeconds:
    replay.historicalQuote.lastUpdatedAgo,
  oracleBeforeUsd: before,
  oracleAfterUsd: after,
  historicalReferenceUsd: reference,
  beforeDeviationPercent: beforeDeviation,
  afterDeviationPercent: afterDeviation,
  thresholds: results,
  caveats: [
    "Deviation rule is hypothetical, not deployed by Inverse",
    "Reference uses a historical quote from the same oracle family",
    "The comparison is performed off-chain",
    "No counterfactual lending transaction executed",
    "Results apply to this historical scenario only"
  ]
};

writeFileSync(
  "results/real-world/defense_counterfactual.json",
  JSON.stringify(report, null, 2)
);

console.log("\n=== REAL ORACLE DEFENSE EVALUATION ===");
console.log("Original oracle price: $" + before.toFixed(2));
console.log("Manipulated oracle price: $" + after.toFixed(2));
console.log("Historical quote: $" + reference.toFixed(2));
console.log("Original deviation:", beforeDeviation.toFixed(2) + "%");
console.log("Manipulated deviation:", afterDeviation.toFixed(2) + "%");

console.log("\nTHRESHOLD | BEFORE | AFTER");
for (const r of results) {
  console.log(
    `${r.thresholdPercent}%`.padEnd(10),
    r.beforeTrade.padEnd(8),
    r.afterTrade
  );
}

console.log("\nCounterfactual rule only.");
console.log("Actual historical lending behavior unchanged.");
console.log("\nSaved defense_counterfactual.json");
