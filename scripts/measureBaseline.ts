import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

async function main() {
    const chain = await ethers.provider.getNetwork();
    assert.equal(chain.chainId, 31337n, "Run against a local Hardhat deployment");

    // Use the existing deployment and the same borrower as the baseline demo.
    const config = JSON.parse(await readFile("experiments/settings.json", "utf8"));
    const deployment = JSON.parse(await readFile("deployments/baseline.json", "utf8"));
    assert.equal(deployment.chainId, chain.chainId.toString(), "Deployment chain ID mismatch");
    const addresses = deployment.contracts;
    const [, alice] = await ethers.getSigners();
    assert.equal(alice.address.toLowerCase(), deployment.accounts.alice.toLowerCase());

    const collateralToken = await ethers.getContractAt("MockERC20", addresses.collateralToken, alice);
    const lending = await ethers.getContractAt("LendingProtocol", addresses.lending, alice);
    const amm = await ethers.getContractAt("SimpleAMM", addresses.amm);
    const collateralAmount = ethers.parseEther(config.collateralCOL);
    const borrowAmount = ethers.parseEther(config.borrowMUSDC);
    const referencePrice = ethers.parseEther(config.referenceMUSDCperCOL);
    const PRICE_SCALE = 10n ** 18n;
    const BPS = 10_000n;
    const format = ethers.formatEther;

    const snapshot = await networkHelpers.takeSnapshot();
    try {
        assert.equal(await lending.debts(alice.address), 0n, "Borrower must start without debt");
        assert.equal(await lending.collateralBalances(alice.address), 0n, "Borrower must start without a deposit");
        const reserves = await amm.getReserves();
        const initialLiquidity = format(await lending.availableLiquidity());
        const ltvBps = await lending.LTV_BPS();
        const startTime = await networkHelpers.time.latest();
        const actions = [
            ["approve", () => collateralToken.approve(addresses.lending, collateralAmount)],
            ["deposit", () => lending.depositCollateral(collateralAmount)],
            ["borrow", () => lending.borrow(borrowAmount)],
        ] as const;
        const records = [];

        // Submit real transactions at the configured block interval to collect gas receipts.
        for (const [action, send] of actions) {
            const nextTimestamp = (await networkHelpers.time.latest()) + config.blockSeconds;
            await networkHelpers.time.setNextBlockTimestamp(nextTimestamp);
            const receipt = await (await send()).wait();
            assert(receipt && receipt.status === 1, `${action} transaction failed`);
            const block = await receipt.getBlock();
            assert.equal(block.timestamp, nextTimestamp);
            const debt = await lending.debts(alice.address);
            const collateral = await lending.collateralBalances(alice.address);

            // Use the independent reference price, with the lender's two rounding steps.
            const referenceValue = (collateral * referencePrice) / PRICE_SCALE;
            const referenceLimit = (referenceValue * ltvBps) / BPS;
            const excessDebt = debt > referenceLimit ? debt - referenceLimit : 0n;
            records.push({
                action,
                hash: receipt.hash,
                block: block.number,
                timestamp: block.timestamp,
                elapsedSeconds: block.timestamp - startTime,
                gasUsed: receipt.gasUsed.toString(),
                collateral: format(collateral),
                debt: format(debt),
                spot: format(await amm.getSpotPrice()),
                oraclePrice: format(await lending.getOraclePrice()),
                limit: format(await lending.getBorrowLimit(alice.address)),
                referenceLimit: format(referenceLimit),
                excessDebt: format(excessDebt),
            });
        }
        assert.equal(await lending.debts(alice.address), borrowAmount);

        const output = {
            source: "hardhat",
            scenario: "ordinary",
            chainId: chain.chainId.toString(),
            revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
            config,
            initialLiquidity,
            reserves: [format(reserves[0]), format(reserves[1])],
            records,
        };
        await mkdir("results/baseline", { recursive: true });
        await writeFile("results/baseline/receipts.json", JSON.stringify(output, null, 2));
        console.table(records, ["action", "elapsedSeconds", "debt", "limit", "gasUsed"]);
    } finally {
        // Leave the deployment ready for another demo, even if a measurement fails.
        await snapshot.restore();
    }
}

main().catch((error) => {
    console.error("Baseline measurement failed:", error);
    process.exitCode = 1;
});
