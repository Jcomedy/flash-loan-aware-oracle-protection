import { readFile, writeFile } from "node:fs/promises";

const transactions = JSON.parse(
  await readFile("data/historical/inverse_transactions.json", "utf8")
);

const results = {};

for (const tx of transactions) {
  const details = {};

  for (const type of ["token-transfers", "logs"]) {
    const items = [];
    let next = {};

    for (let page = 0; page < 20; page++) {
      const url = new URL(
        `https://eth.blockscout.com/api/v2/transactions/${tx.hash}/${type}`
      );

      for (const [key, value] of Object.entries(next)) {
        url.searchParams.set(key, String(value));
      }

      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`${type}: HTTP ${response.status}`);
      }

      const data = await response.json();
      items.push(...data.items);

      if (!data.next_page_params) break;
      next = data.next_page_params;

      if (page === 19) {
        throw new Error(`Too many pages for ${type}`);
      }
    }

    details[type] = items;
  }

  results[tx.hash] = details;

  const symbols = [
    ...new Set(
      details["token-transfers"]
        .map(t => t.token?.symbol)
        .filter(Boolean)
    )
  ];

  console.log("\nTransaction:", tx.hash);
  console.log("Token transfers:", details["token-transfers"].length);
  console.log("Contract event logs:", details.logs.length);
  console.log("Tokens involved:", symbols.join(", "));
}

await writeFile(
  "data/historical/inverse_events.json",
  JSON.stringify(results, null, 2)
);

console.log("\nHistorical events saved successfully.");
