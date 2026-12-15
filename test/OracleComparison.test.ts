import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

describe("Matched spot and protected lending", function () {
    const UNIT = 10n ** 18n;
    const COLLATERAL = 1_000n * UNIT;
    const LENDING_LIQUIDITY = 500_000n * UNIT;
    const FLASH_LIQUIDITY = 200_000n * UNIT;
    const FLASH_AMOUNT = 50_000n * UNIT;
    const REFERENCE_LIMIT = 700n * UNIT;
    const EXCESSIVE_BORROW = 1_000n * UNIT;

    async function deployComparison() {
        const [owner, borrower] = await ethers.getSigners();
        const collateral = await ethers.deployContract("MockERC20", ["Collateral Token", "COL"]);
        const usdc = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);
        const amm = await ethers.deployContract("SimpleAMM", [collateral, usdc, 30n]);
        const spotOracle = await ethers.deployContract("SpotPriceOracle", [amm]);
        const twap = await ethers.deployContract("TwapOracle", [amm, 120]);
        const adapter = await ethers.deployContract("OracleAdapter", [twap, 12, 1000]);
        const flashLender = await ethers.deployContract("MockFlashLoan", [usdc, 9n]);
        for (const contract of [collateral, usdc, amm, spotOracle, twap, adapter, flashLender]) {
            await contract.waitForDeployment();
        }

        await (await collateral.mint(owner.address, 200_000n * UNIT)).wait();
        await (await usdc.mint(owner.address, 100_000n * UNIT)).wait();
        await (await collateral.approve(amm, 100_000n * UNIT)).wait();
        await (await usdc.approve(amm, 100_000n * UNIT)).wait();
        await (await amm.addLiquidity(100_000n * UNIT, 100_000n * UNIT)).wait();
        await (await usdc.mint(flashLender, FLASH_LIQUIDITY)).wait();
        await (await collateral.mint(borrower.address, 2n * COLLATERAL)).wait();

        async function deployLender(oracle: string) {
            const lender = await ethers.deployContract("LendingProtocol", [collateral, usdc, oracle]);
            await lender.waitForDeployment();
            await (await usdc.mint(lender, LENDING_LIQUIDITY)).wait();
            const attack = await ethers.deployContract("AttackSimulation", [flashLender, amm, lender]);
            await attack.waitForDeployment();
            await (await collateral.approve(attack, COLLATERAL)).wait();
            await (await attack.depositCollateral(COLLATERAL)).wait();
            await (await collateral.connect(borrower).approve(lender, COLLATERAL)).wait();
            await (await lender.connect(borrower).depositCollateral(COLLATERAL)).wait();
            return { lender, attack };
        }

        const spot = await deployLender(await spotOracle.getAddress());
        const protectedLender = await deployLender(await adapter.getAddress());
        await (await amm.recordObservation()).wait();
        await networkHelpers.time.increase(120);
        await (await amm.recordObservation()).wait();
        return { borrower, collateral, usdc, amm, twap, flashLender, spot, protectedLender };
    }

    it("accepts the same ordinary borrowing through both lenders", async function () {
        const { borrower, spot, protectedLender } = await networkHelpers.loadFixture(deployComparison);
        for (const { lender } of [spot, protectedLender]) {
            expect(await lender.getBorrowLimit(borrower.address)).to.equal(REFERENCE_LIMIT);
            await (await lender.connect(borrower).borrow(300n * UNIT)).wait();
            expect(await lender.debts(borrower.address)).to.equal(300n * UNIT);
        }
    });

    it("lets the baseline attack overborrow and repay the flash loan", async function () {
        const { spot, flashLender, usdc } = await networkHelpers.loadFixture(deployComparison);
        expect(await spot.lender.getBorrowLimit(spot.attack)).to.equal(REFERENCE_LIMIT);
        const fee = await flashLender.calculateFee(FLASH_AMOUNT);
        await expect(spot.attack.executeAttack(FLASH_AMOUNT, EXCESSIVE_BORROW))
            .to.emit(spot.attack, "AttackExecuted");
        expect(await spot.lender.debts(spot.attack)).to.equal(EXCESSIVE_BORROW);
        expect(EXCESSIVE_BORROW - REFERENCE_LIMIT).to.equal(300n * UNIT);
        expect(await flashLender.availableLiquidity()).to.equal(FLASH_LIQUIDITY + fee);
        expect(await usdc.balanceOf(spot.attack)).to.be.greaterThan(0n);
        const debt = await spot.lender.debts(spot.attack);
        console.log("\n===== DEMO I: BASELINE ATTACK =====");
        console.log("Flash loan:", ethers.formatEther(FLASH_AMOUNT));
        console.log("Safe limit:", ethers.formatEther(REFERENCE_LIMIT));
        console.log("Actual debt:", ethers.formatEther(debt));
        console.log("Excess credit:", ethers.formatEther(debt - REFERENCE_LIMIT));
        console.log("Flash fee repaid:", ethers.formatEther(fee));
        console.log("===================================\n");
    });

    it("rejects the same attack for price deviation and rolls back all balances", async function () {
        const { protectedLender, flashLender, amm, twap, usdc, collateral } =
            await networkHelpers.loadFixture(deployComparison);
        const { lender, attack } = protectedLender;
        expect(await lender.getBorrowLimit(attack)).to.equal(REFERENCE_LIMIT);
        const reserves = await amm.getReserves();
        const [, , end] = await twap.getTwap();

        await expect(attack.executeAttack(FLASH_AMOUNT, EXCESSIVE_BORROW))
            .to.be.revertedWith("Price deviation is too big");

        expect(BigInt(await networkHelpers.time.latest()) - end).to.be.at.most(12n);
        expect(await amm.getReserves()).to.deep.equal(reserves);
        expect(await lender.debts(attack)).to.equal(0n);
        expect(await lender.collateralBalances(attack)).to.equal(COLLATERAL);
        expect(await lender.availableLiquidity()).to.equal(LENDING_LIQUIDITY);
        expect(await flashLender.availableLiquidity()).to.equal(FLASH_LIQUIDITY);
        expect(await usdc.balanceOf(attack)).to.equal(0n);
        expect(await collateral.balanceOf(attack)).to.equal(0n);
        console.log("\n===== DEMO II: TWAP PROTECTION =====");
        console.log("Flash loan:", ethers.formatEther(FLASH_AMOUNT));
        console.log("Attempted borrowing:", ethers.formatEther(EXCESSIVE_BORROW));
        console.log("Rejection: Price deviation is too big");
        console.log("Final debt:", ethers.formatEther(await lender.debts(attack)));
        console.log("Transaction: REVERTED");
        console.log("====================================\n");
    });
});
