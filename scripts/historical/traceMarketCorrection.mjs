import { readFileSync, writeFileSync } from "node:fs";
import {
  JsonRpcProvider, Contract, Interface, formatUnits
} from "ethers";

const env = readFileSync(".env.inverse", "utf8");
const match = env.match(/^MAINNET_RPC_URL=(.+)$/m);
if (!match) throw new Error("Missing RPC configuration");

const provider = new JsonRpcProvider(JSON.parse(match[1]));

const address = "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821";

const abi = [
  "event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)",
  "event Sync(uint112 reserve0,uint112 reserve1)",
  "function getReserves() view returns (uint112,uint112,uint32)"
];

const pair = new Contract(address, abi, provider);
const iface = new Interface(abi);

const logs = [];

for (let start = 14506358; start <= 14506390; start += 10) {
  const end = Math.min(start + 9, 14506390);

  const batch = await provider.getLogs({
    address,
    fromBlock: start,
    toBlock: end
  });

  logs.push(...batch);
  console.log("Fetched blocks", start, "to", end);
}

const events = [];

console.log("\n=== REAL INV/WETH POOL EVENTS ===");

for (const log of logs) {
  const parsed = iface.parseLog(log);
  if (!parsed || !["Swap", "Sync"].includes(parsed.name)) continue;

  const record = {
    block: log.blockNumber,
    transaction: log.transactionHash,
    event: parsed.name,
    logIndex: log.index
  };

  if (parsed.name === "Swap") {
    record.amount0In = formatUnits(parsed.args.amount0In, 18);
    record.amount1In = formatUnits(parsed.args.amount1In, 18);
    record.amount0Out = formatUnits(parsed.args.amount0Out, 18);
    record.amount1Out = formatUnits(parsed.args.amount1Out, 18);
  }

  events.push(record);

  console.log(
    record.block,
    record.event,
    record.transaction.slice(0, 18) + "...",
    parsed.name === "Swap" ? "TRADE" : "RESERVE UPDATE"
  );
}

console.log("\n=== POOL PRICE AFTER ATTACK ===");

const snapshots = [];

for (const block of [
  14506357, 14506358, 14506359,
  14506360, 14506361, 14506362,
  14506365, 14506370, 14506380, 14506390
]) {
  const [inv, weth] = await pair.getReserves({ blockTag: block });

  const price = Number(formatUnits(weth, 18)) /
                Number(formatUnits(inv, 18));

  snapshots.push({ block, priceWethPerInv: price });

  console.log(block, "WETH per INV:", price.toFixed(6));
}

writeFileSync(
  "data/historical/market_correction.json",
  JSON.stringify({ events, snapshots }, null, 2)
);

console.log("\nMarket correction evidence saved.");
