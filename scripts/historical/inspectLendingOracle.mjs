import { writeFile } from "node:fs/promises";

const address = "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4";

const response = await fetch(
  `https://eth.blockscout.com/api/v2/smart-contracts/${address}`
);

if (!response.ok) {
  throw new Error(`HTTP ${response.status}`);
}

const data = await response.json();
const source = data.source_code ?? "";

console.log("\n=== REAL INVERSE LENDING ORACLE ===");
console.log("Address:", address);
console.log("Name:", data.name);
console.log("Verified:", source.length > 0);
console.log("Implementations:", JSON.stringify(data.implementations ?? []));

console.log("\nRELEVANT FUNCTIONS:");
for (const fn of data.abi ?? []) {
  if (
    fn.type === "function" &&
    /price|oracle|source|feed|anchor|underlying|token/i.test(fn.name)
  ) {
    console.log(fn.name);
  }
}

if (source) {
  await writeFile(
    "data/historical/inverse_lending_oracle_source.sol",
    source
  );

  console.log("\nRELEVANT SOURCE CODE:");

  const lines = source.split("\n");
  let count = 0;

  for (let i = 0; i < lines.length && count < 35; i++) {
    if (
      /function getUnderlyingPrice|function getPrice|keep3r|\.quote\(|\.sample\(|\.current\(|xinv|priceOracle/i.test(lines[i])
    ) {
      console.log(`${i + 1}: ${lines[i].trim().slice(0, 180)}`);
      count++;
    }
  }
}

console.log("\nInspection complete.");
