import { readFileSync, writeFileSync } from "node:fs";
import { JsonRpcProvider, Contract, formatUnits } from "ethers";

const env = readFileSync(".env.inverse", "utf8");
const match = env.match(/^MAINNET_RPC_URL=(.+)$/m);
if (!match) throw new Error("Missing RPC URL");

const url = JSON.parse(match[1]);
const provider = new JsonRpcProvider(url);

const pool = new Contract(
  "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821",
  [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function getReserves() view returns (uint112,uint112,uint32)"
  ],
  provider
);

const oracle = new Contract(
  "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4",
  ["function getUnderlyingPrice(address) view returns (uint256)"],
  provider
);

const xinvMarket = "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B";
const invToken = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";

const token0 = await pool.token0();
const records = [];

for (const number of [14506357, 14506358, 14506359]) {
  const block = await provider.getBlock(number);
  const [r0, r1] = await pool.getReserves({ blockTag: number });
  const rawPrice = await oracle.getUnderlyingPrice(
    xinvMarket,
    { blockTag: number }
  );

  const invReserve = token0.toLowerCase() === invToken.toLowerCase()
    ? r0 : r1;
  const wethReserve = token0.toLowerCase() === invToken.toLowerCase()
    ? r1 : r0;

  const inv = Number(formatUnits(invReserve, 18));
  const weth = Number(formatUnits(wethReserve, 18));
  const xinvPrice = Number(formatUnits(rawPrice, 18));

  const record = {
    block: number,
    timestamp: new Date(block.timestamp * 1000).toISOString(),
    invReserve: inv,
    wethReserve: weth,
    spotWethPerInv: weth / inv,
    xinvOraclePrice: xinvPrice
  };

  records.push(record);

  console.log("\n=== BLOCK", number, "===");
  console.log("Time:", record.timestamp);
  console.log("INV reserve:", inv.toFixed(6));
  console.log("WETH reserve:", weth.toFixed(6));
  console.log("AMM spot (WETH/INV):", record.spotWethPerInv.toFixed(6));
  console.log("xINV oracle price:", xinvPrice.toFixed(4));
}

writeFileSync(
  "data/historical/inverse_price_timeline.json",
  JSON.stringify(records, null, 2)
);

console.log("\nHistorical price timeline saved.");
