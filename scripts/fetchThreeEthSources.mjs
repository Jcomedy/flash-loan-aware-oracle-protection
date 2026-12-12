
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { ethers } from "ethers";

// Historical ETH/USD prices only.
// All attack transactions remain on local Hardhat.
const INTERVAL = 300;
const MAX_AGE = 3600;
const FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
const RPC = process.env.ETH_RPC_URL ||
  "https://ethereum-rpc.publicnode.com";

const end = Math.floor(
  (Math.floor(Date.now() / 1000) - 600) / INTERVAL
) * INTERVAL;

const start = end - 3600;
const timestamps = [];

for (let t = start + INTERVAL; t <= end; t += INTERVAL) {
  timestamps.push(t);
}

function hash(value) {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex");
}

async function getJSON(url) {
  const response = await fetch(url, {
    headers: {
      "Accept": "application/json",
      "User-Agent": "CS559-ETH-oracle-research/1.0"
    },
    signal: AbortSignal.timeout(30000)
  });

  if (!response.ok) {
    throw new Error(`${response.status}: ${url}`);
  }

  return response.json();
}


// Source 1: Coinbase ETH-USD


const coinbaseURL = new URL(
  "https://api.exchange.coinbase.com/products/ETH-USD/candles"
);

coinbaseURL.searchParams.set("granularity", "300");
coinbaseURL.searchParams.set(
  "start",
  new Date((start - INTERVAL) * 1000).toISOString()
);
coinbaseURL.searchParams.set(
  "end",
  new Date((end + INTERVAL) * 1000).toISOString()
);

const coinbaseRaw = await getJSON(coinbaseURL);

if (!Array.isArray(coinbaseRaw)) {
  throw new Error("Invalid Coinbase response");
}

const coinbase = new Map();

for (const row of coinbaseRaw) {
  if (!Array.isArray(row) || row.length < 6) continue;

  const [timestamp, low, high, open, close] = row;

  if (
    Number.isFinite(timestamp) &&
    Number.isFinite(close) &&
    close > 0 &&
    low > 0 &&
    high >= low &&
    open > 0
  ) {
    // Candle starting at timestamp is known after 300 seconds.
    coinbase.set(timestamp + INTERVAL, Number(close));
  }
}


// Source 2: Kraken ETH/USD


const krakenURL = new URL(
  "https://api.kraken.com/0/public/OHLC"
);

krakenURL.searchParams.set("pair", "ETHUSD");
krakenURL.searchParams.set("interval", "5");
krakenURL.searchParams.set(
  "since",
  String(start - INTERVAL)
);

const krakenRaw = await getJSON(krakenURL);

if (
  !krakenRaw.result ||
  (krakenRaw.error && krakenRaw.error.length)
) {
  throw new Error(
    "Kraken error: " + JSON.stringify(krakenRaw.error)
  );
}

const krakenPair = Object.keys(krakenRaw.result)
  .find(key => key !== "last");

if (!krakenPair) {
  throw new Error("Kraken returned no ETH/USD pair");
}

const kraken = new Map();

for (const row of krakenRaw.result[krakenPair]) {
  const timestamp = Number(row[0]);
  const close = Number(row[4]);

  if (
    Number.isFinite(timestamp) &&
    Number.isFinite(close) &&
    close > 0
  ) {
    kraken.set(timestamp + INTERVAL, close);
  }
}


// Source 3: Chainlink ETH/USD Ethereum


const ABI = [
  "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
  "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)",
  "function decimals() view returns (uint8)",
  "function description() view returns (string)"
];

const provider = new ethers.JsonRpcProvider(RPC);
const chain = await provider.getNetwork();

if (chain.chainId !== 1n) {
  throw new Error("RPC must be Ethereum mainnet");
}

const feed = new ethers.Contract(FEED, ABI, provider);
const decimals = Number(await feed.decimals());
const description = await feed.description();

if (!description.toUpperCase().includes("ETH")) {
  throw new Error("Unexpected Chainlink feed: " + description);
}

const latest = await feed.latestRoundData();
const firstRoundId = BigInt(latest[0]);

const phase = firstRoundId >> 64n;
const mask = (1n << 64n) - 1n;

const rounds = [];

for (let i = 0; i < 100; i++) {
  const number = (firstRoundId & mask) - BigInt(i);

  if (number <= 0n) break;

  const roundId = (phase << 64n) | number;
  let result;

  try {
    result = i === 0
      ? latest
      : await feed.getRoundData(roundId);
  } catch (error) {
    throw new Error(
      `Chainlink round ${roundId} unavailable. ` +
      "Try a different RPC or data interval. " +
      String(error).slice(0, 180)
    );
  }

  const updatedAt = Number(result[3]);
  const answer = Number(
    ethers.formatUnits(result[1], decimals)
  );

  if (
    updatedAt > 0 &&
    Number.isFinite(answer) &&
    answer > 0
  ) {
    rounds.push({
      roundId: roundId.toString(),
      timestamp: updatedAt,
      price: answer
    });
  }

  if (updatedAt <= start - MAX_AGE) break;
}

rounds.sort((a, b) => a.timestamp - b.timestamp);

if (
  rounds.length === 0 ||
  rounds[0].timestamp > start
) {
  throw new Error(
    "Insufficient Chainlink history for this period. " +
    "Try a longer window or another supported RPC."
  );
}

function chainlinkAt(timestamp) {
  let latestValid = null;

  for (const round of rounds) {
    if (round.timestamp > timestamp) break;
    latestValid = round;
  }

  if (!latestValid) return null;

  const age = timestamp - latestValid.timestamp;

  return {
    price: latestValid.price,
    ageSeconds: age,
    roundId: latestValid.roundId,
    valid: age <= MAX_AGE
  };
}

// Align three sources

const observations = timestamps.map(timestamp => {
  const cb = coinbase.get(timestamp);
  const kr = kraken.get(timestamp);
  const cl = chainlinkAt(timestamp);

  if (!cb || !kr || !cl || !cl.valid) {
    throw new Error(
      "Missing or stale source at " +
      new Date(timestamp * 1000).toISOString() +
      ` Coinbase=${cb} Kraken=${kr} Chainlink=${JSON.stringify(cl)}`
    );
  }

  const ordered = [cb, kr, cl.price]
    .sort((a, b) => a - b);

  return {
    timestamp,
    coinbase: cb,
    kraken: kr,
    chainlink: cl.price,
    chainlinkAgeSeconds: cl.ageSeconds,
    chainlinkRoundId: cl.roundId,
    median: ordered[1],
    spreadPercent:
      100 * (ordered[2] - ordered[0]) / ordered[1]
  };
});

const output = {
  asset: "ETH/USD",
  collectedAt: new Date().toISOString(),
  start: new Date(start * 1000).toISOString(),
  end: new Date(end * 1000).toISOString(),
  intervalSeconds: INTERVAL,
  sourceDetails: {
    coinbase: coinbaseURL.toString(),
    kraken: krakenURL.toString(),
    chainlinkFeed: FEED,
    chainlinkNetwork: "Ethereum Mainnet",
    chainlinkDescription: description,
    chainlinkDecimals: decimals,
    chainlinkRPC: RPC
  },
  sourceHashes: {
    coinbase: hash(coinbaseRaw),
    kraken: hash(krakenRaw),
    chainlink: hash(rounds)
  },
  observations
};

await mkdir("data", { recursive: true });

await writeFile(
  "data/eth-three-sources.json",
  JSON.stringify(output, null, 2) + "\n"
);

console.log("\nTHREE REAL ETH/USD PRICE SOURCES");
console.log("--------------------------------");
console.log("Coinbase: ETH/USD exchange candles");
console.log("Kraken: ETH/USD exchange candles");
console.log("Chainlink:", description);
console.log("Aligned observations:", observations.length);
console.log("Period:", output.start, "to", output.end);

console.table(
  observations.slice(-5).map(row => ({
    time: new Date(row.timestamp * 1000)
      .toISOString().slice(11, 19),
    coinbase: row.coinbase,
    kraken: row.kraken,
    chainlink: row.chainlink,
    median: row.median,
    chainlinkAgeSeconds: row.chainlinkAgeSeconds
  }))
);

console.log("Saved: data/eth-three-sources.json");
console.log("No real trades executed.");
