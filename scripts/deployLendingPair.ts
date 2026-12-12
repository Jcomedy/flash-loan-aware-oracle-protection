import assert from "node:assert/strict";
import { network } from "hardhat";

type Connection = Awaited<ReturnType<typeof network.connect>>;

const DEFAULT_ORACLE_SETTINGS = {
    windowSeconds: 120,
    maxAgeSeconds: 24,      // Assumes observations every 12 seconds
    maxDeviationBps: 1_000, // equivalent to 10%
};

export async function deployLendingPair(
    connection: Connection,
    collateralAddress: string,
    usdcAddress: string,
    ammAddress: string,
    settings = DEFAULT_ORACLE_SETTINGS,
){
    // Use the caller's connection so both lenders run on the same chain
    const { ethers } = connection;
    const chain = await ethers.provider.getNetwork();
    assert.equal(chain.chainId, 31337n, "Expected local Hardhat chain 31337");

    // Match the account order used by deployBaseline.ts. Bind mUSDC to the owner signer for the mint and approval calls below
    const [owner, alice, bob] = await ethers.getSigners();
    const collateral = await ethers.getContractAt("MockERC20", collateralAddress);
    const usdc = await ethers.getContractAt("MockERC20", usdcAddress, owner);
    const amm = await ethers.getContractAt("SimpleAMM", ammAddress);

    //make sure token are in base 10^18    
    const unit = 10n ** 18n;
    const reserve = 100_000n * unit;
    const userBalance = 10_000n * unit;
    const lenderLiquidity = 500_000n * unit;

    // Equal reserves give an initial spot price of 1 mUSDC per COL
    const [colReserve, usdcReserve] = await amm.getReserves();
    assert.equal(colReserve, reserve, "Expected 100,000 COL in the AMM");
    assert.equal(usdcReserve, reserve, "Expected 100,000 mUSDC in the AMM");
    assert.equal(await amm.feeBps(), 30n, "Expected a 0.30% AMM fee");
    assert.equal(await amm.getSpotPrice(), unit, "Expected 1 mUSDC per COL");

    // Confirm both test users start with the expected wallet balances
    for (const user of [alice, bob]) {
        assert.equal(await collateral.balanceOf(user.address), userBalance);
        assert.equal(await usdc.balanceOf(user.address), userBalance);
    }

     // Baseline path: reads the AMM's current spot price
    const spotOracle = await ethers.deployContract("SpotPriceOracle", [ammAddress,]);
    await spotOracle.waitForDeployment();

    // Protected path: The TWAP oracle averages the saved price history
    const twapOracle = await ethers.deployContract("TwapOracle", [ammAddress, settings.windowSeconds,]);
    await twapOracle.waitForDeployment();

    // The adapter checks how recent the latest observation is and how far the current spot price is from the TWAP before returning the TWAP
    const oracleAdapter = await ethers.deployContract("OracleAdapter", [await twapOracle.getAddress(), settings.maxAgeSeconds, settings.maxDeviationBps,]);
    await oracleAdapter.waitForDeployment();

    // Both lenders use the same contract and token addresses. The oracle address determines the price each lender uses to value collateral
    const baselineLending = await ethers.deployContract("LendingProtocol", [collateralAddress, usdcAddress, await spotOracle.getAddress(),]);
    await baselineLending.waitForDeployment();

    const protectedLending = await ethers.deployContract("LendingProtocol", [collateralAddress, usdcAddress, await oracleAdapter.getAddress(),]);
    await protectedLending.waitForDeployment();

    // Mint a combined 1,000,000 mUSDC to the owner. This funds both lenders
    // without drawing from the AMM reserves or the test users' wallets.
    await (await usdc.mint(owner.address, 2n * lenderLiquidity)).wait();

    for (const lender of [baselineLending, protectedLending]) {
        const lenderAddress = await lender.getAddress();

        // Give this lender permission to pull its 500,000 mUSDC, then fund it.
        await (await usdc.approve(lenderAddress, lenderLiquidity)).wait();
        await (await lender.fundLiquidity(lenderLiquidity)).wait();

        // Confirm both lenders start equally funded, at 70% LTV, with no positions.
        assert.equal(await lender.availableLiquidity(), lenderLiquidity);
        assert.equal(await lender.LTV_BPS(), 7_000n);
        assert.equal(await lender.totalDebt(), 0n);
        assert.equal(await lender.totalCollateral(), 0n);
    }

    // Verify that each lender points to its intended oracle.
    assert.equal(await baselineLending.oracle(), await spotOracle.getAddress());
    assert.equal(await protectedLending.oracle(), await oracleAdapter.getAddress());

    // Return the contract instances so they can be used them in tests or scripts.
    return {
        spotOracle,
        twapOracle,
        oracleAdapter,
        baselineLending,
        protectedLending,
    };

}


