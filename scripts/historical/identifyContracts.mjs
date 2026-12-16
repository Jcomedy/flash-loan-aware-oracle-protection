import { writeFile } from "node:fs/promises";

const addresses = {
  attackContract: "0xeA0c959BBb7476DDD6cD4204bDee82b790AA1562",
  invWethPool: "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821",
  wethUsdcPool: "0x397FF1542f962076d0BFE58eA045FfA2d347ACa0",
  invDolaPool: "0x5BA61c0a8c4DccCc200cd0ccC40a5725a426d002",
  xinvContract: "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B",
  dolaMarket: "0x7Fcb7DAC61eE35b3D4a51117A7c58D53f0a8a670",
  wbtcMarket: "0x17786f3813E6bA35343211bd8Fe18EC4de14F28b",
  yfiMarket: "0xde2af899040536884e062D3a334F2d36F34b4a4"
};

const results = {};

for (const [label, address] of Object.entries(addresses)) {
  const response = await fetch(
    `https://eth.blockscout.com/api/v2/addresses/${address}`
  );

  if (!response.ok) {
    console.log(label, "HTTP ERROR:", response.status);
    continue;
  }

  const data = await response.json();

  results[label] = {
    address,
    name: data.name,
    isContract: data.is_contract,
    isVerified: data.is_verified,
    tokenSymbol: data.token?.symbol ?? null
  };

  console.log("\n" + label);
  console.log("Name:", data.name);
  console.log("Contract:", data.is_contract);
  console.log("Verified:", data.is_verified);
}

await writeFile(
  "data/historical/inverse_contracts.json",
  JSON.stringify(results, null, 2)
);

console.log("\nContract information saved.");
