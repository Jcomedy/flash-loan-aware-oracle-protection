import { network } from "hardhat";
import { readFileSync, writeFileSync } from "node:fs";

const { ethers, networkHelpers } = await network.create();
const provider = ethers.provider;

const CONTROLLER = "0x4dCf7407AE5C07f8681e1659f626E114A7667339";
const ORIGINAL_ORACLE = "0xE8929AFd47064EfD36A7fB51dA3F8C5eb40c4cb4";
const XINV = "0x1637e4e9941D55703a7A5E7807d6aDA3f7DCD61B";
const KEEP3R = "0x39b1df026010b5aea781f90542ee19e900f2db15";
const ETH_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
const INV = "0x41D5D79431A913C4aE7d69a668ecdfE5fF9DFB68";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

const CORRECTION =
  "0x7a7ebe24dcccef3caefc6c5f1c0e3584f4fe06bef9b3e5a59cde94f9d1f2725d";
const BORROW =
  "0x600373f67521324c8068cfd025f121a0843d57ec813411661b07edc5ff781842";

const block = await provider.getBlock("latest");
const chain = await provider.getNetwork();

if (chain.chainId !== 31337n || block?.number !== 14506358) {
    throw new Error("Incorrect historical fork");
}

const archive = new ethers.JsonRpcProvider(
    process.env.MAINNET_RPC_URL
);

const correction = await archive.getTransaction(CORRECTION);
const borrowing = await archive.getTransaction(BORROW);
const historicalBlock = await archive.getBlock(14506359);

if (!correction || !borrowing || !historicalBlock) {
    throw new Error("Missing historical transaction");
}

const confirmedBorrowing = borrowing;

console.log("\n=== REAL INVERSE LENDING DEFENSE ===");

// Reproduce the historical competing trade.
await networkHelpers.impersonateAccount(correction.from);
await networkHelpers.setBalance(
    correction.from, ethers.parseEther("10")
);

await networkHelpers.time.setNextBlockTimestamp(
    historicalBlock.timestamp
);

const correctingSigner = await ethers.getSigner(correction.from);

const correctionReceipt = await (
    await correctingSigner.sendTransaction({
        to: correction.to,
        data: correction.data,
        value: correction.value,
        gasLimit: correction.gasLimit
    })
).wait();

if (correctionReceipt?.status !== 1) {
    throw new Error("Historical correction failed");
}

console.log("Historical competing trade: REPLAYED");

// Prepare the actual historical borrower.
await networkHelpers.impersonateAccount(confirmedBorrowing.from);
await networkHelpers.setBalance(
    confirmedBorrowing.from, ethers.parseEther("10")
);

const borrower = await ethers.getSigner(confirmedBorrowing.from);

const controller = new ethers.Contract(
    CONTROLLER,
    [
        "function admin() view returns (address)",
        "function oracle() view returns (address)",
        "function _setPriceOracle(address) returns (uint256)"
    ],
    provider
);

if ((await controller.oracle()).toLowerCase() !==
    ORIGINAL_ORACLE.toLowerCase()) {
    throw new Error("Unexpected original oracle");
}

const snapshot = await networkHelpers.takeSnapshot();

const borrowEvent = new ethers.Interface([
    "event Borrow(address borrower,uint256 borrowAmount,uint256 accountBorrows,uint256 totalBorrows)"
]);

const markets = new Set([
    "0x7Fcb7DAC61eE35b3D4a51117A7c58D53f0a8a670",
    "0x697b4acAa24430F254224eB794d2a85ba1Fa1FB8",
    "0x17786f3813E6bA35343211bd8Fe18EC4de14F28b",
    "0xde2af899040536884e062D3a334F2d36F34b4a4"
].map(x => x.toLowerCase()));

async function replayBorrow() {
    const transaction = await borrower.sendTransaction({
        to: confirmedBorrowing.to,
        data: confirmedBorrowing.data,
        value: confirmedBorrowing.value,
        gasLimit: confirmedBorrowing.gasLimit
    });

    const receipt = await transaction.wait();

    if (!receipt || receipt.status !== 1) {
        throw new Error("Borrowing transaction reverted");
    }

    const events = [];

    for (const log of receipt.logs) {
        if (!markets.has(log.address.toLowerCase())) continue;

        try {
            const event = borrowEvent.parseLog(log);
            if (event?.name === "Borrow") {
                events.push({
                    market: log.address,
                    amount: event.args.borrowAmount.toString()
                });
            }
        } catch {}
    }

    return { receipt, events };
}

// A: Original protocol.
let baselineSucceeded = false;
let baselineEvents: any[] = [];

try {
    const baseline = await replayBorrow();
    baselineEvents = baseline.events;
    baselineSucceeded = baselineEvents.length > 0;

    console.log(
        "Original borrowing:",
        baselineSucceeded ? "SUCCEEDED" : "NO BORROW EVENTS"
    );
    console.log("Lending markets borrowed from:", baselineEvents.length);

} catch (error: any) {
    console.log(
        "Original borrowing replay failed:",
        String(error.shortMessage ?? error.message ?? error).slice(0,250)
    );
}

// Restore identical state before the test.
await snapshot.restore();

// B: Install hypothetical defense into real Comptroller.
const Guard = await ethers.getContractFactory("HistoricalOracleGuard");

const guard = await Guard.deploy(
    ORIGINAL_ORACLE,
    XINV,
    KEEP3R,
    ETH_FEED,
    INV,
    WETH,
    1000
);

await guard.waitForDeployment();

const admin = await controller.admin();
await networkHelpers.impersonateAccount(admin);
await networkHelpers.setBalance(admin, ethers.parseEther("10"));

const adminSigner = await ethers.getSigner(admin);

const controllerAsAdmin = controller.connect(adminSigner) as any;

const status = await controllerAsAdmin._setPriceOracle.staticCall(
    await guard.getAddress()
);

if (status !== 0n) {
    throw new Error("Real Comptroller rejected oracle change");
}

await (
    await controllerAsAdmin._setPriceOracle(await guard.getAddress())
).wait();

const installedOracle = await controller.oracle();

if (installedOracle.toLowerCase() !==
    (await guard.getAddress()).toLowerCase()) {
    throw new Error("Guard not installed");
}

console.log("Defensive oracle installed: YES");

let directGuardRejected = false;

try {
    await guard.getUnderlyingPrice(XINV);
} catch (error: any) {
    const message = String(error.shortMessage ?? error.message ?? error);
    directGuardRejected = message.includes("ORACLE_DEVIATION");
}

console.log(
    "Inflated xINV price rejected:",
    directGuardRejected ? "YES" : "NO"
);

if (!directGuardRejected) {
    throw new Error("Price guard did not detect manipulation");
}

let protectedSucceeded = false;
let protectedReason = "";

try {
    await replayBorrow();
    protectedSucceeded = true;
} catch (error: any) {
    protectedReason = String(
        error.shortMessage ?? error.reason ?? error.message ?? error
    ).slice(0, 350);
}

console.log(
    "Protected borrowing:",
    protectedSucceeded ? "SUCCEEDED" : "REJECTED"
);

const result = {
    forkBlock: 14506358,
    historicalBorrowTx: BORROW,
    originalBorrowingSucceeded: baselineSucceeded,
    originalBorrowEvents: baselineEvents,
    defensiveOracleInstalled: true,
    directPriceGuardRejected: directGuardRejected,
    protectedBorrowingSucceeded: protectedSucceeded,
    protectedFailure: protectedReason,
    caveat: "Hypothetical authorized oracle replacement on a local mainnet fork"
};

writeFileSync(
    "results/real-world/real_lending_defense.json",
    JSON.stringify(result, null, 2)
);

console.log("\n=== SUMMARY ===");
console.log("Baseline borrow success:", baselineSucceeded);
console.log("Protected borrow rejected:", !protectedSucceeded);
console.log("Saved real_lending_defense.json");

if (!baselineSucceeded || protectedSucceeded ||
    !protectedReason.includes("ORACLE_DEVIATION")) {
    throw new Error(
        "Comparison not conclusive: inspect replay results"
    );
}

console.log("REAL LENDING DEFENSE COMPARISON: PASSED");
