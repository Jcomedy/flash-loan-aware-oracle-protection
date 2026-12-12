
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

// Fixed historical interval for reproducibility.
// Market data only. No real trades are executed.
const start = "2026-12-01T12:00:00.000Z";
const end = "2026-12-01T12:20:00.000Z";

const url = new URL(
  "https://api.exchange.coinbase.com/products/ETH-USD/candles"
);

url.searchParams.set("granularity", "60");
url.searchParams.set("start", start);
url.searchParams.set("end", end);

const response = await fetch(url, {
  headers: {
    Accept: "application/json",
    "User-Agent": "CS559-oracle-experiment/1.0"
  }
});

if (!response.ok) {
  throw new Error(
    `Coinbase returned ${response.status}: ${await response.text()}`
  );
}

const raw = await response.json();

if (!Array.isArray(raw)) {
  throw new Error("Unexpected candle format");
}

const candles = raw.map((entry) => {
  if (!Array.isArray(entry) || entry.length < 6) {
    throw new Error("Malformed candle");
  }

  const [timestamp, low, high, open, close, volume] =
    entry;

  if (
    ![
      timestamp,
      low,
      high,
      open,
      close,
      volume
    ].every(Number.isFinite) ||
    low <= 0 ||
    high < low ||
    close <= 0 ||
    open <= 0 ||
    volume < 0
  ) {
    throw new Error("Invalid candle data");
  }

  return {
    timestamp,
    low,
    high,
    open,
    close,
    volume
  };
}).sort((a, b) => a.timestamp - b.timestamp);

if (candles.length < 10) {
  throw new Error(
    `Only ${candles.length} valid candles returned`
  );
}

for (let i = 1; i < candles.length; i++) {
  if (candles[i].timestamp <= candles[i - 1].timestamp) {
    throw new Error("Duplicate or unordered timestamps");
  }
}

const sourceSha256 = createHash("sha256")
  .update(JSON.stringify(raw))
  .digest("hex");

const data = {
  asset: "ETH-USD",
  source: "Coinbase Exchange",
  sourceUrl: url.toString(),
  start,
  end,
  granularitySeconds: 60,
  fetchedAt: new Date().toISOString(),
  sourceSha256,
  candles
};

await mkdir("data", { recursive: true });

await writeFile(
  "data/eth-usd-coinbase.json",
  JSON.stringify(data, null, 2) + "\n"
);

console.log("\nHISTORICAL ETH/USD DATA");
console.log("Source: Coinbase Exchange");
console.log("Candles saved:", candles.length);
console.log("First price:", candles[0].close);
console.log("Last price:", candles.at(-1).close);
console.log("File: data/eth-usd-coinbase.json");
console.log("No real trades were executed.");
