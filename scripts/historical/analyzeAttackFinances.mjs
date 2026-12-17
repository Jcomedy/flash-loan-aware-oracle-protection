import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import {
  JsonRpcProvider, Contract, Interface,
  formatUnits, formatEther
} from "ethers";

const read = p => JSON.parse(readFileSync(p, "utf8"));

const env = readFileSync(".env.inverse", "utf8");
const match = env.match(/^MAINNET_RPC_URL=(.+)$/m);
if (!match) throw new Error("Missing .env.inverse RPC configuration");

const url = JSON.parse(match[1]);
const provider = new JsonRpcProvider(url);

const BORROW_TX =
  "0x600373f67521324c8068cfd025f121a0843d57ec813411661b07edc5ff781842";

const ATTACK_SETUP_TX =
  "0x20a6dcff06a791a7f8be9f423053ce8caee3f9eecc31df32445fc98d4ccd8365";

const CORRECTION_TX =
  "0x7a7ebe24dcccef3caefc6c5f1c0e3584f4fe06bef9b3e5a59cde94f9d1f2725d";

const ORACLE =
  "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4";

const markets = {
  "0x7fcb7dac61ee35b3d4a51117a7c58d53f0a8a670": {
    symbol: "DOLA", decimals: 18
  },
  "0x697b4acaa24430f254224eb794d2a85ba1fa1fb8": {
    symbol: "ETH", decimals: 18
  },
  "0x17786f3813e6ba35343211bd8fe18ec4de14f28b": {
    symbol: "WBTC", decimals: 8
  },
  "0xde2af899040536884e062d3a334f2dd36f34b4a4": {
    symbol: "YFI", decimals: 18
  }
};

const borrowEvent = new Interface([
  "event Borrow(address borrower,uint256 borrowAmount,uint256 accountBorrows,uint256 totalBorrows)"
]);

const oracle = new Contract(
  ORACLE,
  ["function getUnderlyingPrice(address) view returns (uint256)"],
  provider
);

console.log("\n=== REAL HISTORICAL BORROWING ===");

const receipt = await provider.getTransactionReceipt(BORROW_TX);
assert(receipt?.status === 1, "Borrowing transaction unavailable");

const borrowed = [];

for (const log of receipt.logs) {
  const address = log.address.toLowerCase();
  const market = markets[address];
  if (!market) continue;

  let event;
  try {
    event = borrowEvent.parseLog(log);
  } catch {
    continue;
  }

  if (event?.name !== "Borrow") continue;

  const amount = Number(
    formatUnits(event.args.borrowAmount, market.decimals)
  );

  const rawPrice = await oracle.getUnderlyingPrice(
    address, { blockTag: 14506359 }
  );

  const priceUsd = Number(
    formatUnits(rawPrice, 36 - market.decimals)
  );

  const valueUsd = amount * priceUsd;

  borrowed.push({
    market: address,
    symbol: market.symbol,
    amount,
    priceUsd,
    valueUsd
  });

  console.log(
    market.symbol.padEnd(5),
    "Borrowed:", amount.toFixed(6),
    "| USD value: $" + valueUsd.toFixed(2)
  );
}

assert.equal(borrowed.length, 4,
  `Expected four borrowing events; found ${borrowed.length}`);

const totalBorrowedUsd =
  borrowed.reduce((sum, x) => sum + x.valueUsd, 0);

console.log("\nTOTAL GROSS BORROWED VALUE: $" +
  totalBorrowedUsd.toLocaleString("en-US", {
    maximumFractionDigits: 2
  })
);

console.log("\n=== HISTORICAL TRANSACTION GAS ===");

const transactionInfo = [];

for (const [label, hash] of [
  ["Attack preparation", ATTACK_SETUP_TX],
  ["Attacker borrowing", BORROW_TX],
  ["Separate competing trade", CORRECTION_TX]
]) {
  const r = await provider.getTransactionReceipt(hash);
  const tx = await provider.getTransaction(hash);
  assert(r && tx, `Missing transaction ${hash}`);

  const gasPrice = r.gasPrice ?? tx.gasPrice;
  assert(gasPrice != null, "Missing gas price");

  const feeEth = Number(
    formatEther(r.gasUsed * gasPrice)
  );

  transactionInfo.push({
    label,
    hash,
    sender: tx.from,
    gasUsed: r.gasUsed.toString(),
    gasFeeEth: feeEth
  });

  console.log(
    label + ":",
    feeEth.toFixed(6), "ETH"
  );
}

const attackGasEth = transactionInfo
  .filter(x => x.label !== "Separate competing trade")
  .reduce((sum, x) => sum + x.gasFeeEth, 0);

const result = {
  source: "Ethereum mainnet block 14506359",
  actualDeployedLendingContracts: true,
  historicalBorrowing: borrowed,
  grossBorrowedValueUsd: totalBorrowedUsd,
  transactions: transactionInfo,
  attackTransactionGasEth: attackGasEth,
  limitations: [
    "Borrowed principal is not realized attacker profit",
    "Historical prices are end-of-block oracle readings",
    "Native ETH borrow verified from the lending event",
    "Native ETH internal-transfer traces not reconstructed",
    "Collateral forfeiture and financing not yet reconciled",
    "The competing trader's gas is not an attacker expense",
    "Private or off-chain positions are unknown"
  ]
};

writeFileSync(
  "results/real-world/attack_financial_flows.json",
  JSON.stringify(result, null, 2)
);

console.log("\n=== SUMMARY ===");
console.log("Borrowing markets verified:", borrowed.length);
console.log("Gross borrowed value: $" +
  totalBorrowedUsd.toFixed(2));
console.log("Attack transaction gas:", attackGasEth.toFixed(6), "ETH");
console.log("Complete net profit: NOT YET ESTABLISHED");
console.log("Saved attack_financial_flows.json");
