// ORACLE CHECK AFTER REPLAY
import { network } from "hardhat";
import { readFileSync, writeFileSync } from "node:fs";

const { ethers, networkHelpers } = await network.create();
const provider = ethers.provider;

const PAIR = "0x328dFd0139e26cB0FEF7B0742B49b0fe4325F821";
const HASH =
  "0x7a7ebe24dcccef3caefc6c5f1c0e3584f4fe06bef9b3e5a59cde94f9d1f2725d";

const localBlock = await provider.getBlock("latest");
const chain = await provider.getNetwork();

if (chain.chainId !== 31337n || localBlock?.number !== 14506358) {
  throw new Error("Not running on the expected historical local fork");
}

const env = readFileSync(".env.inverse", "utf8");
const match = env.match(/^MAINNET_RPC_URL=(.+)$/m);
if (!match) throw new Error("Missing historical RPC configuration");

const privateUrl = JSON.parse(match[1]);
const archive = new ethers.JsonRpcProvider(privateUrl);

const historicalTx = await archive.getTransaction(HASH);
const historicalBlock = await archive.getBlock(14506359);

if (!historicalTx || !historicalBlock) {
  throw new Error("Historical transaction or block unavailable");
}

if (historicalTx.blockNumber !== 14506359 || historicalTx.index !== 0) {
  throw new Error("Unexpected historical transaction ordering");
}

const pairAbi = [
  "function getReserves() view returns (uint112,uint112,uint32)",
  "event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)"
];

const pair = new ethers.Contract(PAIR, pairAbi, provider);
const iface = new ethers.Interface(pairAbi);

function price(reserves: any) {
  return Number(ethers.formatEther(reserves[1])) /
         Number(ethers.formatEther(reserves[0]));
}

const lendingOracle = new ethers.Contract(
  "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4",
  ["function getUnderlyingPrice(address) view returns (uint256)"],
  provider
);

const XINV = "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B";
const INV = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

const keep3r = new ethers.Contract(
  "0x39b1df026010b5aea781f90542ee19e900f2db15",
  ["function quote(address,uint256,address,uint256) view returns (uint256,uint256)"],
  provider
);

const ethFeed = new ethers.Contract(
  "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419",
  ["function latestAnswer() view returns (int256)"],
  provider
);

const oracleBefore = await lendingOracle.getUnderlyingPrice(XINV);
const before = await pair.getReserves();

console.log("\n=== HISTORICAL COMPETING TRADE REPLAY ===");
console.log("Real contract:", historicalTx.to);
console.log("Original sender:", historicalTx.from);
console.log("Original block:", historicalTx.blockNumber);
console.log("Starting pool price:", price(before).toFixed(6));

await networkHelpers.impersonateAccount(historicalTx.from);
await networkHelpers.setBalance(
  historicalTx.from,
  ethers.parseEther("10")
);

await networkHelpers.time.setNextBlockTimestamp(
  historicalBlock.timestamp
);

const signer = await ethers.getSigner(historicalTx.from);

try {
  const tx = await signer.sendTransaction({
    to: historicalTx.to,
    data: historicalTx.data,
    value: historicalTx.value,
    gasLimit: historicalTx.gasLimit
  });

  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error("Replayed transaction failed");
  }

  const after = await pair.getReserves();
  const oracleAfter = await lendingOracle.getUnderlyingPrice(XINV);

  let historicalQuote = null;
  try {
    const [raw, age] = await keep3r.quote(
      INV, ethers.parseEther("1"), WETH, 2
    );
    const ethUsd = Number(
      ethers.formatUnits(await ethFeed.latestAnswer(), 8)
    );

    historicalQuote = {
      priceUsd: Number(ethers.formatEther(raw)) * ethUsd,
      lastUpdatedAgo: Number(age)
    };
  } catch {
    console.log("Historical quote unavailable for this observation window.");
  }

  const swaps = receipt.logs
    .filter(log => log.address.toLowerCase() === PAIR.toLowerCase())
    .flatMap(log => {
      try {
        const parsed = iface.parseLog(log);
        return parsed?.name === "Swap" ? [parsed] : [];
      } catch {
        return [];
      }
    });

  if (swaps.length === 0) {
    throw new Error("No INV/WETH swap emitted by replay");
  }

  const swap = swaps[0];

  const result = {
    historicalTx: HASH,
    forkBlock: 14506358,
    replaySuccessful: true,
    originalSenderImpersonated: true,
    gasFundedLocally: true,
    oracleBeforeUsd: ethers.formatEther(oracleBefore),
    oracleAfterUsd: ethers.formatEther(oracleAfter),
    historicalQuote,
    startingPrice: price(before),
    endingPrice: price(after),
    invSold: ethers.formatEther(swap.args.amount0In),
    wethReceived: ethers.formatEther(swap.args.amount1Out),
    gasUsed: receipt.gasUsed.toString()
  };

  console.log("INV sold:", result.invSold);
  console.log("WETH received:", result.wethReceived);
  console.log("Ending pool price:", result.endingPrice.toFixed(6));
  console.log("\n=== ORACLE CHECK AFTER REPLAY ===");
  console.log("Oracle before: $", result.oracleBeforeUsd);
  console.log("Oracle after:  $", result.oracleAfterUsd);
  if (historicalQuote) {
    console.log("2-observation quote: $", historicalQuote.priceUsd.toFixed(4));
    console.log("Quote age (seconds):", historicalQuote.lastUpdatedAgo);
  }
  console.log("=================================");
  console.log("Gas used:", result.gasUsed);
  console.log("REAL CONTRACT REPLAY: SUCCESS");

  writeFileSync(
    "results/real-world/competing_trade_replay.json",
    JSON.stringify(result, null, 2)
  );

} catch (err: any) {
  const message = String(
    err.shortMessage ?? err.reason ?? err.message ?? err
  ).replaceAll(privateUrl, "[PRIVATE_RPC_URL]");

  console.error("Replay failed:", message.slice(0, 600));
  process.exitCode = 1;
}

console.log("========================================");
