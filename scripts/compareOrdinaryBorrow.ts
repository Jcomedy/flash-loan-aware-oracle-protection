import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

async function main() {
    const chain = await ethers.provider.getNetwork();
    assert.equal(chain.chainId, 31337n, "Run against a local Hardhat deployment");
    const deployment = JSON.parse(await readFile("deployments/baseline.json", "utf8"));
    assert.equal(deployment.chainId, chain.chainId.toString(), "Deployment chain ID mismatch");
    const contracts = deployment.contracts;
    const config = JSON.parse(await readFile("experiments/settings.json", "utf8"));
    const [, borrower] = await ethers.getSigners();
    const amm = await ethers.getContractAt("SimpleAMM", contracts.amm);
    const usdc = await ethers.getContractAt("MockERC20", contracts.usdcToken);
    const collateral = await ethers.getContractAt("MockERC20", contracts.collateralToken, borrower);
    const baseline = await ethers.getContractAt("LendingProtocol", contracts.lending);
    const liquidity = await baseline.availableLiquidity();
    const collateralAmount = ethers.parseEther(config.collateralCOL);
    const borrowAmount = ethers.parseEther(config.borrowMUSDC);
    const results = [];

    for (const thresholdBps of config.thresholdBps) {
        const snapshot = await networkHelpers.takeSnapshot();
        try {
            const twap = await ethers.deployContract("TwapOracle", [contracts.amm, config.windowSeconds]);
            await twap.waitForDeployment();
            const adapter = await ethers.deployContract("OracleAdapter", [
                twap, config.blockSeconds, thresholdBps,
            ]);
            await adapter.waitForDeployment();

            // Give both lenders identical liquidity, collateral, and starting debt.
            const oracles = { spot: contracts.oracle, protected: await adapter.getAddress() };
            const lenders = [];
            for (const [name, oracle] of Object.entries(oracles)) {
                const lender = await ethers.deployContract("LendingProtocol", [collateral, usdc, oracle]);
                await lender.waitForDeployment();
                await (await usdc.mint(await lender.getAddress(), liquidity)).wait();
                await (await collateral.approve(lender, collateralAmount)).wait();
                await (await lender.connect(borrower).depositCollateral(collateralAmount)).wait();
                assert.equal(await lender.availableLiquidity(), liquidity);
                assert.equal(await lender.collateralBalances(borrower.address), collateralAmount);
                assert.equal(await lender.debts(borrower.address), 0n);
                lenders.push({ name, lender: lender.connect(borrower) });
            }

            // Complete a full TWAP window without changing the AMM price.
            await (await amm.recordObservation()).wait();
            await networkHelpers.time.setNextBlockTimestamp(
                (await networkHelpers.time.latest()) + config.windowSeconds
            );
            const receipt = await (await amm.recordObservation()).wait();
            assert(receipt && receipt.status === 1);
            const block = await receipt.getBlock();
            const blockTag = block.number;
            const [average, start, end] = await twap.getTwap({ blockTag });
            const spot = await amm.getSpotPrice({ blockTag });
            assert.equal(end - start, BigInt(config.windowSeconds));
            assert.equal(end, BigInt(block.timestamp), "Latest observation must be fresh");
            assert.equal(spot, average, "Ordinary comparison requires a flat price history");

            // Read both decisions at the same block; these calls do not submit loans.
            for (const { name, lender } of lenders) {
                let outcome = "accepted";
                try {
                    await lender.borrow.staticCall(borrowAmount, { blockTag });
                } catch (error) {
                    // Record contract rejection reasons; surface RPC errors and unexpected failures.
                    if (!(error instanceof Error) || !("data" in error) || typeof error.data !== "string") {
                        throw error;
                    }
                    const revert = lender.interface.parseError(error.data);
                    if (revert?.name !== "Error") throw error;
                    outcome = String(revert.args[0]);
                }
                results.push({
                    oracle: name,
                    thresholdBps,
                    block: block.number,
                    timestamp: block.timestamp,
                    spot: ethers.formatEther(spot),
                    twap: ethers.formatEther(average),
                    start: Number(start),
                    end: Number(end),
                    outcome,
                });
            }
        } finally {
            // Each threshold starts from the same deployment state.
            await snapshot.restore();
        }
    }

    await mkdir("results/baseline", { recursive: true });
    await writeFile(
        "results/baseline/ordinary-comparison.json",
        JSON.stringify({
            chainId: chain.chainId.toString(),
            revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
            config,
            results,
        }, null, 2)
    );
    console.table(results);
}

main().catch((error) => {
    console.error("Ordinary borrowing comparison failed:", error);
    process.exitCode = 1;
});
