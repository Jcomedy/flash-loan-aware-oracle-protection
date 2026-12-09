import { expect } from "chai";
import { network } from "hardhat";
import { deployLendingPair } from "../scripts/deployLendingPair.js";

const connection = await network.connect();
const { ethers } = connection;

describe("LendingProtocol", function () {

    // =========================================================
    // Test parameters
    // =========================================================

    const UNIT = 10n ** 18n;

    const INITIAL_LIQUIDITY = 100000n * UNIT;
    const LENDING_LIQUIDITY = 500000n * UNIT;
    const USER_BALANCE = 10000n * UNIT;

    const COLLATERAL_AMOUNT = 1000n * UNIT;
    const BORROW_AMOUNT = 300n * UNIT;
    const MAX_BORROW = 700n * UNIT;

    const AMM_FEE = 30n;
    const LTV_BPS = 7000n;

    // =========================================================
    // Deployment fixture
    // =========================================================

    async function deployFixture(
        initializeAMM = true,
        fundLending = true
    ) {

        const [owner, alice, bob] =
            await ethers.getSigners();

        // Deploy the two ERC20 test tokens.
        const collateral = await ethers.deployContract(
            "MockERC20",
            ["Collateral Token", "COL"]
        );

        const usdc = await ethers.deployContract(
            "MockERC20",
            ["Mock USDC", "mUSDC"]
        );

        await collateral.waitForDeployment();
        await usdc.waitForDeployment();

        const collateralAddress =
            await collateral.getAddress();

        const usdcAddress =
            await usdc.getAddress();

        // Deploy the AMM.
        const amm = await ethers.deployContract(
            "SimpleAMM",
            [
                collateralAddress,
                usdcAddress,
                AMM_FEE
            ]
        );

        await amm.waitForDeployment();

        const ammAddress =
            await amm.getAddress();

        // Deploy the baseline oracle.
        const oracle = await ethers.deployContract(
            "SpotPriceOracle",
            [ammAddress]
        );

        await oracle.waitForDeployment();

        const oracleAddress =
            await oracle.getAddress();

        // Deploy the lending protocol.
        const lending = await ethers.deployContract(
            "LendingProtocol",
            [
                collateralAddress,
                usdcAddress,
                oracleAddress
            ]
        );

        await lending.waitForDeployment();

        const lendingAddress =
            await lending.getAddress();

        // Mint test assets for the owner.
        await (
            await collateral.mint(
                owner.address,
                1000000n * UNIT
            )
        ).wait();

        await (
            await usdc.mint(
                owner.address,
                1000000n * UNIT
            )
        ).wait();

        // Initialize the AMM at a 1:1 price.
        if (initializeAMM) {

            await (
                await collateral.approve(
                    ammAddress,
                    INITIAL_LIQUIDITY
                )
            ).wait();

            await (
                await usdc.approve(
                    ammAddress,
                    INITIAL_LIQUIDITY
                )
            ).wait();

            await (
                await amm.addLiquidity(
                    INITIAL_LIQUIDITY,
                    INITIAL_LIQUIDITY
                )
            ).wait();
        }

        // Fund the lending protocol.
        if (fundLending) {

            await (
                await usdc.approve(
                    lendingAddress,
                    LENDING_LIQUIDITY
                )
            ).wait();

            await (
                await lending.fundLiquidity(
                    LENDING_LIQUIDITY
                )
            ).wait();
        }

        // Mint collateral for Alice and Bob.
        await (
            await collateral.mint(
                alice.address,
                USER_BALANCE
            )
        ).wait();

        await (
            await collateral.mint(
                bob.address,
                USER_BALANCE
            )
        ).wait();

        return {
            owner,
            alice,
            bob,
            collateral,
            usdc,
            amm,
            oracle,
            lending,
            collateralAddress,
            usdcAddress,
            oracleAddress,
            ammAddress,
            lendingAddress
        };
    }

    async function setupProtectedBorrow() {
        // Initialize the AMM. The pair helper funds its own two lenders.
        const f = await deployFixture(true, false);

        // The existing fixture gives Alice and Bob COL. The pair helper also requires each of them to start with 10,000 mUSDC
        for (const user of [f.alice, f.bob]) {
            await (await f.usdc.mint(user.address, USER_BALANCE)).wait();
        }

        const { protectedLending } = await deployLendingPair(
            connection,
            f.collateralAddress,
            f.usdcAddress,
            f.ammAddress,
        );

        // Bind both contracts to Alice so she approves and deposits her own COL.
        const lenderAddress = await protectedLending.getAddress();
        const aliceCOL = await ethers.getContractAt(
            "MockERC20", f.collateralAddress, f.alice,
        );
        const aliceLender = await ethers.getContractAt(
            "LendingProtocol", lenderAddress, f.alice,
        );

        await (await aliceCOL.approve(lenderAddress, COLLATERAL_AMOUNT)).wait();
        await (await aliceLender.depositCollateral(COLLATERAL_AMOUNT)).wait();

        // Build a full 120-second TWAP window at the stable price of 1 mUSDC/COL.
        await (await f.amm.recordObservation()).wait();
        const [start] = await f.amm.priceObservations(0);
        const end = Number(start) + 120;

        await ethers.provider.send("evm_setNextBlockTimestamp", [end]);
        await (await f.amm.recordObservation()).wait();

        // Establish that the request is eligible before testing freshness.
        expect(await aliceLender.getBorrowLimit(f.alice.address)).to.equal(MAX_BORROW);
        expect(await aliceLender.availableLiquidity()).to.equal(LENDING_LIQUIDITY);

        return { alice: f.alice, usdc: f.usdc, aliceLender, end };
    }

    it("protected lending accepts a borrow at the freshness limit", async function () {
    const { alice, usdc, aliceLender, end } = await setupProtectedBorrow();
    const walletBefore = await usdc.balanceOf(alice.address);

    await ethers.provider.send("evm_setNextBlockTimestamp", [end + 24]);
    await (await aliceLender.borrow(BORROW_AMOUNT)).wait();

    expect(await aliceLender.debts(alice.address)).to.equal(BORROW_AMOUNT);
    expect(await usdc.balanceOf(alice.address))
        .to.equal(walletBefore + BORROW_AMOUNT);
    });

    it("protected lending rejects a borrow one second past the freshness limit", async function () {
        const { alice, usdc, aliceLender, end } = await setupProtectedBorrow();
        const walletBefore = await usdc.balanceOf(alice.address);

        await ethers.provider.send("evm_setNextBlockTimestamp", [end + 25]);
        await expect(aliceLender.borrow(BORROW_AMOUNT))
            .to.be.revertedWith("Stale observation");

        expect(await aliceLender.debts(alice.address)).to.equal(0n);
        expect(await aliceLender.totalDebt()).to.equal(0n);
        expect(await usdc.balanceOf(alice.address)).to.equal(walletBefore);
        expect(await aliceLender.availableLiquidity()).to.equal(LENDING_LIQUIDITY);
    });

    // =========================================================
    // Helper: deposit collateral for Alice
    // =========================================================

    async function depositAlice(
        fixture: Awaited<ReturnType<typeof deployFixture>>,
        amount: bigint = COLLATERAL_AMOUNT
    ) {

        const {
            alice,
            collateral,
            lending,
            lendingAddress
        } = fixture;

        await (
            await collateral.connect(alice).approve(
                lendingAddress,
                amount
            )
        ).wait();

        await (
            await lending.connect(alice).depositCollateral(
                amount
            )
        ).wait();
    }

    // =========================================================
    // Helper: create a normal borrowing position
    // =========================================================

    async function createBorrowingPosition() {

        const fixture = await deployFixture();

        await depositAlice(fixture);

        await (
            await fixture.lending.connect(
                fixture.alice
            ).borrow(BORROW_AMOUNT)
        ).wait();

        return fixture;
    }

    // =========================================================
    // Test 1: Contract deployment
    // =========================================================

    it("Should deploy with the correct contract addresses", async function () {

        const {
            lending,
            collateralAddress,
            usdcAddress,
            oracleAddress
        } = await deployFixture();

        expect(await lending.collateralToken())
            .to.equal(collateralAddress);

        expect(await lending.usdcToken())
            .to.equal(usdcAddress);

        expect(await lending.oracle())
            .to.equal(oracleAddress);

        expect(await lending.totalCollateral())
            .to.equal(0n);

        expect(await lending.totalDebt())
            .to.equal(0n);
    });

    // =========================================================
    // Test 2: Fixed LTV and price scale
    // =========================================================

    it("Should use a fixed 70 percent LTV", async function () {

        const { lending } =
            await deployFixture();

        expect(await lending.LTV_BPS())
            .to.equal(LTV_BPS);

        expect(await lending.BPS())
            .to.equal(10000n);

        expect(await lending.PRICE_SCALE())
            .to.equal(UNIT);
    });

    // =========================================================
    // Test 3: Lending liquidity funding
    // =========================================================

    it("Should fund lending liquidity correctly", async function () {

        const {
            owner,
            usdc,
            lending,
            lendingAddress
        } = await deployFixture(true, false);

        expect(await lending.availableLiquidity())
            .to.equal(0n);

        await (
            await usdc.approve(
                lendingAddress,
                LENDING_LIQUIDITY
            )
        ).wait();

        await expect(
            lending.fundLiquidity(
                LENDING_LIQUIDITY
            )
        ).to.emit(
            lending,
            "LiquidityFunded"
        ).withArgs(
            owner.address,
            LENDING_LIQUIDITY
        );

        expect(await lending.availableLiquidity())
            .to.equal(LENDING_LIQUIDITY);

        expect(await usdc.balanceOf(lendingAddress))
            .to.equal(LENDING_LIQUIDITY);
    });

    // =========================================================
    // Test 4: Collateral deposit
    // =========================================================

    it("Should deposit collateral correctly", async function () {

        const fixture = await deployFixture();

        const {
            alice,
            collateral,
            lending,
            lendingAddress
        } = fixture;

        await depositAlice(fixture);

        expect(
            await lending.collateralBalances(
                alice.address
            )
        ).to.equal(COLLATERAL_AMOUNT);

        expect(await collateral.balanceOf(lendingAddress))
            .to.equal(COLLATERAL_AMOUNT);

        expect(await collateral.balanceOf(alice.address))
            .to.equal(USER_BALANCE - COLLATERAL_AMOUNT);

        expect(await lending.totalCollateral())
            .to.equal(COLLATERAL_AMOUNT);
    });

    // =========================================================
    // Test 5: Multiple deposits
    // =========================================================

    it("Should accumulate multiple collateral deposits", async function () {

        const fixture = await deployFixture();

        await depositAlice(fixture, 1000n * UNIT);
        await depositAlice(fixture, 500n * UNIT);

        expect(
            await fixture.lending.collateralBalances(
                fixture.alice.address
            )
        ).to.equal(1500n * UNIT);

        expect(await fixture.lending.totalCollateral())
            .to.equal(1500n * UNIT);
    });

    // =========================================================
    // Test 6: Collateral valuation
    // =========================================================

    it("Should calculate collateral value correctly", async function () {

        const fixture = await deployFixture();

        await depositAlice(fixture);

        expect(await fixture.lending.getOraclePrice())
            .to.equal(UNIT);

        expect(
            await fixture.lending.getCollateralValue(
                fixture.alice.address
            )
        ).to.equal(COLLATERAL_AMOUNT);
    });

    // =========================================================
    // Test 7: Borrowing limit
    // =========================================================

    it("Should calculate the maximum borrowing limit correctly", async function () {

        const fixture = await deployFixture();

        await depositAlice(fixture);

        expect(
            await fixture.lending.getBorrowLimit(
                fixture.alice.address
            )
        ).to.equal(MAX_BORROW);

        expect(
            await fixture.lending.getAvailableBorrow(
                fixture.alice.address
            )
        ).to.equal(MAX_BORROW);
    });

    // =========================================================
    // Test 8: Normal borrowing
    // =========================================================

    it("Should allow normal borrowing within the LTV limit", async function () {

        const fixture =
            await createBorrowingPosition();

        const { alice, usdc, lending } =
            fixture;

        expect(await lending.debts(alice.address))
            .to.equal(BORROW_AMOUNT);

        expect(await usdc.balanceOf(alice.address))
            .to.equal(BORROW_AMOUNT);

        expect(await lending.totalDebt())
            .to.equal(BORROW_AMOUNT);

        expect(await lending.availableLiquidity())
            .to.equal(
                LENDING_LIQUIDITY - BORROW_AMOUNT
            );

        expect(
            await lending.getAvailableBorrow(
                alice.address
            )
        ).to.equal(MAX_BORROW - BORROW_AMOUNT);
    });

    // =========================================================
    // Test 9: Exact borrowing limit
    // =========================================================

    it("Should allow borrowing exactly at the LTV limit", async function () {

        const fixture = await deployFixture();

        await depositAlice(fixture);

        await (
            await fixture.lending.connect(
                fixture.alice
            ).borrow(MAX_BORROW)
        ).wait();

        expect(
            await fixture.lending.debts(
                fixture.alice.address
            )
        ).to.equal(MAX_BORROW);

        expect(
            await fixture.lending.getAvailableBorrow(
                fixture.alice.address
            )
        ).to.equal(0n);
    });

    // =========================================================
    // Test 10: Reject excessive borrowing
    // =========================================================

    it("Should reject borrowing above the LTV limit", async function () {

        const fixture = await deployFixture();

        await depositAlice(fixture);

        await expect(
            fixture.lending.connect(
                fixture.alice
            ).borrow(MAX_BORROW + 1n)
        ).to.be.revertedWith(
            "Borrow exceeds LTV limit"
        );

        expect(
            await fixture.lending.debts(
                fixture.alice.address
            )
        ).to.equal(0n);
    });

    // =========================================================
    // Test 11: Cumulative debt limits
    // =========================================================

    it("Should enforce the LTV limit on cumulative debt", async function () {

        const fixture =
            await createBorrowingPosition();

        const { alice, lending } = fixture;

        await (
            await lending.connect(alice).borrow(
                400n * UNIT
            )
        ).wait();

        expect(await lending.debts(alice.address))
            .to.equal(MAX_BORROW);

        await expect(
            lending.connect(alice).borrow(1n)
        ).to.be.revertedWith(
            "Borrow exceeds LTV limit"
        );

        expect(await lending.totalDebt())
            .to.equal(MAX_BORROW);
    });

    // =========================================================
    // Test 12: Borrowing without collateral
    // =========================================================

    it("Should reject borrowing without collateral", async function () {

        const { alice, lending } =
            await deployFixture();

        await expect(
            lending.connect(alice).borrow(
                100n * UNIT
            )
        ).to.be.revertedWith(
            "No collateral deposited"
        );
    });

    // =========================================================
    // Test 13: Insufficient lending liquidity
    // =========================================================

    it("Should reject borrowing when lending liquidity is insufficient", async function () {

        const fixture =
            await deployFixture(true, false);

        await depositAlice(fixture);

        await expect(
            fixture.lending.connect(
                fixture.alice
            ).borrow(100n * UNIT)
        ).to.be.revertedWith(
            "Insufficient lending liquidity"
        );

        expect(await fixture.lending.totalDebt())
            .to.equal(0n);
    });

    // =========================================================
    // Test 14: Independent user positions
    // =========================================================

    it("Should maintain independent positions for different users", async function () {

        const fixture =
            await createBorrowingPosition();

        const {
            alice,
            bob,
            collateral,
            lending,
            lendingAddress
        } = fixture;

        await (
            await collateral.connect(bob).approve(
                lendingAddress,
                2000n * UNIT
            )
        ).wait();

        await (
            await lending.connect(bob).depositCollateral(
                2000n * UNIT
            )
        ).wait();

        await (
            await lending.connect(bob).borrow(
                500n * UNIT
            )
        ).wait();

        expect(await lending.collateralBalances(alice.address))
            .to.equal(1000n * UNIT);

        expect(await lending.collateralBalances(bob.address))
            .to.equal(2000n * UNIT);

        expect(await lending.debts(alice.address))
            .to.equal(300n * UNIT);

        expect(await lending.debts(bob.address))
            .to.equal(500n * UNIT);
    });

    // =========================================================
    // Test 15: Partial repayment
    // =========================================================

    it("Should support partial debt repayment", async function () {

        const fixture =
            await createBorrowingPosition();

        const {
            alice,
            usdc,
            lending,
            lendingAddress
        } = fixture;

        const repayment = 100n * UNIT;

        await (
            await usdc.connect(alice).approve(
                lendingAddress,
                repayment
            )
        ).wait();

        await (
            await lending.connect(alice).repay(
                repayment
            )
        ).wait();

        expect(await lending.debts(alice.address))
            .to.equal(200n * UNIT);

        expect(await lending.totalDebt())
            .to.equal(200n * UNIT);

        expect(await lending.availableLiquidity())
            .to.equal(
                LENDING_LIQUIDITY - 200n * UNIT
            );
    });

    // =========================================================
    // Test 16: Full repayment
    // =========================================================

    it("Should support full debt repayment", async function () {

        const fixture =
            await createBorrowingPosition();

        const {
            alice,
            usdc,
            lending,
            lendingAddress
        } = fixture;

        await (
            await usdc.connect(alice).approve(
                lendingAddress,
                BORROW_AMOUNT
            )
        ).wait();

        await (
            await lending.connect(alice).repay(
                BORROW_AMOUNT
            )
        ).wait();

        expect(await lending.debts(alice.address))
            .to.equal(0n);

        expect(await lending.totalDebt())
            .to.equal(0n);

        expect(await lending.availableLiquidity())
            .to.equal(LENDING_LIQUIDITY);

        expect(
            await lending.getAvailableBorrow(
                alice.address
            )
        ).to.equal(MAX_BORROW);
    });

    // =========================================================
    // Test 17: Excessive repayment
    // =========================================================

    it("Should reject repayments greater than outstanding debt", async function () {

        const {
            alice,
            lending
        } = await createBorrowingPosition();

        await expect(
            lending.connect(alice).repay(
                BORROW_AMOUNT + 1n
            )
        ).to.be.revertedWith(
            "Repayment exceeds debt"
        );
    });

    // =========================================================
    // Test 18: Valid collateral withdrawal
    // =========================================================

    it("Should allow collateral withdrawal within the LTV limit", async function () {

        const {
            alice,
            collateral,
            lending
        } = await createBorrowingPosition();

        const withdrawal = 100n * UNIT;

        await (
            await lending.connect(alice).withdrawCollateral(
                withdrawal
            )
        ).wait();

        expect(
            await lending.collateralBalances(
                alice.address
            )
        ).to.equal(900n * UNIT);

        expect(await lending.totalCollateral())
            .to.equal(900n * UNIT);

        expect(await collateral.balanceOf(alice.address))
            .to.equal(
                USER_BALANCE -
                COLLATERAL_AMOUNT +
                withdrawal
            );

        expect(await lending.debts(alice.address))
            .to.equal(BORROW_AMOUNT);
    });

    // =========================================================
    // Test 19: Invalid collateral withdrawal
    // =========================================================

    it("Should reject withdrawals that violate the LTV limit", async function () {

        const {
            alice,
            lending
        } = await createBorrowingPosition();

        await expect(
            lending.connect(alice).withdrawCollateral(
                900n * UNIT
            )
        ).to.be.revertedWith(
            "Withdrawal exceeds LTV limit"
        );

        expect(
            await lending.collateralBalances(
                alice.address
            )
        ).to.equal(COLLATERAL_AMOUNT);
    });

    // =========================================================
    // Test 20: Zero amount validation
    // =========================================================

    it("Should reject zero amount operations", async function () {

        const { alice, lending } =
            await deployFixture();

        await expect(
            lending.fundLiquidity(0n)
        ).to.be.revertedWith(
            "Invalid funding amount"
        );

        await expect(
            lending.connect(alice).depositCollateral(0n)
        ).to.be.revertedWith(
            "Invalid collateral amount"
        );

        await expect(
            lending.connect(alice).borrow(0n)
        ).to.be.revertedWith(
            "Invalid borrow amount"
        );

        await expect(
            lending.connect(alice).repay(0n)
        ).to.be.revertedWith(
            "Invalid repayment amount"
        );

        await expect(
            lending.connect(alice).withdrawCollateral(0n)
        ).to.be.revertedWith(
            "Invalid withdrawal amount"
        );
    });

    // =========================================================
    // Test 21: Unavailable oracle
    // =========================================================

    it("Should reject borrowing when the oracle price is unavailable", async function () {

        const fixture =
            await deployFixture(false, true);

        await depositAlice(fixture);

        await expect(
            fixture.lending.connect(
                fixture.alice
            ).borrow(100n * UNIT)
        ).to.be.revertedWith(
            "Insufficient liquidity"
        );

        expect(await fixture.lending.totalDebt())
            .to.equal(0n);
    });

    // =========================================================
    // Test 22: Repayment with unavailable oracle
    // =========================================================

    it("Should allow repayment even when the oracle is unavailable", async function () {

        const fixture =
            await createBorrowingPosition();

        const {
            alice,
            usdc,
            lending,
            lendingAddress,
            oracleAddress
        } = fixture;

        // Local test only: snapshot and temporarily
        // disable the oracle's contract code.
        const provider = ethers.provider;

        const snapshot = await provider.send(
            "evm_snapshot",
            []
        );

        try {

            await provider.send(
                "hardhat_setCode",
                [oracleAddress, "0x"]
            );

            await expect(
                lending.getOraclePrice()
            ).to.be.revert(ethers);

            await (
                await usdc.connect(alice).approve(
                    lendingAddress,
                    BORROW_AMOUNT
                )
            ).wait();

            await (
                await lending.connect(alice).repay(
                    BORROW_AMOUNT
                )
            ).wait();

            expect(await lending.debts(alice.address))
                .to.equal(0n);

            expect(await lending.totalDebt())
                .to.equal(0n);

        } finally {

            await provider.send(
                "evm_revert",
                [snapshot]
            );
        }
    });

    // =========================================================
    // Test 23: Borrowing event
    // =========================================================

    it("Should emit the correct Borrowed event", async function () {

        const fixture = await deployFixture();

        await depositAlice(fixture);

        await expect(
            fixture.lending.connect(
                fixture.alice
            ).borrow(BORROW_AMOUNT)
        ).to.emit(
            fixture.lending,
            "Borrowed"
        ).withArgs(
            fixture.alice.address,
            BORROW_AMOUNT,
            BORROW_AMOUNT,
            UNIT
        );
    });

    // =========================================================
    // Test 24: Global accounting
    // =========================================================

    it("Should maintain accurate global collateral and debt accounting", async function () {

        const fixture =
            await createBorrowingPosition();

        const {
            alice,
            bob,
            collateral,
            usdc,
            lending,
            lendingAddress
        } = fixture;

        // Bob deposits collateral.
        await (
            await collateral.connect(bob).approve(
                lendingAddress,
                2000n * UNIT
            )
        ).wait();

        await (
            await lending.connect(bob).depositCollateral(
                2000n * UNIT
            )
        ).wait();

        // Bob creates a borrowing position.
        await (
            await lending.connect(bob).borrow(
                500n * UNIT
            )
        ).wait();

        // Alice repays part of her debt.
        await (
            await usdc.connect(alice).approve(
                lendingAddress,
                100n * UNIT
            )
        ).wait();

        await (
            await lending.connect(alice).repay(
                100n * UNIT
            )
        ).wait();

        // Alice withdraws part of her collateral.
        await (
            await lending.connect(alice).withdrawCollateral(
                100n * UNIT
            )
        ).wait();

        const [aliceCollateral, aliceDebt] =
            await lending.getPosition(alice.address);

        const [bobCollateral, bobDebt] =
            await lending.getPosition(bob.address);

        expect(aliceCollateral)
            .to.equal(900n * UNIT);

        expect(aliceDebt)
            .to.equal(200n * UNIT);

        expect(bobCollateral)
            .to.equal(2000n * UNIT);

        expect(bobDebt)
            .to.equal(500n * UNIT);

        expect(await lending.totalCollateral())
            .to.equal(2900n * UNIT);

        expect(await lending.totalDebt())
            .to.equal(700n * UNIT);

        expect(await collateral.balanceOf(lendingAddress))
            .to.equal(await lending.totalCollateral());

        expect(await lending.availableLiquidity())
            .to.equal(
                LENDING_LIQUIDITY - 700n * UNIT
            );
    });
});