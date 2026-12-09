import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.connect();

describe("Oracle protection", function () {
    const UNIT = 10n ** 18n;
    const RESERVE = 100_000n * UNIT;
    const TRADE_AMOUNT = 100n * UNIT;
    const WINDOW = 120;
    const MAX_AGE = 24;
    const DEFAULT_DEVIATION_BPS = 1_000n; // 10%

    async function deployFixture(maxDeviationBps = DEFAULT_DEVIATION_BPS) {
        const [owner] = await ethers.getSigners();

        const collateral = await ethers.deployContract("MockERC20", [
            "Collateral Token", "COL",
        ]);

        const usdc = await ethers.deployContract("MockERC20", [
            "Mock USDC", "mUSDC",
        ]);

        await collateral.waitForDeployment();
        await usdc.waitForDeployment();

        const collateralAddress = await collateral.getAddress();
        const amm = await ethers.deployContract("SimpleAMM", [
            collateralAddress, await usdc.getAddress(), 30n,
        ]);
        await amm.waitForDeployment();
        const ammAddress = await amm.getAddress();

        // Equal reserves give a starting price of 1 mUSDC per COL. Fund and approve one extra COL trade before scheduling timestamps.
        await (await collateral.mint(owner.address, RESERVE + TRADE_AMOUNT)).wait();
        await (await usdc.mint(owner.address, RESERVE)).wait();
        await (await collateral.approve(ammAddress, RESERVE + TRADE_AMOUNT)).wait();
        await (await usdc.approve(ammAddress, RESERVE)).wait();
        await (await amm.addLiquidity(RESERVE, RESERVE)).wait();

        const twap = await ethers.deployContract("TwapOracle", [
            ammAddress, WINDOW,
        ]);
        await twap.waitForDeployment();

        const adapter = await ethers.deployContract("OracleAdapter", [
            await twap.getAddress(), MAX_AGE, maxDeviationBps,
        ]);
        await adapter.waitForDeployment();

        // Read the timestamp actually saved by the AMM.
        async function recordFirstObservation() {
            await (await amm.recordObservation()).wait();
            const [timestamp] = await amm.priceObservations(0);
            return Number(timestamp);
        }

        async function recordAt(timestamp: number) {
            await ethers.provider.send("evm_setNextBlockTimestamp", [timestamp]);
            await (await amm.recordObservation()).wait();
        }

        async function swapAt(timestamp: number) {
            const minOut = await amm.getAmountOut(collateralAddress, TRADE_AMOUNT);
            await ethers.provider.send("evm_setNextBlockTimestamp", [timestamp]);
            await (await amm.swap(collateralAddress, TRADE_AMOUNT, minOut)).wait();
        }

        return { amm, twap, adapter, recordFirstObservation, recordAt, swapAt };
    }

    it("returns the constant price across a full 120-second window", async function () {
        const { twap, adapter, recordFirstObservation, recordAt } =
            await deployFixture();

        const t0 = await recordFirstObservation();
        await recordAt(t0 + WINDOW);

        const [price, start, end] = await twap.getTwap();
        expect(start).to.equal(BigInt(t0));
        expect(end).to.equal(BigInt(t0 + WINDOW));
        expect(price).to.equal(UNIT);
        expect(await adapter.getPrice()).to.equal(UNIT);
    });

    it("weights each price by the seconds it was in effect", async function () {
        const { amm, twap, recordFirstObservation, recordAt, swapAt } =
            await deployFixture();

        const t0 = await recordFirstObservation();
        const oldPrice: bigint = await amm.getSpotPrice();

        // The old price applies for 30 seconds and the new price for 90.
        await swapAt(t0 + 30);
        const newPrice: bigint = await amm.getSpotPrice();
        expect(newPrice).to.be.lessThan(oldPrice);

        await recordAt(t0 + WINDOW);

        // Calculate the expected result independently of the AMM's accumulator.
        const expected = (oldPrice * 30n + newPrice * 90n) / 120n;
        const [price, start, end] = await twap.getTwap();

        expect(end - start).to.equal(120n);
        expect(price).to.equal(expected);
    });

    it("rejects missing history and accepts history at exactly 120 seconds", async function () {
        const { adapter, recordFirstObservation, recordAt } = await deployFixture();

        // Zero observations.
        await expect(adapter.getPrice()).to.be.revertedWith("Insufficient History");

        // One observation.
        const t0 = await recordFirstObservation();
        await expect(adapter.getPrice()).to.be.revertedWith("Insufficient History");

        // Two observations, but the measured interval is one second too short.
        await recordAt(t0 + WINDOW - 1);
        await expect(adapter.getPrice()).to.be.revertedWith("Insufficient History");

        await recordAt(t0 + WINDOW);
        expect(await adapter.getPrice()).to.equal(UNIT);
    });

    it("returns the TWAP when spot differs but stays within 10%", async function () {
        const { amm, adapter, recordFirstObservation, recordAt, swapAt } =
            await deployFixture();

        const t0 = await recordFirstObservation();
        await recordAt(t0 + WINDOW);

        // The saved window has a TWAP of 1. A later swap changes only spot.
        await swapAt(t0 + WINDOW + 1);
        const spot: bigint = await amm.getSpotPrice();
        const difference = UNIT - spot;

        expect(difference).to.be.greaterThan(0n);
        expect(difference).to.be.at.most(UNIT * DEFAULT_DEVIATION_BPS / 10_000n);
        expect(await adapter.getPrice()).to.equal(UNIT);
    });

    it("rejects excessive deviation even when the observation is fresh", async function () {
        // Zero tolerance makes any measurable price difference exceed the limit.
        const { amm, adapter, recordFirstObservation, recordAt, swapAt } =
            await deployFixture(0n);

        const t0 = await recordFirstObservation();
        await recordAt(t0 + WINDOW);
        expect(await adapter.getPrice()).to.equal(UNIT);

        // Age is only one second, so this specifically tests deviation rejection.
        await swapAt(t0 + WINDOW + 1);
        expect(await amm.getSpotPrice()).to.be.lessThan(UNIT);
        await expect(adapter.getPrice()).to.be.revertedWith("Price deviation is too big");
    });
});