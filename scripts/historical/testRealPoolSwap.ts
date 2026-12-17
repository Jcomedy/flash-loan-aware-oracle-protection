import { network } from "hardhat";

const { ethers } = await network.create();
const provider = ethers.provider;
const [trader] = await ethers.getSigners();

const PAIR = "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821";
const INV = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

const chain = await provider.getNetwork();
const block = await provider.getBlock("latest");

if (chain.chainId !== 31337n || block?.number !== 14506357) {
  throw new Error("Refusing to run outside the historical local fork");
}

const pair = new ethers.Contract(PAIR, [
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function swap(uint256,uint256,address,bytes)"
], trader);

const weth = new ethers.Contract(WETH, [
  "function deposit() payable",
  "function transfer(address,uint256) returns (bool)"
], trader);

const token0 = (await pair.token0()).toLowerCase();
const token1 = (await pair.token1()).toLowerCase();

if (![token0, token1].includes(INV.toLowerCase()) ||
    ![token0, token1].includes(WETH.toLowerCase())) {
  throw new Error("Unexpected pool tokens");
}

function spot(r0: bigint, r1: bigint) {
  const inv = token0 === INV.toLowerCase() ? r0 : r1;
  const wethReserve = token0 === WETH.toLowerCase() ? r0 : r1;
  return Number(ethers.formatEther(wethReserve)) /
         Number(ethers.formatEther(inv));
}

const [r0, r1] = await pair.getReserves();
const reserveIn = token0 === WETH.toLowerCase() ? r0 : r1;
const reserveOut = token0 === INV.toLowerCase() ? r0 : r1;

const amountIn = ethers.parseEther("300");
const amountWithFee = amountIn * 997n;
const amountOut = amountWithFee * reserveOut /
                  (reserveIn * 1000n + amountWithFee);

console.log("\n=== REAL AMM ON HISTORICAL FORK ===");
console.log("Starting INV price:", spot(r0, r1).toFixed(6));
console.log("WETH spent:", ethers.formatEther(amountIn));

await (await weth.deposit({ value: amountIn })).wait();
await (await weth.transfer(PAIR, amountIn)).wait();

const out0 = token0 === INV.toLowerCase() ? amountOut : 0n;
const out1 = token1 === INV.toLowerCase() ? amountOut : 0n;

const receipt = await (
  await pair.swap(out0, out1, trader.address, "0x")
).wait();

const [newR0, newR1] = await pair.getReserves();

console.log("INV received:", ethers.formatEther(amountOut));
console.log("New INV price:", spot(newR0, newR1).toFixed(6));
console.log("Swap gas used:", receipt.gasUsed.toString());
console.log("Real deployed AMM swap: SUCCESS");
console.log("===================================\n");
