import { writeFile } from "node:fs/promises";

const hashes = [
  "0x20a6dcff06a791a7f8be9f423053ce8caee3f9eecc31df32445fc98d4ccd8365",
  "0x600373f67521324c8068cfd025f121a0843d57ec813411661b07edc5ff781842"
];

const transactions = [];

for (const hash of hashes) {
  const url = `https://eth.blockscout.com/api/v2/transactions/${hash}`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${hash}`);
  }

  const tx = await response.json();

  const result = {
    hash,
    blockNumber: tx.block_number,
    timestamp: tx.timestamp,
    status: tx.status,
    from: tx.from?.hash,
    to: tx.to?.hash,
    gasUsed: tx.gas_used,
    method: tx.method
  };

  transactions.push(result);
  console.log(result);
}

await writeFile(
  "data/historical/inverse_transactions.json",
  JSON.stringify(transactions, null, 2)
);

console.log("\nSaved real transaction evidence successfully.");
