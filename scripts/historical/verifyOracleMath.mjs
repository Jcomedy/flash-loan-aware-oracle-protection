import { readFileSync, writeFileSync } from "node:fs";
import { JsonRpcProvider, Contract, formatUnits, parseEther } from "ethers";

const env = readFileSync(".env.inverse", "utf8");
const match = env.match(/^MAINNET_RPC_URL=(.+)$/m);
if (!match) throw new Error("Missing RPC configuration");

const provider = new JsonRpcProvider(JSON.parse(match[1]));

const feed = new Contract(
  "0x210aC53b27f16e20A9aa7d16260F84693390258F",
  [
    "function keep3rV2Feed() view returns (address)",
    "function ethFeed() view returns (address)",
    "function latestAnswer() view returns (uint256)"
  ],
  provider
);

const keep3rAddress = await feed.keep3rV2Feed();
const ethFeedAddress = await feed.ethFeed();

const keep3r = new Contract(
  keep3rAddress,
  ["function current(address,uint256,address) view returns (uint256,uint256)"],
  provider
);

const ethFeed = new Contract(
  ethFeedAddress,
  [
    "function latestAnswer() view returns (int256)",
    "function decimals() view returns (uint8)"
  ],
  provider
);

const INV = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

console.log("Keep3r feed:", keep3rAddress);
console.log("ETH/USD feed:", ethFeedAddress);

const records = [];

for (const block of [14506357, 14506358, 14506359]) {
  const [invEthRaw, lastUpdatedAgo] =
    await keep3r.current(INV, parseEther("1"), WETH, { blockTag: block });

  const ethRaw = await ethFeed.latestAnswer({ blockTag: block });
  const ethDecimals = await ethFeed.decimals({ blockTag: block });
  const reportedRaw = await feed.latestAnswer({ blockTag: block });

  const invEth = Number(formatUnits(invEthRaw, 18));
  const ethUsd = Number(formatUnits(ethRaw, ethDecimals));
  const reported = Number(formatUnits(reportedRaw, 18));
  const calculated = invEth * ethUsd;

  console.log("\n=== BLOCK", block, "===");
  console.log("Keep3r INV/ETH:", invEth);
  console.log("ETH/USD:", ethUsd);
  console.log("Calculated INV/USD:", calculated.toFixed(4));
  console.log("Actual feed price:", reported.toFixed(4));
  console.log("Elapsed since observation:", lastUpdatedAgo.toString(), "seconds");

  records.push({
    block, invEth, ethUsd, calculated, reported,
    elapsedSeconds: Number(lastUpdatedAgo)
  });
}

writeFileSync(
  "data/historical/inverse_oracle_math.json",
  JSON.stringify(records, null, 2)
);

console.log("\nSaved verified oracle calculations.");
