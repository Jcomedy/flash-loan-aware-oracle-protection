import { readFileSync, writeFileSync } from "node:fs";
import { JsonRpcProvider, Contract, formatUnits } from "ethers";

const env = readFileSync(".env.inverse", "utf8");
const match = env.match(/^MAINNET_RPC_URL=(.+)$/m);
if (!match) throw Error("Missing RPC configuration");

const url = JSON.parse(match[1]);
const provider = new JsonRpcProvider(url);

const addresses = {
  attackContract: "0xeA0c959BBb7476DDD6cD4204bDee82b790AA1562",
  preparationSender: "0x8B4C1083cd6Aef062298E1Fa900df9832c8351b3",
  borrowingSender: "0x117C0391B3483E32AA665b5ecb2Cc539669EA7E9"
};

const tokens = {
  WETH: ["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", 18],
  INV: ["0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68", 18],
  xINV: ["0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B", 18],
  DOLA: ["0x865377367054516e17014CcdED1e7d814EDC9ce4", 18],
  WBTC: ["0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", 8],
  YFI: ["0x0bc529c00C6401aEF6D220BE8C6Ea1667F6Ad93e", 18],
  USDC: ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6]
};

const beforeBlock = 14506357;
const afterBlock = 14506359;
const output = [];

console.log("\n=== HISTORICAL BALANCE RECONCILIATION ===");

for (const [label, address] of Object.entries(addresses)) {
  console.log("\nADDRESS:", label);

  const assets = {};

  const nativeBefore = await provider.getBalance(address, beforeBlock);
  const nativeAfter = await provider.getBalance(address, afterBlock);

  assets.ETH = {
    before: formatUnits(nativeBefore, 18),
    after: formatUnits(nativeAfter, 18),
    change: formatUnits(nativeAfter - nativeBefore, 18)
  };

  for (const [symbol, [tokenAddress, decimals]] of Object.entries(tokens)) {
    const token = new Contract(
      tokenAddress,
      ["function balanceOf(address) view returns (uint256)"],
      provider
    );

    const a = await token.balanceOf(address, {
      blockTag: beforeBlock
    });

    const b = await token.balanceOf(address, {
      blockTag: afterBlock
    });

    assets[symbol] = {
      before: formatUnits(a, decimals),
      after: formatUnits(b, decimals),
      change: formatUnits(b - a, decimals)
    };
  }

  for (const [symbol, values] of Object.entries(assets)) {
    if (BigInt(values.change.replace(".", "")) !== 0n) {
      console.log(
        symbol.padEnd(5),
        "CHANGE:",
        values.change
      );
    }
  }

  output.push({ label, address, assets });
}

writeFileSync(
  "results/real-world/attacker_balance_changes.json",
  JSON.stringify({
    beforeBlock,
    afterBlock,
    addresses: output,
    limitations: [
      "Only three identified addresses are included",
      "Ownership or coordination between addresses is not proven",
      "End-of-block balances are not transaction-level profit",
      "Borrowing liabilities and pledged collateral must be valued separately",
      "Unobserved wallets and off-chain activity are excluded"
    ]
  }, null, 2)
);

console.log("\nSaved attacker_balance_changes.json");
console.log("Balance reconciliation completed.");
