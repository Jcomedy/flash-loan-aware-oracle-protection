
import { network } from "hardhat";
import { mkdir, writeFile } from "node:fs/promises";

const { ethers } = await network.connect();

async function main() {

    // =========================================================
    // 1. Experimental configuration
    // =========================================================

    const UNIT = 10n ** 18n;

    const AMM_COLLATERAL = 100000n * UNIT;
    const AMM_USDC = 100000n * UNIT;

    const LENDING_LIQUIDITY = 500000n * UNIT;

    const USER_COLLATERAL = 10000n * UNIT;
    const USER_USDC = 10000n * UNIT;

    const AMM_FEE_BPS = 30n;

    const chain = await ethers.provider.getNetwork();

    // Restrict deployment to the local test network.
    if (chain.chainId !== 31337n) {
        throw new Error(
            "This script is intended for the local Hardhat network only."
        );
    }

    const [owner, alice, bob] =
        await ethers.getSigners();

    console.log("\n========================================");
    console.log("BASELINE SYSTEM DEPLOYMENT");
    console.log("========================================");

    console.log("Chain ID:", chain.chainId.toString());
    console.log("Deployer:", owner.address);
    console.log("Alice:", alice.address);
    console.log("Bob:", bob.address);

    // =========================================================
    // 2. Deploy ERC20 test tokens
    // =========================================================

    console.log("\n[1/7] Deploying ERC20 tokens...");

    const collateral = await ethers.deployContract(
        "MockERC20",
        ["Collateral Token", "COL"]
    );

    await collateral.waitForDeployment();

    const usdc = await ethers.deployContract(
        "MockERC20",
        ["Mock USDC", "mUSDC"]
    );

    await usdc.waitForDeployment();

    const collateralAddress =
        await collateral.getAddress();

    const usdcAddress =
        await usdc.getAddress();

    console.log("COL:", collateralAddress);
    console.log("Mock USDC:", usdcAddress);

    // =========================================================
    // 3. Deploy AMM
    // =========================================================

    console.log("\n[2/7] Deploying SimpleAMM...");

    const amm = await ethers.deployContract(
        "SimpleAMM",
        [
            collateralAddress,
            usdcAddress,
            AMM_FEE_BPS
        ]
    );

    await amm.waitForDeployment();

    const ammAddress =
        await amm.getAddress();

    console.log("SimpleAMM:", ammAddress);

    // =========================================================
    // 4. Deploy baseline oracle
    // =========================================================

    console.log("\n[3/7] Deploying SpotPriceOracle...");

    const oracle = await ethers.deployContract(
        "SpotPriceOracle",
        [ammAddress]
    );

    await oracle.waitForDeployment();

    const oracleAddress =
        await oracle.getAddress();

    console.log("SpotPriceOracle:", oracleAddress);

    // =========================================================
    // 5. Deploy lending protocol
    // =========================================================

    console.log("\n[4/7] Deploying LendingProtocol...");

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

    console.log("LendingProtocol:", lendingAddress);

    // =========================================================
    // 6. Mint initial test assets
    // =========================================================

    console.log("\n[5/7] Minting test tokens...");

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

    // Allocate assets to normal test users.
    for (const user of [alice, bob]) {

        await (
            await collateral.mint(
                user.address,
                USER_COLLATERAL
            )
        ).wait();

        await (
            await usdc.mint(
                user.address,
                USER_USDC
            )
        ).wait();
    }

    console.log("Test assets allocated successfully.");

    // =========================================================
    // 7. Initialize AMM liquidity
    // =========================================================

    console.log("\n[6/7] Initializing AMM liquidity...");

    await (
        await collateral.approve(
            ammAddress,
            AMM_COLLATERAL
        )
    ).wait();

    await (
        await usdc.approve(
            ammAddress,
            AMM_USDC
        )
    ).wait();

    await (
        await amm.addLiquidity(
            AMM_COLLATERAL,
            AMM_USDC
        )
    ).wait();

    const [reserveCollateral, reserveUSDC] =
        await amm.getReserves();

    console.log(
        "COL reserve:",
        ethers.formatUnits(reserveCollateral, 18)
    );

    console.log(
        "mUSDC reserve:",
        ethers.formatUnits(reserveUSDC, 18)
    );

    // =========================================================
    // 8. Fund the lending protocol
    // =========================================================

    console.log("\n[7/7] Funding lending liquidity...");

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

    // =========================================================
    // 9. Verify initial system state
    // =========================================================

    const spotPrice =
        await amm.getSpotPrice();

    const oraclePrice =
        await oracle.getPrice();

    const lendingLiquidity =
        await lending.availableLiquidity();

    const ltv =
        await lending.LTV_BPS();

    if (reserveCollateral !== AMM_COLLATERAL) {
        throw new Error("Incorrect collateral reserve");
    }

    if (reserveUSDC !== AMM_USDC) {
        throw new Error("Incorrect USDC reserve");
    }

    if (spotPrice !== UNIT) {
        throw new Error("Incorrect initial spot price");
    }

    if (oraclePrice !== spotPrice) {
        throw new Error("Oracle price mismatch");
    }

    if (lendingLiquidity !== LENDING_LIQUIDITY) {
        throw new Error("Incorrect lending liquidity");
    }

    if (ltv !== 7000n) {
        throw new Error("Incorrect LTV");
    }

    if (await lending.totalDebt() !== 0n) {
        throw new Error("Unexpected initial debt");
    }

    if (await lending.totalCollateral() !== 0n) {
        throw new Error("Unexpected initial collateral");
    }

    // =========================================================
    // 10. Save deployment information
    // =========================================================

    const deployment = {

        system: "Baseline Lending System",
        chainId: chain.chainId.toString(),
        deployedAt: new Date().toISOString(),

        contracts: {
            collateralToken: collateralAddress,
            usdcToken: usdcAddress,
            amm: ammAddress,
            oracle: oracleAddress,
            lending: lendingAddress
        },

        accounts: {
            owner: owner.address,
            alice: alice.address,
            bob: bob.address
        },

        configuration: {
            tokenDecimals: 18,
            priceScale: UNIT.toString(),
            ammCollateralReserve:
                AMM_COLLATERAL.toString(),
            ammUSDCReserve:
                AMM_USDC.toString(),
            lendingLiquidity:
                LENDING_LIQUIDITY.toString(),
            ammFeeBps: AMM_FEE_BPS.toString(),
            ltvBps: ltv.toString()
        }
    };

    await mkdir(
        "deployments",
        { recursive: true }
    );

    await writeFile(
        "deployments/baseline.json",
        JSON.stringify(deployment, null, 2),
        "utf8"
    );

    // =========================================================
    // 11. Print deployment summary
    // =========================================================

    console.log("\n========================================");
    console.log("DEPLOYMENT SUMMARY");
    console.log("========================================");

    console.table({

        "AMM COL Reserve":
            ethers.formatUnits(reserveCollateral, 18),

        "AMM USDC Reserve":
            ethers.formatUnits(reserveUSDC, 18),

        "Spot Price":
            ethers.formatUnits(spotPrice, 18),

        "Oracle Price":
            ethers.formatUnits(oraclePrice, 18),

        "Trading Fee":
            `${Number(AMM_FEE_BPS) / 100}%`,

        "LTV":
            `${Number(ltv) / 100}%`,

        "Lending Liquidity":
            ethers.formatUnits(lendingLiquidity, 18),

        "Total Debt":
            ethers.formatUnits(
                await lending.totalDebt(), 18
            ),

        "Total Collateral":
            ethers.formatUnits(
                await lending.totalCollateral(), 18
            )
    });

    console.log("\nAll initial state checks passed.");

    console.log(
        "Deployment saved to deployments/baseline.json"
    );

    console.log(
        "Baseline system is ready for local testing."
    );
}

main().catch((error) => {

    console.error("\nDeployment failed:");
    console.error(error);

    process.exitCode = 1;
});