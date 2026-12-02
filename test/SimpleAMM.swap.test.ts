
import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.connect();

describe("SimpleAMM - Swap Functions", function () {

    const INITIAL_LIQUIDITY =
        ethers.parseUnits("100000", 18);

    const USER_BALANCE =
        ethers.parseUnits("10000", 18);

    const SWAP_AMOUNT =
        ethers.parseUnits("100", 18);

    const DEFAULT_FEE = 30n;
    const BPS = 10000n;

    // Deploy tokens and initialize the AMM.
    async function deployFixture() {

        const [owner, user] =
            await ethers.getSigners();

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

        const amm = await ethers.deployContract(
            "SimpleAMM",
            [
                collateralAddress,
                usdcAddress,
                DEFAULT_FEE
            ]
        );

        await amm.waitForDeployment();

        const ammAddress = await amm.getAddress();

        // Mint tokens for the liquidity provider.
        await (
            await collateral.mint(
                owner.address,
                INITIAL_LIQUIDITY
            )
        ).wait();

        await (
            await usdc.mint(
                owner.address,
                INITIAL_LIQUIDITY
            )
        ).wait();

        // Initialize the liquidity pool.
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

        // Mint test tokens for the user.
        await (
            await collateral.mint(
                user.address,
                USER_BALANCE
            )
        ).wait();

        await (
            await usdc.mint(
                user.address,
                USER_BALANCE
            )
        ).wait();

        return {
            owner,
            user,
            collateral,
            usdc,
            amm,
            ammAddress,
            collateralAddress,
            usdcAddress
        };
    }

    // Calculate the expected constant-product output.
    function calculateExpectedOutput(
        amountIn: bigint,
        reserveIn: bigint,
        reserveOut: bigint,
        feeBps: bigint
    ): bigint {

        const amountInWithFee =
            amountIn * (BPS - feeBps);

        return (
            amountInWithFee * reserveOut
        ) / (
            reserveIn * BPS + amountInWithFee
        );
    }

    // Test 1: Swap quotation
    it("Should calculate the correct swap quotation", async function () {

        const { amm, collateralAddress } =
            await deployFixture();

        const expectedOutput =
            calculateExpectedOutput(
                SWAP_AMOUNT,
                INITIAL_LIQUIDITY,
                INITIAL_LIQUIDITY,
                DEFAULT_FEE
            );

        const quotedOutput =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        expect(quotedOutput)
            .to.equal(expectedOutput);
    });

    // Test 2: COL to Mock USDC
    it("Should swap collateral tokens for Mock USDC", async function () {

        const {
            user,
            collateral,
            usdc,
            amm,
            ammAddress,
            collateralAddress
        } = await deployFixture();

        const expectedOutput =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        await (
            await collateral.connect(user).approve(
                ammAddress,
                SWAP_AMOUNT
            )
        ).wait();

        await (
            await amm.connect(user).swap(
                collateralAddress,
                SWAP_AMOUNT,
                expectedOutput
            )
        ).wait();

        expect(
            await collateral.balanceOf(user.address)
        ).to.equal(
            USER_BALANCE - SWAP_AMOUNT
        );

        expect(
            await usdc.balanceOf(user.address)
        ).to.equal(
            USER_BALANCE + expectedOutput
        );
    });

    // Test 3: Mock USDC to COL
    it("Should swap Mock USDC for collateral tokens", async function () {

        const {
            user,
            collateral,
            usdc,
            amm,
            ammAddress,
            usdcAddress
        } = await deployFixture();

        const expectedOutput =
            await amm.getAmountOut(
                usdcAddress,
                SWAP_AMOUNT
            );

        await (
            await usdc.connect(user).approve(
                ammAddress,
                SWAP_AMOUNT
            )
        ).wait();

        await (
            await amm.connect(user).swap(
                usdcAddress,
                SWAP_AMOUNT,
                expectedOutput
            )
        ).wait();

        expect(
            await usdc.balanceOf(user.address)
        ).to.equal(
            USER_BALANCE - SWAP_AMOUNT
        );

        expect(
            await collateral.balanceOf(user.address)
        ).to.equal(
            USER_BALANCE + expectedOutput
        );
    });

    // Test 4: Reserve accounting
    it("Should update reserves and token balances correctly", async function () {

        const {
            user,
            collateral,
            usdc,
            amm,
            ammAddress,
            collateralAddress
        } = await deployFixture();

        const expectedOutput =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        await (
            await collateral.connect(user).approve(
                ammAddress,
                SWAP_AMOUNT
            )
        ).wait();

        await (
            await amm.connect(user).swap(
                collateralAddress,
                SWAP_AMOUNT,
                expectedOutput
            )
        ).wait();

        const [reserveCollateral, reserveUSDC] =
            await amm.getReserves();

        expect(reserveCollateral)
            .to.equal(
                INITIAL_LIQUIDITY + SWAP_AMOUNT
            );

        expect(reserveUSDC)
            .to.equal(
                INITIAL_LIQUIDITY - expectedOutput
            );

        expect(
            await collateral.balanceOf(ammAddress)
        ).to.equal(reserveCollateral);

        expect(
            await usdc.balanceOf(ammAddress)
        ).to.equal(reserveUSDC);
    });

    // Test 5: Constant-product invariant
    it("Should maintain a non-decreasing constant product", async function () {

        const {
            user,
            collateral,
            amm,
            ammAddress,
            collateralAddress
        } = await deployFixture();

        const [reserveXBefore, reserveYBefore] =
            await amm.getReserves();

        const kBefore =
            reserveXBefore * reserveYBefore;

        const expectedOutput =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        await (
            await collateral.connect(user).approve(
                ammAddress,
                SWAP_AMOUNT
            )
        ).wait();

        await (
            await amm.connect(user).swap(
                collateralAddress,
                SWAP_AMOUNT,
                expectedOutput
            )
        ).wait();

        const [reserveXAfter, reserveYAfter] =
            await amm.getReserves();

        const kAfter =
            reserveXAfter * reserveYAfter;

        expect(kAfter)
            .to.be.greaterThan(kBefore);
    });

    // Test 6: Configurable trading fee
    it("Should account for the configured trading fee", async function () {

        const {
            amm,
            collateralAddress
        } = await deployFixture();

        const outputWithFee =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        await (
            await amm.setFeeBps(0n)
        ).wait();

        const outputWithoutFee =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        const expectedWithoutFee =
            calculateExpectedOutput(
                SWAP_AMOUNT,
                INITIAL_LIQUIDITY,
                INITIAL_LIQUIDITY,
                0n
            );

        expect(outputWithoutFee)
            .to.equal(expectedWithoutFee);

        expect(outputWithoutFee)
            .to.be.greaterThan(outputWithFee);
    });

    // Test 7: Slippage protection
    it("Should reject swaps exceeding the slippage limit", async function () {

        const {
            user,
            collateral,
            amm,
            ammAddress,
            collateralAddress
        } = await deployFixture();

        const expectedOutput =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        await (
            await collateral.connect(user).approve(
                ammAddress,
                SWAP_AMOUNT
            )
        ).wait();

        await expect(
            amm.connect(user).swap(
                collateralAddress,
                SWAP_AMOUNT,
                expectedOutput + 1n
            )
        ).to.be.revertedWith(
            "Slippage limit exceeded"
        );

        const [reserveCollateral, reserveUSDC] =
            await amm.getReserves();

        expect(reserveCollateral)
            .to.equal(INITIAL_LIQUIDITY);

        expect(reserveUSDC)
            .to.equal(INITIAL_LIQUIDITY);
    });

    // Test 8: Zero input validation
    it("Should reject zero input amounts", async function () {

        const { amm, collateralAddress } =
            await deployFixture();

        await expect(
            amm.getAmountOut(
                collateralAddress,
                0n
            )
        ).to.be.revertedWith(
            "Invalid input amount"
        );
    });

    // Test 9: Unsupported token validation
    it("Should reject unsupported input tokens", async function () {

        const { user, amm } =
            await deployFixture();

        await expect(
            amm.getAmountOut(
                user.address,
                SWAP_AMOUNT
            )
        ).to.be.revertedWith(
            "Invalid token"
        );
    });

    // Test 10: Missing token approval
    it("Should reject swaps without token approval", async function () {

        const {
            user,
            collateral,
            amm,
            ammAddress,
            collateralAddress
        } = await deployFixture();

        await expect(
            amm.connect(user).swap(
                collateralAddress,
                SWAP_AMOUNT,
                0n
            )
        ).to.be.revertedWithCustomError(
            collateral,
            "ERC20InsufficientAllowance"
        ).withArgs(
            ammAddress,
            0n,
            SWAP_AMOUNT
        );
    });

    // Test 11: Trading event
    it("Should emit the correct Swap event", async function () {

        const {
            user,
            collateral,
            amm,
            ammAddress,
            collateralAddress,
            usdcAddress
        } = await deployFixture();

        const expectedOutput =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        await (
            await collateral.connect(user).approve(
                ammAddress,
                SWAP_AMOUNT
            )
        ).wait();

        await expect(
            amm.connect(user).swap(
                collateralAddress,
                SWAP_AMOUNT,
                expectedOutput
            )
        ).to.emit(
            amm,
            "Swap"
        ).withArgs(
            user.address,
            collateralAddress,
            usdcAddress,
            SWAP_AMOUNT,
            expectedOutput
        );
    });

    // Test 12: Spot price consistency
    it("Should report a spot price consistent with updated reserves", async function () {

        const {
            user,
            collateral,
            amm,
            ammAddress,
            collateralAddress
        } = await deployFixture();

        const expectedOutput =
            await amm.getAmountOut(
                collateralAddress,
                SWAP_AMOUNT
            );

        await (
            await collateral.connect(user).approve(
                ammAddress,
                SWAP_AMOUNT
            )
        ).wait();

        await (
            await amm.connect(user).swap(
                collateralAddress,
                SWAP_AMOUNT,
                expectedOutput
            )
        ).wait();

        const [reserveCollateral, reserveUSDC] =
            await amm.getReserves();

        const expectedSpotPrice =
            reserveUSDC *
            ethers.parseUnits("1", 18) /
            reserveCollateral;

        expect(
            await amm.getSpotPrice()
        ).to.equal(expectedSpotPrice);
    });
});