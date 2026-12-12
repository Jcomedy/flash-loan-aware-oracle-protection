
import { network } from "hardhat";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const { ethers } = await network.connect();

async function main() {

    // =========================================================
    // 1. Demo configuration
    // =========================================================

    const UNIT = 10n ** 18n;

    const COLLATERAL_AMOUNT = 1000n * UNIT;
    const BORROW_AMOUNT = 300n * UNIT;

    const chain = await ethers.provider.getNetwork();

    assert.equal(
        chain.chainId,
        31337n,
        "This demo must run on the local test network."
    );

    console.log("\n========================================");
    console.log("BASELINE LENDING SYSTEM DEMO");
    console.log("========================================");

    // =========================================================
    // 2. Load existing deployment
    // =========================================================

    console.log("\n[1/7] Connecting to deployed contracts...");

    const deployment = JSON.parse(
        await readFile(
            "deployments/baseline.json",
            "utf8"
        )
    );

    assert.equal(
        deployment.chainId,
        chain.chainId.toString(),
        "Deployment chain ID mismatch"
    );

    const addresses = deployment.contracts;

    // Verify that all recorded contracts still exist.
    for (const [name, address] of Object.entries(addresses)) {

        const code = await ethers.provider.getCode(
            address as string
        );

        assert.notEqual(
            code,
            "0x",
            `Contract ${name} is not deployed. Redeploy baseline.`
        );
    }

    const [, alice] =
        await ethers.getSigners();

    assert.equal(
        alice.address.toLowerCase(),
        deployment.accounts.alice.toLowerCase(),
        "Alice account mismatch"
    );

    const collateral = await ethers.getContractAt(
        "MockERC20",
        addresses.collateralToken
    );

    const usdc = await ethers.getContractAt(
        "MockERC20",
        addresses.usdcToken
    );

    const amm = await ethers.getContractAt(
        "SimpleAMM",
        addresses.amm
    );

    const oracle = await ethers.getContractAt(
        "SpotPriceOracle",
        addresses.oracle
    );

    const lending = await ethers.getContractAt(
        "LendingProtocol",
        addresses.lending
    );

    const lendingAddress =
        await lending.getAddress();

    console.log("Alice:", alice.address);
    console.log("LendingProtocol:", lendingAddress);

    // =========================================================
    // 3. State reporting helper
    // =========================================================

    function format(value: bigint): string {

        return ethers.formatUnits(value, 18);
    }

    const records: Record<string, string>[] = [];

    async function reportState(stage: string) {

        const collateralBalance =
            await lending.collateralBalances(
                alice.address
            );

        const debt =
            await lending.debts(
                alice.address
            );

        const borrowLimit =
            await lending.getBorrowLimit(
                alice.address
            );

        const availableBorrow =
            await lending.getAvailableBorrow(
                alice.address
            );

        const walletCOL =
            await collateral.balanceOf(
                alice.address
            );

        const walletUSDC =
            await usdc.balanceOf(
                alice.address
            );

        const lendingLiquidity =
            await lending.availableLiquidity();

        const oraclePrice =
            await oracle.getPrice();

        const state = {

            Stage: stage,

            WalletCOL:
                format(walletCOL),

            WalletUSDC:
                format(walletUSDC),

            DepositedCollateral:
                format(collateralBalance),

            OutstandingDebt:
                format(debt),

            BorrowLimit:
                format(borrowLimit),

            AvailableBorrow:
                format(availableBorrow),

            LendingLiquidity:
                format(lendingLiquidity),

            OraclePrice:
                format(oraclePrice)
        };

        records.push(state);

        console.log(`\n--- ${stage} ---`);
        console.table(state);
    }

    // =========================================================
    // 4. Verify initial system state
    // =========================================================

    console.log("\n[2/7] Verifying initial state...");

    const initialCOL =
        await collateral.balanceOf(
            alice.address
        );

    const initialUSDC =
        await usdc.balanceOf(
            alice.address
        );

    const initialLiquidity =
        await lending.availableLiquidity();

    const initialTotalDebt =
        await lending.totalDebt();

    const initialTotalCollateral =
        await lending.totalCollateral();

    const initialReserves =
        await amm.getReserves();

    const initialPrice =
        await oracle.getPrice();

    assert.equal(
        initialPrice,
        UNIT,
        "Expected an initial oracle price of 1"
    );

    assert.equal(
        await lending.getOraclePrice(),
        initialPrice,
        "Lending oracle price mismatch"
    );

    assert.equal(
        await lending.LTV_BPS(),
        7000n,
        "Incorrect LTV"
    );

    assert.equal(
        await lending.debts(alice.address),
        0n,
        "Alice must start without debt"
    );

    assert.equal(
        await lending.collateralBalances(alice.address),
        0n,
        "Alice must start without deposited collateral"
    );

    assert.ok(
        initialCOL >= COLLATERAL_AMOUNT,
        "Insufficient COL balance"
    );

    assert.ok(
        initialLiquidity >= BORROW_AMOUNT,
        "Insufficient lending liquidity"
    );

    await reportState("Initial State");

    // =========================================================
    // 5. Deposit collateral
    // =========================================================

    console.log("\n[3/7] Depositing 1000 COL...");

    await (
        await collateral.connect(alice).approve(
            lendingAddress,
            COLLATERAL_AMOUNT,
        )
    ).wait();

    await (
        await lending.connect(alice).depositCollateral(
            COLLATERAL_AMOUNT
        )
    ).wait();

    assert.equal(
        await lending.collateralBalances(alice.address),
        COLLATERAL_AMOUNT,
        "Collateral deposit mismatch"
    );

    assert.equal(
        await lending.getBorrowLimit(alice.address),
        700n * UNIT,
        "Borrow limit should equal 700 mUSDC"
    );

    assert.equal(
        await collateral.balanceOf(alice.address),
        initialCOL - COLLATERAL_AMOUNT,
        "Wallet COL balance mismatch"
    );

    await reportState("After Deposit");

    // =========================================================
    // 6. Borrow Mock USDC
    // =========================================================

    console.log("\n[4/7] Borrowing 300 mUSDC...");

    await (
        await lending.connect(alice).borrow(
            BORROW_AMOUNT
        )
    ).wait();

    assert.equal(
        await lending.debts(alice.address),
        BORROW_AMOUNT,
        "Outstanding debt mismatch"
    );

    assert.equal(
        await usdc.balanceOf(alice.address),
        initialUSDC + BORROW_AMOUNT,
        "Borrowed funds were not received correctly"
    );

    assert.equal(
        await lending.getAvailableBorrow(alice.address),
        400n * UNIT,
        "Remaining borrowing capacity mismatch"
    );

    assert.equal(
        await lending.availableLiquidity(),
        initialLiquidity - BORROW_AMOUNT,
        "Lending liquidity mismatch"
    );

    await reportState("After Borrow");

    // =========================================================
    // 7. Repay the entire debt
    // =========================================================

    console.log("\n[5/7] Repaying 300 mUSDC...");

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

    assert.equal(
        await lending.debts(alice.address),
        0n,
        "Debt should be fully repaid"
    );

    assert.equal(
        await lending.availableLiquidity(),
        initialLiquidity,
        "Lending liquidity was not restored"
    );

    assert.equal(
        await usdc.balanceOf(alice.address),
        initialUSDC,
        "Wallet USDC balance mismatch"
    );

    await reportState("After Repayment");

    // =========================================================
    // 8. Withdraw all collateral
    // =========================================================

    console.log("\n[6/7] Withdrawing 1000 COL...");

    await (
        await lending.connect(alice).withdrawCollateral(
            COLLATERAL_AMOUNT
        )
    ).wait();

    assert.equal(
        await lending.collateralBalances(alice.address),
        0n,
        "Deposited collateral should be zero"
    );

    assert.equal(
        await collateral.balanceOf(alice.address),
        initialCOL,
        "Collateral was not fully returned"
    );

    await reportState("After Withdrawal");

    // =========================================================
    // 9. Verify final system state
    // =========================================================

    console.log("\n[7/7] Verifying final system state...");

    assert.equal(
        await lending.debts(alice.address),
        0n
    );

    assert.equal(
        await lending.collateralBalances(alice.address),
        0n
    );

    assert.equal(
        await collateral.balanceOf(alice.address),
        initialCOL
    );

    assert.equal(
        await usdc.balanceOf(alice.address),
        initialUSDC
    );

    assert.equal(
        await lending.availableLiquidity(),
        initialLiquidity
    );

    assert.equal(
        await lending.totalDebt(),
        initialTotalDebt
    );

    assert.equal(
        await lending.totalCollateral(),
        initialTotalCollateral
    );

    const finalReserves = await amm.getReserves();

    assert.equal(
        finalReserves[0],
        initialReserves[0],
        "AMM COL reserve unexpectedly changed"
    );

    assert.equal(
        finalReserves[1],
        initialReserves[1],
        "AMM USDC reserve unexpectedly changed"
    );

    assert.equal(
        await oracle.getPrice(),
        initialPrice,
        "Oracle price unexpectedly changed"
    );

    // =========================================================
    // 10. Save the demo results
    // =========================================================

    await mkdir(
        "results",
        { recursive: true }
    );

    await writeFile(
        "results/baseline-demo.json",
        JSON.stringify(
            {
                system: "Baseline Lending System",
                status: "PASS",
                timestamp: new Date().toISOString(),
                chainId: chain.chainId.toString(),
                borrower: alice.address,
                collateralAmount: format(COLLATERAL_AMOUNT),
                borrowAmount: format(BORROW_AMOUNT),
                states: records
            },
            null,
            2
        ),
        "utf8"
    );

    // =========================================================
    // 11. Print final summary
    // =========================================================

    console.log("\n========================================");
    console.log("BASELINE DEMO SUMMARY");
    console.log("========================================");

    console.table(
        records.map(record => ({
            Stage: record.Stage,
            Collateral: record.DepositedCollateral,
            Debt: record.OutstandingDebt,
            BorrowLimit: record.BorrowLimit,
            AvailableBorrow: record.AvailableBorrow,
            Liquidity: record.LendingLiquidity
        }))
    );

    console.log("\nPASS: Collateral deposit");
    console.log("PASS: Borrowing and LTV calculation");
    console.log("PASS: Debt repayment");
    console.log("PASS: Collateral withdrawal");
    console.log("PASS: Final state verification");

    console.log(
        "\nResults saved to results/baseline-demo.json"
    );

    console.log(
        "\nBASELINE DEMO COMPLETED SUCCESSFULLY"
    );
}

main().catch((error) => {

    console.error("\nBaseline demo failed:");
    console.error(error);

    process.exitCode = 1;
});