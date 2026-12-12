
import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

describe("ProtectedMultiBlock - matched oracle attacks", function () {
  const U = 10n ** 18n;
  const AMM_RESERVE = 100_000n * U;
  const LENDING_LIQUIDITY = 500_000n * U;
  const FLASH_LIQUIDITY = 200_000n * U;
  const COLLATERAL = 1_000n * U;
  const FLASH_AMOUNT = 50_000n * U;
  const BORROW_AMOUNT = 1_000n * U;
  const SAFE_LIMIT = 700n * U;

  async function deployFixture(deviationBps: number) {
    const [owner, prefunder, regularUser] = await ethers.getSigners();

    const collateral = await ethers.deployContract("MockERC20", [
      "Collateral Token", "COL"
    ]);
    const usdc = await ethers.deployContract("MockERC20", [
      "Mock USDC", "mUSDC"
    ]);
    await collateral.waitForDeployment();
    await usdc.waitForDeployment();

    const colAddress = await collateral.getAddress();
    const usdcAddress = await usdc.getAddress();

    const amm = await ethers.deployContract("SimpleAMM", [
      colAddress, usdcAddress, 30n
    ]);
    await amm.waitForDeployment();

    const spotOracle = await ethers.deployContract("SpotPriceOracle", [
      await amm.getAddress()
    ]);
    const twapOracle = await ethers.deployContract("TwapOracle", [
      await amm.getAddress(), 120
    ]);
    await spotOracle.waitForDeployment();
    await twapOracle.waitForDeployment();

    const adapter = await ethers.deployContract("OracleAdapter", [
      await twapOracle.getAddress(), 240, deviationBps
    ]);
    await adapter.waitForDeployment();

    const spotLender = await ethers.deployContract("LendingProtocol", [
      colAddress, usdcAddress, await spotOracle.getAddress()
    ]);
    const protectedLender = await ethers.deployContract("LendingProtocol", [
      colAddress, usdcAddress, await adapter.getAddress()
    ]);
    const flashLender = await ethers.deployContract("MockFlashLoan", [
      usdcAddress, 9n
    ]);

    await spotLender.waitForDeployment();
    await protectedLender.waitForDeployment();
    await flashLender.waitForDeployment();

    const spotAttack = await ethers.deployContract("AttackSimulation", [
      await flashLender.getAddress(),
      await amm.getAddress(),
      await spotLender.getAddress()
    ]);
    const protectedAttack = await ethers.deployContract("AttackSimulation", [
      await flashLender.getAddress(),
      await amm.getAddress(),
      await protectedLender.getAddress()
    ]);
    await spotAttack.waitForDeployment();
    await protectedAttack.waitForDeployment();

    await (await collateral.mint(
      owner.address, AMM_RESERVE + 2n * COLLATERAL
    )).wait();
    await (await usdc.mint(
      owner.address,
      AMM_RESERVE + 2n * LENDING_LIQUIDITY + FLASH_LIQUIDITY
    )).wait();

    await (await collateral.approve(
      await amm.getAddress(), AMM_RESERVE
    )).wait();
    await (await usdc.approve(
      await amm.getAddress(), AMM_RESERVE
    )).wait();
    await (await amm.addLiquidity(AMM_RESERVE, AMM_RESERVE)).wait();

    for (const lender of [spotLender, protectedLender]) {
      await (await usdc.approve(
        await lender.getAddress(), LENDING_LIQUIDITY
      )).wait();
      await (await lender.fundLiquidity(LENDING_LIQUIDITY)).wait();
    }

    await (await usdc.transfer(
      await flashLender.getAddress(), FLASH_LIQUIDITY
    )).wait();

    for (const attack of [spotAttack, protectedAttack]) {
      await (await collateral.approve(
        await attack.getAddress(), COLLATERAL
      )).wait();
      await (await attack.depositCollateral(COLLATERAL)).wait();
    }

    // Build a full 120-second history at the reference price.
    await (await amm.recordObservation()).wait();
    await networkHelpers.time.increase(120);
    await (await amm.recordObservation()).wait();

    expect((await twapOracle.getTwap())[0]).to.equal(U);
    expect(await adapter.getPrice()).to.equal(U);

    expect(
      await spotLender.getBorrowLimit(await spotAttack.getAddress())
    ).to.equal(SAFE_LIMIT);

    expect(
      await protectedLender.getBorrowLimit(
        await protectedAttack.getAddress()
      )
    ).to.equal(SAFE_LIMIT);

    return {
      owner, prefunder, regularUser,
      collateral, usdc, amm, spotOracle,
      twapOracle, adapter, spotLender,
      protectedLender, flashLender,
      spotAttack, protectedAttack,
      colAddress, usdcAddress
    };
  }

  async function attempt(
    attack: Awaited<ReturnType<typeof deployFixture>>["spotAttack"]
  ) {
    try {
      const tx = await attack.executeAttack(
        FLASH_AMOUNT, BORROW_AMOUNT
      );
      const receipt = await tx.wait();

      return {
        outcome: "success",
        gasUsed: receipt?.gasUsed.toString() ?? null
      };
    } catch (error) {
      const message = String(error);

      if (message.includes("Price deviation is too big")) {
        return { outcome: "rejected_deviation", gasUsed: null };
      }
      if (message.includes("Stale observation")) {
        return { outcome: "rejected_stale", gasUsed: null };
      }
      if (message.includes("Insufficient History")) {
        return { outcome: "rejected_history", gasUsed: null };
      }

      return {
        outcome: "unexpected_failure: " + message,
        gasUsed: null
      };
    }
  }

  it("allows an ordinary protected loan with fresh history", async function () {
    const f = await deployFixture(1000);

    await (await f.collateral.mint(
      f.regularUser.address, COLLATERAL
    )).wait();

    await (await f.collateral.connect(f.regularUser).approve(
      await f.protectedLender.getAddress(), COLLATERAL
    )).wait();

    await (await f.protectedLender.connect(
      f.regularUser
    ).depositCollateral(COLLATERAL)).wait();

    await (await f.protectedLender.connect(
      f.regularUser
    ).borrow(300n * U)).wait();

    expect(
      await f.protectedLender.debts(f.regularUser.address)
    ).to.equal(300n * U);
  });

  it("rejects an atomic manipulation while baseline lending overborrows", async function () {
    const f = await deployFixture(1000);
    const snapshot = await networkHelpers.takeSnapshot();

    const protectedResult = await attempt(f.protectedAttack);
    expect(protectedResult.outcome).to.equal("rejected_deviation");

    expect(
      await f.protectedLender.debts(
        await f.protectedAttack.getAddress()
      )
    ).to.equal(0n);

    await snapshot.restore();

    const baselineResult = await attempt(f.spotAttack);
    expect(baselineResult.outcome).to.equal("success");

    expect(
      await f.spotLender.debts(await f.spotAttack.getAddress())
    ).to.equal(BORROW_AMOUNT);
  });

  // Compare the matched states under all of the parameter combinations

  for (const capital of [10_000, 50_000, 100_000]) {
    for (const blocks of [1, 5, 10]) {
      for (const deviationBps of [500, 1000, 2000]) {
        it(`compares ${capital} mUSDC, ${blocks} blocks, ${deviationBps / 100}% deviation`, async function () {
          const f = await deployFixture(deviationBps);
          const prefund = BigInt(capital) * U;

          await (await f.usdc.mint(
            f.prefunder.address, prefund
          )).wait();

          await (await f.usdc.connect(f.prefunder).approve(
            await f.amm.getAddress(), prefund
          )).wait();

          await (await f.amm.connect(f.prefunder).swap(
            f.usdcAddress, prefund, 0n
          )).wait();

          const manipulatedAt = await networkHelpers.time.latest();

          for (let i = 0; i < blocks; i++) {
            await networkHelpers.time.increase(12);
          }

          await (await f.amm.recordObservation()).wait();

          const elapsed =
            (await networkHelpers.time.latest()) - manipulatedAt;

          const spot = await f.amm.getSpotPrice();
          const [twap, start, end] = await f.twapOracle.getTwap();

          expect(spot).to.be.greaterThan(U);
          expect(twap).to.be.greaterThan(0n);

          const difference =
            spot >= twap ? spot - twap : twap - spot;

          const deviation = (difference * 10_000n) / twap;

          const snapshot = await networkHelpers.takeSnapshot();

          const protectedResult = await attempt(f.protectedAttack);

          const protectedDebt = await f.protectedLender.debts(
            await f.protectedAttack.getAddress()
          );

          if (protectedResult.outcome === "success") {
            expect(protectedDebt).to.equal(BORROW_AMOUNT);
          } else {
            expect(protectedResult.outcome)
              .to.equal("rejected_deviation");
            expect(protectedDebt).to.equal(0n);
          }

          await snapshot.restore();

          const baselineResult = await attempt(f.spotAttack);
          expect(baselineResult.outcome).to.equal("success");

          const baselineDebt = await f.spotLender.debts(
            await f.spotAttack.getAddress()
          );
          expect(baselineDebt).to.equal(BORROW_AMOUNT);

          console.log("COMPARE " + JSON.stringify({
            capitalUSDC: capital,
            durationBlocks: blocks,
            elapsedSeconds: elapsed,
            deviationThresholdPercent: deviationBps / 100,
            spotPrice: ethers.formatUnits(spot, 18),
            twapPrice: ethers.formatUnits(twap, 18),
            observedDeviationBps: deviation.toString(),
            observationStart: start.toString(),
            observationEnd: end.toString(),
            baseline: baselineResult.outcome,
            baselineExcessUSDC: ethers.formatUnits(
              baselineDebt - SAFE_LIMIT, 18
            ),
            protected: protectedResult.outcome,
            protectedExcessUSDC: ethers.formatUnits(
              protectedDebt > SAFE_LIMIT
                ? protectedDebt - SAFE_LIMIT
                : 0n,
              18
            ),
            baselineGasUsed: baselineResult.gasUsed,
            protectedGasUsed: protectedResult.gasUsed
          }));
        });
      }
    }
  }
});
