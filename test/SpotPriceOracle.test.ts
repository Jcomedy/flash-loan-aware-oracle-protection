
import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.connect();

describe("SpotPriceOracle", function () {

    const PRICE_SCALE = ethers.parseUnits("1", 18);
    const INITIAL_LIQUIDITY =
        ethers.parseUnits("100000", 18);

    // Deploy a fresh AMM and spot price oracle.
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

        const amm = await ethers.deployContract(
            "SimpleAMM",
            [
                await collateral.getAddress(),
                await usdc.getAddress(),
                30n
            ]
        );

        await amm.waitForDeployment();

        const ammAddress = await amm.getAddress();

        const oracle = await ethers.deployContract(
            "SpotPriceOracle",
            [ammAddress]
        );

        await oracle.waitForDeployment();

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
            amm,
            ammAddress,
            oracle
        };
    }

    // Initialize liquidity.
    async function addLiquidity(
        fixture: Awaited<ReturnType<typeof deployFixture>>,
        collateralAmount: bigint,
        usdcAmount: bigint
    ) {

        const {
            collateral,
            usdc,
            amm,
            ammAddress
        } = fixture;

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
    }

    // Test 1: Oracle deployment
    it("Should deploy with the correct AMM address", async function () {

        const { oracle, ammAddress } =
            await deployFixture();

        expect(await oracle.amm())
            .to.equal(ammAddress);

        expect(await oracle.PRICE_SCALE())
            .to.equal(PRICE_SCALE);
    });

    // Test 2: Invalid zero address
    it("Should reject a zero AMM address", async function () {

        await expect(
            ethers.deployContract(
                "SpotPriceOracle",
                [ethers.ZeroAddress]
            )
        ).to.be.revertedWith(
            "Invalid AMM address"
        );
    });

    // Test 3: Invalid non-contract address
    it("Should reject an AMM address without contract code", async function () {

        const [owner] =
            await ethers.getSigners();

        await expect(
            ethers.deployContract(
                "SpotPriceOracle",
                [owner.address]
            )
        ).to.be.revertedWith(
            "AMM must be a contract"
        );
    });

    // Test 4: Empty liquidity pool
    it("Should reject price queries when the AMM has no liquidity", async function () {

        const { oracle } =
            await deployFixture();

        await expect(
            oracle.getPrice()
        ).to.be.revertedWith(
            "Insufficient liquidity"
        );
    });

    // Test 5: Initial spot price
    it("Should return the correct initial price", async function () {

        const fixture =
            await deployFixture();

        await addLiquidity(
            fixture,
            INITIAL_LIQUIDITY,
            INITIAL_LIQUIDITY
        );

        expect(
            await fixture.oracle.getPrice()
        ).to.equal(PRICE_SCALE);
    });

    // Test 6: Price consistency
    it("Should return the same price as the AMM", async function () {

        const fixture =
            await deployFixture();

        await addLiquidity(
            fixture,
            INITIAL_LIQUIDITY,
            ethers.parseUnits("200000", 18)
        );

        expect(
            await fixture.oracle.getPrice()
        ).to.equal(
            await fixture.amm.getSpotPrice()
        );

        expect(
            await fixture.oracle.getPrice()
        ).to.equal(
            ethers.parseUnits("2", 18)
        );
    });

    // Test 7: Price response during normal trading
    it("Should reflect updated AMM prices after a normal swap", async function () {

        const fixture =
            await deployFixture();

        await addLiquidity(
            fixture,
            INITIAL_LIQUIDITY,
            INITIAL_LIQUIDITY
        );

        const {
            user,
            collateral,
            amm,
            ammAddress,
            oracle
        } = fixture;

        const amountIn =
            ethers.parseUnits("100", 18);

        await (
            await collateral.mint(
                user.address,
                amountIn
            )
        ).wait();

        await (
            await collateral.connect(user).approve(
                ammAddress,
                amountIn
            )
        ).wait();

        const tokenIn =
            await collateral.getAddress();

        const quotedOutput =
            await amm.getAmountOut(
                tokenIn,
                amountIn
            );

        await (
            await amm.connect(user).swap(
                tokenIn,
                amountIn,
                quotedOutput
            )
        ).wait();

        expect(
            await oracle.getPrice()
        ).to.equal(
            await amm.getSpotPrice()
        );

        expect(
            await oracle.getPrice()
        ).to.be.greaterThan(0n);
    });
});