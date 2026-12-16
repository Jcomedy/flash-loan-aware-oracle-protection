import { network } from "hardhat";

const { ethers } = await network.create();
const provider = ethers.provider;

const oracleAddress =
  "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4";

const oracle = new ethers.Contract(
  oracleAddress,
  [
    "function feeds(address) view returns (address addr, uint8 tokenDecimals)",
    "function fixedPrices(address) view returns (uint256)",
    "function getUnderlyingPrice(address) view returns (uint256)"
  ],
  provider
);

const markets = {
  "xINV collateral":
    "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B",
  "Other xINV market":
    "0x65b35d6Eb7006e0e607BC54EB2dFD459923476fE",
  "ETH borrowing market":
    "0x697b4acAa24430F254224eB794d2a85ba1Fa1FB8"
};

for (const [name, address] of Object.entries(markets)) {
  const [feedAddress, tokenDecimals] = await oracle.feeds(address);
  const fixedPrice = await oracle.fixedPrices(address);
  const actualPrice = await oracle.getUnderlyingPrice(address);

  console.log("\n=== " + name + " ===");
  console.log("Market:", address);
  console.log("Feed address:", feedAddress);
  console.log("Token decimals:", tokenDecimals.toString());
  console.log("Fixed price:", fixedPrice.toString());
  console.log("Oracle price:", actualPrice.toString());

  if (feedAddress !== ethers.ZeroAddress) {
    const feed = new ethers.Contract(
      feedAddress,
      [
        "function decimals() view returns (uint8)",
        "function latestAnswer() view returns (uint256)"
      ],
      provider
    );

    try {
      console.log("Feed decimals:", (await feed.decimals()).toString());
      console.log("Feed answer:", (await feed.latestAnswer()).toString());
      console.log("Feed contract exists:",
        (await provider.getCode(feedAddress)) !== "0x");
    } catch (err) {
      console.log("Feed read error:", String(err).slice(0, 200));
    }
  }
}

console.log("\nHistorical feed tracing complete.");
