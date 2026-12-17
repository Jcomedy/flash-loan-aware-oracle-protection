import { network } from "hardhat";

const { ethers } = await network.create();
const provider = ethers.provider;

const block = await provider.getBlock("latest");

if (!block) {
  throw new Error("Could not read forked block");
}

console.log("\n=== REAL ETHEREUM MAINNET FORK ===");
console.log("Block:", block.number);
console.log(
  "Date:",
  new Date(block.timestamp * 1000).toISOString()
);

const addresses = {
  "Inverse Unitroller":
    "0x4dCf7407AE5C07f8681e1659f626E114A7667339",
  "INV/WETH AMM":
    "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821",
  "Keep3r Oracle":
    "0x39b1df026010b5aea781f90542ee19e900f2db15",
};

for (const [name, address] of Object.entries(addresses)) {
  const code = await provider.getCode(address);
  console.log(name + ":", code !== "0x" ? "FOUND" : "NOT FOUND");
}

const comptroller = new ethers.Contract(
  addresses["Inverse Unitroller"],
  [
    "function comptrollerImplementation() view returns (address)",
    "function oracle() view returns (address)"
  ],
  provider
);

console.log(
  "Historical Comptroller:",
  await comptroller.comptrollerImplementation()
);

console.log(
  "Historical Lending Oracle:",
  await comptroller.oracle()
);

console.log("==================================");
