
import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.connect();

describe("SimpleAMM - Basic Functions", function () {

    const INITIAL_LIQUIDITY =
        ethers.parseUnits("100000", 18);

    const DEFAULT_FEE = 30n;

    // Deploy a fresh experimental environment.
    async function deployAMMFixture() {

        const [owner, user] = await ethers.getSigners();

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

        const amm = await ethers.deployContract(
            "SimpleAMM",
            [
                await collateral.getAddress(),
                await usdc.getAddress(),
                DEFAULT_FEE
            ]
        );

        await amm.waitForDeployment();

        await (
            await collateral.mint(
                owner.address,
                ethers.parseUnits("1000000", 18)
            )
        ).wait();

        await (
            await usdc.mint(
                owner.address,
                ethers.parseUnits("1000000", 18)
            )
        ).wait();

        return {
            owner,
            user,
            collateral,
            usdc,
            amm
        };
    }

    // Deploy and initialize the liquidity pool.
    async function deployFundedAMMFixture() {

        const fixture = await deployAMMFixture();

        const { collateral, usdc, amm } = fixture;

        const ammAddress = await amm.getAddress();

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

        return fixture;
    }

    // Test 1: Contract initialization
    it("Should deploy AMM with correct tokens and fee", async function () {

        const { owner, collateral, usdc, amm } =
            await deployAMMFixture();

        expect(await amm.collateralToken())
            .to.equal(await collateral.getAddress());

        expect(await amm.usdcToken())
            .to.equal(await usdc.getAddress());

        expect(await amm.feeBps())
            .to.equal(30n);

        expect(await amm.owner())
            .to.equal(owner.address);

        expect(await amm.reserveCollateral())
            .to.equal(0n);

        expect(await amm.reserveUSDC())
            .to.equal(0n);
    });

    // Test 2: Initial liquidity provision
    it("Should add initial liquidity correctly", async function () {

        const { amm } =
            await deployFundedAMMFixture();

        const [reserveCollateral, reserveUSDC] =
            await amm.getReserves();

        expect(reserveCollateral)
            .to.equal(INITIAL_LIQUIDITY);

        expect(reserveUSDC)
            .to.equal(INITIAL_LIQUIDITY);
    });

    // Test 3: Token balances and reserves
    it("Should hold token balances matching recorded reserves", async function () {

        const { collateral, usdc, amm } =
            await deployFundedAMMFixture();

        const ammAddress = await amm.getAddress();

        expect(await collateral.balanceOf(ammAddress))
            .to.equal(await amm.reserveCollateral());

        expect(await usdc.balanceOf(ammAddress))
            .to.equal(await amm.reserveUSDC());
    });

    // Test 4: Initial spot price
    it("Should calculate the initial spot price correctly", async function () {

        const { amm } =
            await deployFundedAMMFixture();

        expect(await amm.getSpotPrice())
            .to.equal(ethers.parseUnits("1", 18));
    });

    // Test 5: Empty pool price rejection
    it("Should reject price queries before liquidity is added", async function () {

        const { amm } =
            await deployAMMFixture();

        await expect(
            amm.getSpotPrice()
        ).to.be.revertedWith(
            "Insufficient liquidity"
        );
    });

    // Test 6: Proportional additional liquidity
    it("Should add proportional liquidity without changing price", async function () {

        const { collateral, usdc, amm } =
            await deployFundedAMMFixture();

        const additionalLiquidity =
            ethers.parseUnits("50000", 18);

        const ammAddress = await amm.getAddress();

        await (
            await collateral.approve(
                ammAddress,
                additionalLiquidity
            )
        ).wait();

        await (
            await usdc.approve(
                ammAddress,
                additionalLiquidity
            )
        ).wait();

        await (
            await amm.addLiquidity(
                additionalLiquidity,
                additionalLiquidity
            )
        ).wait();

        expect(await amm.reserveCollateral())
            .to.equal(ethers.parseUnits("150000", 18));

        expect(await amm.reserveUSDC())
            .to.equal(ethers.parseUnits("150000", 18));

        expect(await amm.getSpotPrice())
            .to.equal(ethers.parseUnits("1", 18));
    });

    // Test 7: Invalid liquidity ratio
    it("Should reject an invalid liquidity ratio", async function () {

        const { collateral, usdc, amm } =
            await deployFundedAMMFixture();

        const collateralAmount =
            ethers.parseUnits("10000", 18);

        const usdcAmount =
            ethers.parseUnits("20000", 18);

        const ammAddress = await amm.getAddress();

        await (
            await collateral.approve(
                ammAddress,
                collateralAmount
            )
        ).wait();

        await (
            await usdc.approve(
                ammAddress,
                usdcAmount
            )
        ).wait();

        await expect(
            amm.addLiquidity(
                collateralAmount,
                usdcAmount
            )
        ).to.be.revertedWith(
            "Invalid liquidity ratio"
        );
    });

    // Test 8: Zero liquidity amount
    it("Should reject zero liquidity amounts", async function () {

        const { amm } =
            await deployAMMFixture();

        await expect(
            amm.addLiquidity(
                0n,
                INITIAL_LIQUIDITY
            )
        ).to.be.revertedWith(
            "Invalid liquidity amount"
        );
    });

    // Test 9: Fee configuration
    it("Should allow the owner to update the trading fee", async function () {

        const { amm } =
            await deployAMMFixture();

        await expect(
            amm.setFeeBps(50n)
        ).to.emit(
            amm,
            "FeeUpdated"
        ).withArgs(
            30n,
            50n
        );

        expect(await amm.feeBps())
            .to.equal(50n);
    });

    // Test 10: Invalid trading fee
    it("Should reject an invalid trading fee", async function () {

        const { amm } =
            await deployAMMFixture();

        await expect(
            amm.setFeeBps(10000n)
        ).to.be.revertedWith(
            "Invalid fee"
        );
    });

    // Test 11: Unauthorized fee update
    it("Should reject unauthorized trading fee updates", async function () {

        const { user, amm } =
            await deployAMMFixture();

        await expect(
            amm.connect(user).setFeeBps(50n)
        ).to.be.revertedWithCustomError(
            amm,
            "OwnableUnauthorizedAccount"
        ).withArgs(user.address);
    });

    // Test 12: Unauthorized liquidity provision
    it("Should reject unauthorized liquidity provision", async function () {

        const { user, amm } =
            await deployAMMFixture();

        await expect(
            amm.connect(user).addLiquidity(
                INITIAL_LIQUIDITY,
                INITIAL_LIQUIDITY
            )
        ).to.be.revertedWithCustomError(
            amm,
            "OwnableUnauthorizedAccount"
        ).withArgs(user.address);
    });

    // Test 13: Non-unit spot price
    it("Should calculate a non-unit spot price correctly", async function () {

        const { collateral, usdc, amm } =
            await deployAMMFixture();

        const collateralAmount =
            ethers.parseUnits("100000", 18);

        const usdcAmount =
            ethers.parseUnits("200000", 18);

        const ammAddress = await amm.getAddress();

        await (
            await collateral.approve(
                ammAddress,
                collateralAmount
            )
        ).wait();

        await (
            await usdc.approve(
                ammAddress,
                usdcAmount
            )
        ).wait();

        await (
            await amm.addLiquidity(
                collateralAmount,
                usdcAmount
            )
        ).wait();

        expect(await amm.getSpotPrice())
            .to.equal(ethers.parseUnits("2", 18));
    });
});