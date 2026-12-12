import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { network } from "hardhat";
import { deployLendingPair } from "./deployLendingPair.js";

// This experiment always creates a private simulated chain, never a public RPC.
const connection = await network.create("hardhatMainnet");
const { ethers, networkHelpers } = connection;

async function availabilityFixture(config: {
    reservePerToken: string; lenderLiquidity: string; collateralCOL: string;
    marketBuyMUSDC: string; maxAgeSeconds: number;
}, window: number, threshold: number) {
    const [owner, borrower, trader] = await ethers.getSigners();
    const col = await ethers.deployContract("MockERC20", ["Collateral", "COL"]);
    const usdc = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);
    const amm = await ethers.deployContract("SimpleAMM", [col, usdc, 30]);
    const reserve = ethers.parseEther(config.reservePerToken);
    for (const token of [col, usdc]) {
        await (await token.mint(owner.address, reserve)).wait();
        await (await token.approve(amm, reserve)).wait();
    }
    await (await amm.addLiquidity(reserve, reserve)).wait();
    for (const user of [borrower, trader]) {
        for (const token of [col, usdc]) await (await token.mint(user.address, ethers.parseEther("10000"))).wait();
    }
    const pair = await deployLendingPair(connection, await col.getAddress(), await usdc.getAddress(), await amm.getAddress(), {
        windowSeconds: window, maxAgeSeconds: config.maxAgeSeconds, maxDeviationBps: threshold,
    });
    const collateral = ethers.parseEther(config.collateralCOL);
    const liquidity = ethers.parseEther(config.lenderLiquidity);
    const lenders = [];
    for (const [name, lender] of [["spot", pair.baselineLending], ["protected", pair.protectedLending]] as const) {
        await (await col.connect(borrower).approve(lender, collateral)).wait();
        await (await lender.connect(borrower).depositCollateral(collateral)).wait();
        assert.equal(await lender.availableLiquidity(), liquidity);
        assert.equal(await lender.collateralBalances(borrower.address), collateral);
        assert.equal(await lender.debts(borrower.address), 0n);
        assert.equal(await lender.LTV_BPS(), 7000n);
        lenders.push({ name, lender: lender.connect(borrower) });
    }
    const buy = ethers.parseEther(config.marketBuyMUSDC);
    await (await usdc.connect(trader).approve(amm, buy)).wait();
    return { amm, twap: pair.twapOracle, usdc, trader, borrower, lenders, buy };
}

const settings = JSON.parse(await readFile("experiments/settings.json", "utf8"));
const config = {
    ...settings, windowSeconds: settings.windowChoicesSeconds, baseWindowSeconds: settings.windowSeconds,
    baseThresholdBps: 1000, observationSeconds: settings.blockSeconds,
    horizonSeconds: Math.max(...settings.windowChoicesSeconds), resumeUpdatesSeconds: 4 * settings.blockSeconds,
    reservePerToken: "100000", lenderLiquidity: "500000", marketBuyMUSDC: "10000",
    newReferencePrice: ethers.formatEther(ethers.parseEther(settings.referenceMUSDCperCOL)
        * BigInt(100 + settings.priceChangePercent) / 100n),
};
const configurations = [
    ...config.windowSeconds.map((window: number) => [window, config.baseThresholdBps]),
    ...config.thresholdBps.filter((threshold: number) => threshold !== config.baseThresholdBps)
        .map((threshold: number) => [config.baseWindowSeconds, threshold]),
];
assert(config.observationSeconds > 0 && config.maxAgeSeconds >= config.observationSeconds);
assert(config.horizonSeconds >= Math.max(...config.windowSeconds));
assert(config.horizonSeconds % config.observationSeconds === 0);
assert(config.resumeUpdatesSeconds % config.observationSeconds === 0);
assert(config.windowSeconds.every((window: number) => window > 0 && window % config.observationSeconds === 0));
const borrow = ethers.parseEther(config.borrowMUSDC);
const scale = ethers.parseEther("1");
const runs = [];
const chain = await ethers.provider.getNetwork();
assert.equal(chain.chainId, 31337n);

for (const [window, threshold] of configurations) {
    const scenarios = ["stable", "repricing"];
    if (window === config.baseWindowSeconds && threshold === config.baseThresholdBps) scenarios.push("missed_updates");
    for (const scenario of scenarios) {
        const snapshot = await networkHelpers.takeSnapshot();
        try {
            await networkHelpers.time.setNextBlockTimestamp((await networkHelpers.time.latest()) + 1);
            const { amm, twap, usdc, trader, borrower, lenders, buy } = await availabilityFixture(config, window, threshold);
            const warmStart = (await networkHelpers.time.latest()) + config.observationSeconds;
            const updates: { timestamp: number; block: number; tx: string; gasUsed: string }[] = [];
            async function observe(timestamp: number) {
                await networkHelpers.time.setNextBlockTimestamp(timestamp);
                const receipt = await (await amm.recordObservation()).wait();
                assert(receipt && receipt.status === 1);
                updates.push({ timestamp, block: receipt.blockNumber, tx: receipt.hash, gasUsed: receipt.gasUsed.toString() });
            }
            for (let elapsed = 0; elapsed <= window; elapsed += config.observationSeconds) {
                await observe(warmStart + elapsed);
            }
            const changeAt = warmStart + window + config.observationSeconds;
            await networkHelpers.time.setNextBlockTimestamp(changeAt);
            if (scenario === "repricing") {
                // One ordinary purchase; no reversal or flash borrowing. Reference is supplied independently.
                const minimum = await amm.getAmountOut(usdc, buy);
                await (await amm.connect(trader).swap(usdc, buy, minimum)).wait();
            } else {
                await networkHelpers.mine();
            }
            const settledSpot = await amm.getSpotPrice();
            const reference = scenario === "repricing" ? ethers.parseEther(config.newReferencePrice) : scale;
            assert((settledSpot > reference ? settledSpot - reference : reference - settledSpot) * 100n <= reference,
                "Scenario pool price must settle within 1% of the independent reference");
            const limit = ethers.parseEther(config.collateralCOL) * reference / scale * 7000n / 10000n;
            assert(borrow > 0n && borrow <= limit, "Request must be eligible at the independent reference");
            const samples = [];
            for (let elapsed = 0; elapsed <= config.horizonSeconds; elapsed += config.observationSeconds) {
                if (elapsed > 0) {
                    if (scenario === "missed_updates" && elapsed < config.resumeUpdatesSeconds) {
                        await networkHelpers.time.increaseTo(changeAt + elapsed);
                    } else {
                        await observe(changeAt + elapsed);
                    }
                }
                const block = await ethers.provider.getBlock("latest");
                assert(block && block.timestamp === changeAt + elapsed);
                const [average, start, end] = await twap.getTwap({ blockTag: block.number });
                const newSeconds = end > BigInt(changeAt) ? end - (start > BigInt(changeAt) ? start : BigInt(changeAt)) : 0n;
                const expected = (scale * (end - start - newSeconds) + settledSpot * newSeconds) / (end - start);
                assert.equal(average, expected, "TWAP must match the time integral of the known price history");
                const outcomes: Record<string, string> = {};
                for (const { name, lender } of lenders) {
                    outcomes[name] = "accepted";
                    try {
                        await lender.borrow.staticCall(borrow, { blockTag: block.number });
                    } catch (error) {
                        if (!(error instanceof Error) || !("data" in error) || typeof error.data !== "string") throw error;
                        const reason = lender.interface.parseError(error.data);
                        if (reason?.name !== "Error") throw error;
                        outcomes[name] = String(reason.args[0]);
                        assert(["Stale observation", "Price deviation is too big"].includes(outcomes[name]),
                            `Unexpected borrowing failure: ${outcomes[name]}`);
                    }
                    assert.equal(await lender.debts(borrower.address), 0n);
                }
                assert.equal(outcomes.spot, "accepted");
                const error = average > reference ? average - reference : reference - average;
                samples.push({ elapsed, block: block.number, timestamp: block.timestamp,
                    spot: settledSpot.toString(), twap: average.toString(), reference: reference.toString(),
                    start: Number(start), end: Number(end), age: block.timestamp - Number(end),
                    withinFivePercent: error * 100n <= reference * 5n,
                    spotOutcome: outcomes.spot, protectedOutcome: outcomes.protected });
            }
            // Separate receipts demonstrate actual borrowing after recovery. Each starts with zero debt.
            const borrowReceipts = [];
            for (const { name, lender } of lenders) {
                const beforeBorrow = await networkHelpers.takeSnapshot();
                try {
                    await networkHelpers.time.setNextBlockTimestamp(changeAt + config.horizonSeconds + 1);
                    const receipt = await (await lender.borrow(borrow)).wait();
                    assert(receipt && receipt.status === 1);
                    const debt = await lender.debts(borrower.address);
                    assert.equal(debt, borrow);
                    borrowReceipts.push({ oracle: name, tx: receipt.hash, block: receipt.blockNumber,
                        timestamp: (await receipt.getBlock()).timestamp, gasUsed: receipt.gasUsed.toString(), debt: debt.toString() });
                } finally {
                    await beforeBorrow.restore();
                }
            }
            runs.push({ scenario, window, threshold, changeAt, referenceLimit: limit.toString(), samples, updates, borrowReceipts });
        } finally {
            await snapshot.restore();
        }
    }
}
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
await mkdir("results/availability", { recursive: true });
await writeFile("results/availability/measurements.json", JSON.stringify({
    schema: 1, revision: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain").length > 0,
    chainId: chain.chainId.toString(), priceScale: scale.toString(),
    decisionMode: "eth_call at recorded block; receipt loans submitted separately after recovery",
    config, runs,
}, null, 2) + "\n");
console.table(runs.map(run => ({ scenario: run.scenario, window: run.window, threshold: run.threshold,
    rejected: run.samples.filter(row => row.protectedOutcome !== "accepted").length,
    samples: run.samples.length, firstAccepted: run.samples.find(row => row.protectedOutcome === "accepted")?.elapsed,
    withinFivePercent: run.samples.find(row => row.withinFivePercent)?.elapsed,
})));
