// Attack experiments (A-D, median 1 vs 2 markets) and a replay of the attack demos.
// npx hardhat run scripts/securityExperiments.ts, then python analysis/security_report.py
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { network } from "hardhat";

const connection = await network.create("hardhatMainnet");
const { ethers, networkHelpers: nh } = connection;

// Mine unscheduled transactions at latest + 1 s instead of wall-clock time, so reruns match.
{
    const provider = connection.provider as any;
    const request = provider.request.bind(provider);
    let pinned = false;
    provider.request = async (args: { method: string; params?: unknown[] }) => {
        if (args.method === "evm_setNextBlockTimestamp" || args.method === "evm_increaseTime") pinned = true;
        if (args.method === "evm_revert") pinned = false;
        if (args.method === "eth_sendTransaction" || args.method === "eth_sendRawTransaction" || (args.method === "evm_mine" && !args.params?.length) || args.method === "hardhat_mine") {
            if (!pinned) {
                const block = await request({ method: "eth_getBlockByNumber", params: ["latest", false] });
                await request({ method: "evm_setNextBlockTimestamp", params: [Number(BigInt(block.timestamp)) + 1] });
            }
            pinned = false;
        }
        return request(args);
    };
}
const U = 10n ** 18n;
const S = JSON.parse(await readFile("experiments/config.json", "utf8"));
const quick = process.env.SECURITY_QUICK === "1";
const inputPaths = ["contracts/MockERC20.sol", "contracts/SimpleAMM.sol", "contracts/TwapOracle.sol", "contracts/OracleAdapter.sol",
    "contracts/ThreeMarketMedianOracle.sol", "contracts/LendingProtocol.sol", "contracts/SpotPriceOracle.sol", "contracts/MockFlashLoan.sol",
    "contracts/AttackSimulation.sol", "contracts/ExperimentAttacker.sol", "contracts/interfaces/IPriceOracle.sol",
    "scripts/securityExperiments.ts", "experiments/config.json", "hardhat.config.ts", "package-lock.json"];
const hashes: Record<string, string> = {};
for (const p of inputPaths) hashes[p] = createHash("sha256").update(await readFile(p)).digest("hex");
assert.equal((await ethers.provider.getNetwork()).chainId, 31337n);

const e = (v: string | number) => ethers.parseEther(String(v));
const COLLATERAL = e(S.collateralCOL);
const REFERENCE_LIMIT = COLLATERAL * e(S.referencePrice) / U * BigInt(S.ltvBps) / 10_000n;
const COLLATERAL_VALUE = COLLATERAL * e(S.referencePrice) / U;
const ORACLES = ["spot", "twap", "median"] as const;

function decodeReason(contract: any, error: unknown): string {
    const data = (error as any)?.data ?? (error as any)?.error?.data;
    if (typeof data === "string") {
        try { const d = contract.interface.parseError(data); if (d?.name === "Error") return String(d.args[0]); } catch { /* fallthrough */ }
    }
    const m = String((error as any)?.message ?? error).match(/reverted with reason string '([^']+)'/);
    if (m) return m[1];
    throw error;
}

// deployment shared by both parts
async function deploy(depth: number, window: number, threshold: number, maxAge: number, attackerKind: "experiment" | "demo") {
    const [owner, manipulator] = await ethers.getSigners();
    const col = await ethers.deployContract("MockERC20", ["Collateral Token", "COL"]);
    const usd = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);
    const pools = [], twaps = [];
    for (let i = 0; i < 3; i++) {
        const pool = await ethers.deployContract("SimpleAMM", [col, usd, S.ammFeeBps]);
        const x = e(depth);
        await (await col.mint(owner.address, x)).wait();
        await (await usd.mint(owner.address, x)).wait();
        await (await col.approve(pool, x)).wait();
        await (await usd.approve(pool, x)).wait();
        await (await pool.addLiquidity(x, x)).wait();
        await (await usd.connect(manipulator).approve(pool, ethers.MaxUint256)).wait();
        await (await col.connect(manipulator).approve(pool, ethers.MaxUint256)).wait();
        pools.push(pool);
        twaps.push(await ethers.deployContract("TwapOracle", [pool, window]));
    }
    const oracles = {
        spot: await ethers.deployContract("SpotPriceOracle", [pools[0]]),
        twap: await ethers.deployContract("OracleAdapter", [twaps[0], maxAge, threshold]),
        median: await ethers.deployContract("ThreeMarketMedianOracle", [await Promise.all(twaps.map(t => t.getAddress())), maxAge, threshold]),
    };
    const flash = await ethers.deployContract("MockFlashLoan", [usd, S.attacks.flashFeeBps]);
    await (await usd.mint(flash, e(S.attacks.flashLiquidityMUSDC))).wait();
    const lenders: Record<string, any> = {}, attackers: Record<string, any> = {};
    for (const name of ORACLES) {
        const lender = await ethers.deployContract("LendingProtocol", [col, usd, oracles[name]]);
        await (await usd.mint(lender, e(S.lendingLiquidityMUSDC))).wait();
        const attacker = attackerKind === "experiment"
            ? await ethers.deployContract("ExperimentAttacker", [flash, lender])
            : await ethers.deployContract("AttackSimulation", [flash, pools[0], lender]);
        await (await col.mint(owner.address, COLLATERAL)).wait();
        await (await col.approve(attacker, COLLATERAL)).wait();
        await (await attacker.depositCollateral(COLLATERAL)).wait();
        await (await usd.mint(attacker, e(S.attacks.attackerBufferMUSDC))).wait();
        lenders[name] = lender; attackers[name] = attacker;
    }
    return { owner, manipulator, col, usd, pools, twaps, oracles, flash, lenders, attackers };
}
type Fixture = Awaited<ReturnType<typeof deploy>>;

async function observeAll(f: Fixture, time: number) {
    for (let i = 0; i < 3; i++) {
        await nh.time.setNextBlockTimestamp(time + i);
        await (await f.pools[i].recordObservation()).wait();
    }
}

async function quotes(f: Fixture) {
    const q = [];
    for (let i = 0; i < 3; i++) {
        const [twap, start, end] = await f.twaps[i].getTwap();
        q.push({ spot: (await f.pools[i].getSpotPrice()).toString(), twap: twap.toString(), start: Number(start), end: Number(end) });
    }
    const prices: Record<string, string | null> = {}, reasons: Record<string, string> = {};
    for (const name of ORACLES) {
        try { prices[name] = (await f.oracles[name].getPrice()).toString(); reasons[name] = "accepted"; }
        catch (err) { prices[name] = null; reasons[name] = decodeReason(f.oracles[name], err); }
    }
    return { markets: q, oraclePrice: prices, oracleStatus: reasons };
}

// A-D grid, keeper updates every 12 s
const configurations: [number, number][] = [
    ...S.windowSeconds.map((w: number) => [w, S.baseline.thresholdBps]),
    ...S.thresholdBps.filter((t: number) => t !== S.baseline.thresholdBps).map((t: number) => [S.baseline.windowSeconds, t]),
];
const depths: number[] = quick ? [S.poolDepths[0]] : S.poolDepths;
const prefunds: number[] = quick ? [0, 50000] : S.attacks.prefundPerMarketMUSDC;
const durations: number[] = quick ? [10] : S.attacks.durationBlocks;
const flashes: number[] = quick ? [0, 1000, 50000] : S.attacks.flashMUSDC;
const grid: any[] = [];
const T0 = 2_000_000_000;

for (const depth of depths) for (const [window, threshold] of (quick ? configurations.slice(1, 2) : configurations)) {
    const outer = await nh.takeSnapshot();
    try {
        await nh.time.setNextBlockTimestamp(T0);
        const f = await deploy(depth, window, threshold, S.maxAgeSeconds, "experiment");
        const warm = (await nh.time.latest()) + 12;
        for (let t = 0; t <= window + 24; t += 12) await observeAll(f, warm + t);
        const start = warm + window + 36;
        const base = await nh.takeSnapshot();
        for (const markets of S.attacks.manipulatedMarkets as number[]) for (const prefund of prefunds) for (const blocks of (prefund === 0 ? [0] : durations)) {
            await base.restore();
            const acquired: bigint[] = [];
            if (prefund > 0) await (await f.usd.mint(f.manipulator.address, e(prefund) * BigInt(markets))).wait();
            for (let j = 0; j < markets && prefund > 0; j++) {
                const before = await f.col.balanceOf(f.manipulator.address);
                await nh.time.setNextBlockTimestamp(start + j);
                await (await f.pools[j].connect(f.manipulator).swap(f.usd, e(prefund), 0n)).wait();
                acquired.push((await f.col.balanceOf(f.manipulator.address)) - before);
            }
            for (let k = 0; k <= blocks; k++) await observeAll(f, start + 12 * k + 2);
            const attackTime = start + 12 * blocks + 6;
            await nh.time.increaseTo(attackTime - 1);
            const preAttack = await quotes(f);
            const state = await nh.takeSnapshot();
            for (const flash of flashes) for (const oracle of ORACLES) {
                await state.restore();
                const attacker = f.attackers[oracle], lender = f.lenders[oracle];
                const amms = flash === 0 ? [] : (markets === 1 ? [f.pools[0]] : [f.pools[0], f.pools[1]]);
                const amounts = amms.map(() => e(flash) / BigInt(amms.length));
                const balanceBefore = await f.usd.balanceOf(attacker);
                await nh.time.setNextBlockTimestamp(attackTime);
                const receipt = await (await attacker.attack(amms, amounts)).wait();
                assert(receipt && receipt.status === 1);
                const event = receipt.logs.map((l: any) => { try { return attacker.interface.parseLog(l); } catch { return null; } })
                    .find((x: any) => x?.name === "AttackResult");
                assert(event, "missing AttackResult");
                const debt: bigint = await lender.debts(attacker);
                assert.equal(debt, event.args.borrowed);
                const balanceAfter = await f.usd.balanceOf(attacker);
                const flashLegCost = balanceBefore + debt - balanceAfter;
                let prefundCost = 0n;
                for (let j = 0; j < acquired.length; j++) {
                    const usdBefore = await f.usd.balanceOf(f.manipulator.address);
                    await nh.time.setNextBlockTimestamp(attackTime + 2 + j);
                    await (await f.pools[j].connect(f.manipulator).swap(f.col, acquired[j], 0n)).wait();
                    prefundCost += e(prefund) - ((await f.usd.balanceOf(f.manipulator.address)) - usdBefore);
                }
                const cost = flashLegCost + prefundCost;
                grid.push({
                    depth, window, threshold, markets, prefundPerMarket: prefund, blocks, holdSeconds: 12 * blocks, flash, oracle,
                    capital: (e(prefund) * BigInt(acquired.length) + e(flash)).toString(),
                    accepted: event.args.accepted, reason: event.args.reason, oraclePriceAtBorrow: event.args.oraclePrice.toString(),
                    debt: debt.toString(), excessDebt: (debt > REFERENCE_LIMIT ? debt - REFERENCE_LIMIT : 0n).toString(),
                    badDebtIfDefault: (debt > COLLATERAL_VALUE ? debt - COLLATERAL_VALUE : 0n).toString(),
                    flashFee: event.args.flashFee.toString(), flashLegCost: flashLegCost.toString(), prefundCost: prefundCost.toString(),
                    manipulationCost: cost.toString(), gas: receipt.gasUsed.toString(),
                    preAttack: oracle === "spot" && flash === flashes[0] ? preAttack : undefined,
                });
            }
        }
    } finally { await outer.restore(); }
    console.log(`grid depth=${depth} window=${window} threshold=${threshold}: ${grid.length} attacks so far`);
}

// demo replay: same setup as the demo tests (sparse observations, fixed borrow)
const demoReplay: any[] = [];
async function demoCase(id: string, demo: string, o: { maxAge: number; threshold: number; capital: number; blocks: number;
    markets: number[]; flash: number; borrow: number; oracles: readonly string[] }) {
    const outer = await nh.takeSnapshot();
    try {
        await nh.time.setNextBlockTimestamp(T0);
        const f = await deploy(100000, 120, o.threshold, o.maxAge, "demo");
        let now = await nh.time.latest();
        for (let i = 0; i < 3; i++) { await nh.time.setNextBlockTimestamp(++now); await (await f.pools[i].recordObservation()).wait(); }
        now += 120;
        for (let i = 0; i < 3; i++) { await nh.time.setNextBlockTimestamp(++now); await (await f.pools[i].recordObservation()).wait(); }
        for (const j of o.capital > 0 ? o.markets : []) {
            await (await f.usd.mint(f.manipulator.address, e(o.capital))).wait();
            now = await nh.time.latest();
            await nh.time.setNextBlockTimestamp(++now);
            await (await f.pools[j].connect(f.manipulator).swap(f.usd, e(o.capital), 0n)).wait();
        }
        if (o.capital > 0) {
            now += 12 * o.blocks;
            for (let i = 0; i < 3; i++) { await nh.time.setNextBlockTimestamp(++now); await (await f.pools[i].recordObservation()).wait(); }
        }
        const pre = await quotes(f);
        const state = await nh.takeSnapshot();
        for (const oracle of o.oracles) {
            await state.restore();
            const attacker = f.attackers[oracle], lender = f.lenders[oracle];
            let outcome = "success", gas: string | null = null;
            await nh.time.setNextBlockTimestamp(now + 2);
            try { const r = await (await attacker.executeAttack(e(o.flash), e(o.borrow))).wait(); gas = r.gasUsed.toString(); }
            catch (err) { outcome = decodeReason(lender, err); }
            const debt: bigint = await lender.debts(attacker);
            demoReplay.push({ id, demo, oracle, ...o, oracles: undefined, outcome, gas, debt: debt.toString(),
                excessDebt: (debt > REFERENCE_LIMIT ? debt - REFERENCE_LIMIT : 0n).toString(), preAttack: pre });
        }
    } finally { await outer.restore(); }
}
const both = ["spot", "twap"] as const;
await demoCase("atomic", "Demo I/II: single-transaction flash loan (AttackSimulation)", { maxAge: 240, threshold: 1000, capital: 0, blocks: 0, markets: [0], flash: 50000, borrow: 1000, oracles: both });
if (!quick) for (const capital of [10000, 50000, 100000]) for (const blocks of [1, 5, 10]) for (const threshold of [500, 1000, 2000])
    await demoCase(`multiblock-${capital}-${blocks}-${threshold}`, "Demo III: prefunded multi-block + 50k flash (ProtectedMultiBlock grid)",
        { maxAge: 240, threshold, capital, blocks, markets: [0], flash: 50000, borrow: 1000, oracles: both });
for (const [id, capital, blocks, flash, borrow] of [["boundary-10k-10b-small", 10000, 10, 1000, 800], ["boundary-50k-10b-small", 50000, 10, 1000, 1000],
    ["boundary-10k-5b-small", 10000, 5, 1000, 800], ["boundary-50k-10b-large", 50000, 10, 50000, 1000]] as const)
    await demoCase(id, "Demo III: TWAP boundary (ProtectedAttackBoundary; 5% threshold)", { maxAge: 240, threshold: 500, capital, blocks, markets: [0], flash, borrow, oracles: both });
await demoCase("median-one-market", "Median demo: one of three markets manipulated (ThreeMarketDefenseDemo)", { maxAge: 30, threshold: 500, capital: 50000, blocks: 10, markets: [0], flash: 1000, borrow: 1000, oracles: ORACLES });
await demoCase("median-two-markets", "Median demo: two of three markets manipulated (ThreeMarketDefenseDemo)", { maxAge: 30, threshold: 500, capital: 50000, blocks: 10, markets: [0, 1], flash: 1000, borrow: 1000, oracles: ORACLES });

// save
for (const [p, h] of Object.entries(hashes)) assert.equal(createHash("sha256").update(await readFile(p)).digest("hex"), h, `${p} changed during run`);
const out = quick ? "results/security/quick" : "results/security";
await mkdir(out, { recursive: true });
const json = JSON.stringify({ schema: 1, settings: S, quick, referenceLimit: REFERENCE_LIMIT.toString(), collateralValue: COLLATERAL_VALUE.toString(), hashes, grid, demoReplay });
await writeFile(`${out}/measurements.json.gz`, gzipSync(json, { level: 9 }));
console.log(`${grid.length} grid attacks, ${demoReplay.length} demo replay attacks -> ${out}/measurements.json.gz`);
await connection.close();
