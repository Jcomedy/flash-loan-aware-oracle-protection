import assert from "node:assert/strict";
import { network } from "hardhat";

const { ethers } = await network.create();
const provider = ethers.provider;

const block = await provider.getBlock("latest");
const chain = await provider.getNetwork();

assert.equal(chain.chainId, 31337n);
assert.equal(block?.number, 14506358);

const ORIGINAL = "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4";
const XINV = "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B";
const ETH_MARKET = "0x697b4acAa24430F254224eB794d2a85ba1Fa1FB8";
const KEEP3R = "0x39b1df026010b5aea781f90542ee19e900f2db15";
const ETH_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
const INV = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

const original = new ethers.Contract(
  ORIGINAL,
  ["function getUnderlyingPrice(address) view returns (uint256)"],
  provider
);

const guard = await ethers.deployContract("HistoricalOracleGuard", [
  ORIGINAL, XINV, KEEP3R, ETH_FEED, INV, WETH, 1000
]);

await guard.waitForDeployment();

const xinvOriginal = await original.getUnderlyingPrice(XINV);
const xinvProtected = await guard.getUnderlyingPrice(XINV);

assert.equal(xinvProtected, xinvOriginal);

const ethOriginal = await original.getUnderlyingPrice(ETH_MARKET);
const ethProtected = await guard.getUnderlyingPrice(ETH_MARKET);

assert.equal(ethProtected, ethOriginal);

console.log("\n=== NORMAL MARKET CONTROL ===");
console.log("Historical block:", block.number);
console.log("xINV original:", ethers.formatEther(xinvOriginal));
console.log("xINV protected:", ethers.formatEther(xinvProtected));
console.log("Fresh-reference xINV price: ACCEPTED");
console.log("Other market price: UNCHANGED");
console.log("NORMAL ORACLE CONTROL: PASSED");
