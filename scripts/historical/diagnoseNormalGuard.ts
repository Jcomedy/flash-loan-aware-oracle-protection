import { network } from "hardhat";

const { ethers } = await network.create();
const provider = ethers.provider;

const ORIGINAL = "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4";
const XINV = "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B";
const KEEP3R = "0x39b1df026010b5aea781f90542ee19e900f2db15";
const ETH_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
const INV = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

const original = new ethers.Contract(
  ORIGINAL,
  ["function getUnderlyingPrice(address) view returns (uint256)"],
  provider
);

const keep3r = new ethers.Contract(
  KEEP3R,
  ["function quote(address,uint256,address,uint256) view returns (uint256,uint256)"],
  provider
);

const ethFeed = new ethers.Contract(
  ETH_FEED,
  [
    "function latestAnswer() view returns (int256)",
    "function decimals() view returns (uint8)"
  ],
  provider
);

async function inspect(label: string) {
  const block = await provider.getBlock("latest");
  const originalPrice = BigInt((await original.getUnderlyingPrice(XINV)).toString());
  const [quote, age] = await keep3r.quote(
    INV, ethers.parseEther("1"), WETH, 2
  );

  const ethPrice = await ethFeed.latestAnswer();
  const decimals = await ethFeed.decimals();

  const referencePrice =
    BigInt(quote.toString()) * BigInt(ethPrice.toString())
    / (10n ** BigInt(decimals.toString()));

  const difference = originalPrice > referencePrice
    ? originalPrice - referencePrice
    : referencePrice - originalPrice;

  const deviation = Number(difference * 10000n / referencePrice) / 100;

  console.log("\n" + label);
  console.log("Block:", block?.number);
  console.log("Timestamp:", block?.timestamp);
  console.log("Original price: $", ethers.formatEther(originalPrice));
  console.log("Reference price: $", ethers.formatEther(referencePrice));
  console.log("Deviation:", deviation.toFixed(2) + "%");
  console.log("Observation age:", age.toString(), "seconds");
  console.log("10% rule:", deviation <= 10 ? "ACCEPT" : "REJECT");
}

await inspect("BEFORE GUARD DEPLOYMENT");

const guard = await ethers.deployContract("HistoricalOracleGuard", [
  ORIGINAL, XINV, KEEP3R, ETH_FEED, INV, WETH, 1000
]);

await guard.waitForDeployment();

await inspect("AFTER GUARD DEPLOYMENT");

try {
  await guard.getUnderlyingPrice(XINV);
  console.log("\nActual guard result: ACCEPTED");
} catch (error: any) {
  console.log(
    "\nActual guard result:",
    String(error.shortMessage ?? error.message ?? error).slice(0, 250)
  );
}
