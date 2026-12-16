import { readFileSync, writeFileSync } from "node:fs";
import { JsonRpcProvider, Contract, formatEther, formatUnits, parseEther } from "ethers";

const env = readFileSync(".env.inverse", "utf8");
const match = env.match(/^MAINNET_RPC_URL=(.+)$/m);
if (!match) throw new Error("Missing RPC configuration");

const provider = new JsonRpcProvider(JSON.parse(match[1]));

const INV = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const XINV = "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B";

const lending = new Contract(
  "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4",
  ["function getUnderlyingPrice(address) view returns (uint256)"],
  provider
);

const keep3r = new Contract(
  "0x39b1df026010b5aea781f90542ee19e900f2db15",
  ["function quote(address,uint256,address,uint256) view returns (uint256,uint256)"],
  provider
);

const ethFeed = new Contract(
  "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419",
  ["function latestAnswer() view returns (int256)"],
  provider
);

const results = [];

for (const block of [14506358, 14506359]) {
  const [lendingRaw, quoteResult, ethRaw] = await Promise.all([
    lending.getUnderlyingPrice(XINV, { blockTag: block }),
    keep3r.quote(INV, parseEther("1"), WETH, 2, { blockTag: block }),
    ethFeed.latestAnswer({ blockTag: block })
  ]);

  const lendingUsd = Number(formatEther(lendingRaw));
  const ethUsd = Number(formatUnits(ethRaw, 8));
  const referenceUsd = Number(formatEther(quoteResult[0])) * ethUsd;

  const deviationPercent =
    Math.abs(lendingUsd - referenceUsd) / referenceUsd * 100;

  const result = {
    block,
    lendingUsd,
    referenceUsd,
    referenceAgeSeconds: Number(quoteResult[1]),
    deviationPercent,
    decisions: Object.fromEntries(
      [5, 10, 20].map(t => [
        `${t}%`,
        deviationPercent <= t ? "ACCEPT" : "REJECT"
      ])
    )
  };

  results.push(result);

  console.log("\n=== HISTORICAL BLOCK", block, "===");
  console.log("Lending oracle: $", lendingUsd.toFixed(2));
  console.log("Keep3r quote:   $", referenceUsd.toFixed(2));
  console.log("Deviation:", deviationPercent.toFixed(2) + "%");
  console.log("Quote age:", result.referenceAgeSeconds, "seconds");
  console.log("5% / 10% / 20%:", Object.values(result.decisions).join(" / "));
}

writeFileSync(
  "results/real-world/aligned_defense_results.json",
  JSON.stringify({
    methodology: "End-of-block historical readings; hypothetical off-chain deviation rule",
    sourceIndependence: "Both readings ultimately use the same market/oracle family",
    actualLendingTransactionModified: false,
    results
  }, null, 2)
);

console.log("\nSaved aligned_defense_results.json");
