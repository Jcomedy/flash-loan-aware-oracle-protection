import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { network } from "hardhat";

const connection = await network.create("hardhatMainnet");
const { ethers, networkHelpers: nh } = connection;
const unit = ethers.parseEther("1");
const settings = JSON.parse(await readFile("experiments/config.json", "utf8"));
const inputPaths = ["contracts/MockERC20.sol", "contracts/SimpleAMM.sol", "contracts/TwapOracle.sol", "contracts/OracleAdapter.sol",
    "contracts/ThreeMarketMedianOracle.sol", "contracts/LendingProtocol.sol", "contracts/SpotPriceOracle.sol", "contracts/interfaces/IPriceOracle.sol",
    "scripts/compareOracles.ts", "experiments/config.json", "hardhat.config.ts", "package-lock.json"];
const hashes: Record<string, string> = {};
for (const path of inputPaths) hashes[path] = createHash("sha256").update(await readFile(path)).digest("hex");
assert.equal((await ethers.provider.getNetwork()).chainId, 31337n);

async function setup(depth: number, window: number, threshold: number) {
    const [owner, borrower, trader] = await ethers.getSigners();
    const col = await ethers.deployContract("MockERC20", ["Collateral", "COL"]);
    const usd = await ethers.deployContract("MockERC20", ["Mock USD", "mUSD"]);
    const pools = [], twaps = [];
    for (let i = 0; i < 3; i++) {
        const pool = await ethers.deployContract("SimpleAMM", [col, usd, settings.ammFeeBps]);
        const x = ethers.parseEther(String(depth));
        const y = x;
        for (const [token, amount] of [[col, x], [usd, y]] as const) {
            await (await token.mint(owner.address, amount)).wait();
            await (await token.approve(pool, amount)).wait();
            await (await token.mint(trader.address, amount * 2n)).wait();
            await (await token.connect(trader).approve(pool, ethers.MaxUint256)).wait();
        }
        await (await pool.addLiquidity(x, y)).wait();
        pools.push(pool);
        twaps.push(await ethers.deployContract("TwapOracle", [pool, window]));
    }
    const spot = await ethers.deployContract("SpotPriceOracle", [pools[0]]);
    const guarded = await ethers.deployContract("OracleAdapter", [twaps[0], settings.maxAgeSeconds, threshold]);
    const median = await ethers.deployContract("ThreeMarketMedianOracle", [await Promise.all(twaps.map(t => t.getAddress())), settings.maxAgeSeconds, threshold]);
    const collateral = ethers.parseEther(settings.collateralCOL);
    await (await col.mint(borrower.address, 3n * collateral)).wait();
    const lenders = [];
    for (const [name, oracle] of [["spot", spot], ["twap", guarded], ["median", median]] as const) {
        const lender = await ethers.deployContract("LendingProtocol", [col, usd, oracle]);
        await (await usd.mint(lender, ethers.parseEther(settings.lendingLiquidityMUSDC))).wait();
        await (await col.connect(borrower).approve(lender, collateral)).wait();
        await (await lender.connect(borrower).depositCollateral(collateral)).wait();
        assert.equal(await lender.debts(borrower.address), 0n);
        assert.equal(await lender.availableLiquidity(), ethers.parseEther(settings.lendingLiquidityMUSDC));
        lenders.push({ name, lender: lender.connect(borrower) });
    }
    return { col, usd, pools, twaps, lenders, borrower, trader, collateral };
}

const configurations = [
    ...settings.windowSeconds.map((w: number) => [w, settings.baseline.thresholdBps]),
    ...settings.thresholdBps.filter((t: number) => t !== settings.baseline.thresholdBps).map((t: number) => [settings.baseline.windowSeconds, t]),
];
const scenarios = ["stable", "rise", "fall", "regular_trading", "all_updates_paused", "one_source_paused", "fixed_purchase"];
const cases = settings.poolDepths.flatMap((depth: number) => configurations.flatMap(([window, threshold]: number[]) => scenarios.map(scenario => ({ depth, window, threshold, scenario }))));
const runs = [];
try {
    for (const c of cases) {
        const snapshot = await nh.takeSnapshot();
        try {
            await nh.time.setNextBlockTimestamp(2_000_000_000);
            const f = await setup(c.depth, c.window, c.threshold);
            const warm = (await nh.time.latest()) + 12;
            const start = warm + c.window + 12;
            const paths = await Promise.all(f.pools.map(async p => [{ timestamp: 0, price: await p.getSpotPrice() }]));
            const updates: { pool: number; timestamp: number; gas: string }[] = [];
            async function observe(i: number, time: number) {
                await nh.time.setNextBlockTimestamp(time);
                const receipt = await (await f.pools[i].recordObservation()).wait();
                assert(receipt);
                updates.push({ pool: i, timestamp: time, gas: receipt.gasUsed.toString() });
            }
            async function trade(i: number, time: number, buying: boolean, amount: bigint) {
                const token = buying ? f.usd : f.col;
                const out = await f.pools[i].getAmountOut(token, amount);
                await nh.time.setNextBlockTimestamp(time);
                await (await f.pools[i].connect(f.trader).swap(token, amount, out)).wait();
                paths[i].push({ timestamp: time, price: await f.pools[i].getSpotPrice() });
            }
            for (let elapsed = 0; elapsed <= c.window; elapsed += 12) {
                for (let i = 0; i < 3; i++) await observe(i, warm + elapsed + i);
            }
            const horizon = 240;
            const samples = [];
            for (let elapsed = 0; elapsed <= horizon; elapsed += 12) {
                const time = start + elapsed;
                if (elapsed === 0 && ["rise", "fall"].includes(c.scenario)) {
                    for (let i = 0; i < 3; i++) await trade(i, time + i, c.scenario === "rise", ethers.parseEther(String(c.depth / 10)));
                } else if (elapsed === 0 && c.scenario === "fixed_purchase") {
                    await trade(0, time, true, ethers.parseEther("10000"));
                } else if (c.scenario === "regular_trading" && elapsed > 0 && elapsed <= 120 && elapsed % 24 === 0) {
                    await trade(0, time, (elapsed / 24) % 2 === 1, ethers.parseEther("1000"));
                }
                for (let i = 0; i < 3; i++) {
                    const paused = elapsed < 48 && (c.scenario === "all_updates_paused" || c.scenario === "one_source_paused" && i === 2);
                    if (!paused) await observe(i, time + 3 + i);
                }
                if (await nh.time.latest() < time + 5) await nh.time.increaseTo(time + 5);
                const reference = ethers.parseEther(c.scenario === "rise" ? "1.2" : c.scenario === "fall" ? ".83" : "1");
                const borrow = ethers.parseEther(settings.ordinary.borrowMUSDC);
                const referenceLimit = f.collateral * reference / unit * 7000n / 10000n;
                assert(borrow <= referenceLimit, "Borrow must be eligible at the supplied reference");
                const quotes = [];
                for (let i = 0; i < 3; i++) {
                    const [twap, left, right] = await f.twaps[i].getTwap();
                    let integral = 0n;
                    paths[i].forEach((p, j) => {
                        const a = Math.max(Number(left), p.timestamp), b = Math.min(Number(right), paths[i][j + 1]?.timestamp ?? Number(right));
                        if (b > a) integral += p.price * BigInt(b - a);
                    });
                    assert.equal(twap, integral / (right - left));
                    quotes.push({ spot: (await f.pools[i].getSpotPrice()).toString(), twap: twap.toString(), start: Number(left), end: Number(right), age: time + 5 - Number(right) });
                }
                const decisions = [];
                for (const { name, lender } of f.lenders) {
                    let outcome = "accepted", price: string | null = null;
                    try { price = (await lender.getOraclePrice()).toString(); await lender.borrow.staticCall(borrow); }
                    catch (error) {
                        if (!(error instanceof Error) || !("data" in error) || typeof error.data !== "string") throw error;
                        const decoded = lender.interface.parseError(error.data);
                        if (decoded?.name !== "Error") throw error;
                        outcome = String(decoded.args[0]);
                        assert(["Stale observation", "Price deviation is too big", "Stale market observation", "No agreeing market pair"].includes(outcome), outcome);
                    }
                    assert.equal(await lender.debts(f.borrower.address), 0n);
                    decisions.push({ oracle: name, outcome, price });
                }
                samples.push({ elapsed, timestamp: time + 5, reference: reference.toString(), referenceLimit: referenceLimit.toString(),
                    quotes, decisions });
            }
            const receipts = [];
            for (const { name, lender } of f.lenders) {
                const before = await nh.takeSnapshot();
                try {
                    const amount = ethers.parseEther(settings.ordinary.borrowMUSDC);
                    await nh.time.setNextBlockTimestamp(start + horizon + 6);
                    const wallet = await f.usd.balanceOf(f.borrower.address);
                    const receipt = await (await lender.borrow(amount)).wait();
                    assert(receipt);
                    const debt = await lender.debts(f.borrower.address);
                    assert.equal(debt, amount);
                    assert.equal(await f.usd.balanceOf(f.borrower.address), wallet + amount);
                    const referenceLimit = BigInt(samples[samples.length - 1].referenceLimit);
                    const ordinaryExcessDebt = debt > referenceLimit ? debt - referenceLimit : 0n;
                    receipts.push({ oracle: name, gas: receipt.gasUsed.toString(), tx: receipt.hash, debt: debt.toString(), ordinaryExcessDebt: ordinaryExcessDebt.toString() });
                } finally { await before.restore(); }
            }
            runs.push({ ...c, samples, receipts, updates });
        } finally { await snapshot.restore(); }
    }
    for (const [path, hash] of Object.entries(hashes)) assert.equal(createHash("sha256").update(await readFile(path)).digest("hex"), hash);
    await mkdir("results/final", { recursive: true });
    await writeFile("results/final/measurements.json.gz", gzipSync(JSON.stringify({ schema: 1, settings, hashes,
        runs }, null, 2) + "\n", { level: 9 }));
    console.log(`${runs.length} runs; ${runs.reduce((n, r) => n + r.samples.length, 0)} three-way sample points; ${runs.length * 3} loan receipts`);
} finally { await connection.close(); }
