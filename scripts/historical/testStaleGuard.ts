import assert from "node:assert/strict";
import { network } from "hardhat";

const { ethers } = await network.create();

const block = await ethers.provider.getBlock("latest");
assert.equal(block?.number, 14506357);

const guard = await ethers.deployContract("HistoricalOracleGuard", [
  "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4",
  "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B",
  "0x39b1df026010b5aea781f90542ee19e900f2db15",
  "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419",
  "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68",
  "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  1000
]);

await guard.waitForDeployment();

const XINV = "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B";

let reason = "";

try {
  await guard.getUnderlyingPrice(XINV);
} catch (err) {
  reason = String(err);
}

assert.match(reason, /STALE_REFERENCE/);

console.log("STALE REFERENCE CONTROL: PASSED");
console.log("Expected rejection: STALE_REFERENCE");
