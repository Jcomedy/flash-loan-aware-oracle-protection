import { network } from "hardhat";

const { ethers } = await network.create();
const provider = ethers.provider;

const comptrollerAddress =
  "0x4dCf7407AE5C07f8681e1659f626E114A7667339";

const poolAddress =
  "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821";

const comptroller = new ethers.Contract(
  comptrollerAddress,
  [
    "function oracle() view returns (address)",
    "function getAllMarkets() view returns (address[])"
  ],
  provider
);

const oracleAddress = await comptroller.oracle();

console.log("\n=== HISTORICAL INVERSE LENDING ===");
console.log("Oracle address:", oracleAddress);
console.log("Oracle code found:",
  (await provider.getCode(oracleAddress)) !== "0x");

const pool = new ethers.Contract(
  poolAddress,
  [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function getReserves() view returns (uint112,uint112,uint32)"
  ],
  provider
);

const tokenAbi = [
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)"
];

console.log("\n=== REAL AMM RESERVES ===");

const [res0, res1] = await pool.getReserves();

for (const [address, reserve] of [
  [await pool.token0(), res0],
  [await pool.token1(), res1]
] as const) {
  const token = new ethers.Contract(address, tokenAbi, provider);
  const symbol = await token.symbol();
  const decimals = await token.decimals();

  console.log(
    symbol + ":",
    ethers.formatUnits(reserve, decimals)
  );
}

console.log("\n=== ACTUAL LENDING MARKETS ===");

const oracle = new ethers.Contract(
  oracleAddress,
  ["function getUnderlyingPrice(address) view returns (uint256)"],
  provider
);

try {
  const markets = await comptroller.getAllMarkets();

  for (const address of markets) {
    const market = new ethers.Contract(
      address,
      ["function symbol() view returns (string)"],
      provider
    );

    try {
      const symbol = await market.symbol();
      const rawPrice = await oracle.getUnderlyingPrice(address);
      console.log(symbol, address, "Raw oracle price:", rawPrice.toString());
    } catch (err) {
      console.log("Could not read market:", address);
    }
  }
} catch (err) {
  console.log("Market enumeration unavailable:", String(err).slice(0, 200));
}

console.log("\nHistorical state inspection complete.");
