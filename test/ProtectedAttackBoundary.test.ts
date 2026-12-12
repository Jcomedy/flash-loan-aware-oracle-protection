
import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

describe("ProtectedAttackBoundary - final validation", function () {
  const U = 10n ** 18n;
  const RESERVE = 100_000n * U;
  const LIQUIDITY = 500_000n * U;
  const FLASH_LIQUIDITY = 200_000n * U;
  const COLLATERAL = 1_000n * U;
  const SAFE_LIMIT = 700n * U;

  async function setup(
    capital: bigint,
    blocks: number,
    deviationBps = 500
  ) {
    const [owner, prefunder, user] = await ethers.getSigners();

    const col = await ethers.deployContract("MockERC20", [
      "Collateral Token", "COL"
    ]);
    const usdc = await ethers.deployContract("MockERC20", [
      "Mock USDC", "mUSDC"
    ]);
    await col.waitForDeployment();
    await usdc.waitForDeployment();

    const colAddr = await col.getAddress();
    const usdcAddr = await usdc.getAddress();

    const amm = await ethers.deployContract("SimpleAMM", [
      colAddr, usdcAddr, 30n
    ]);
    await amm.waitForDeployment();

    const spotOracle = await ethers.deployContract(
      "SpotPriceOracle", [await amm.getAddress()]
    );
    const twap = await ethers.deployContract(
      "TwapOracle", [await amm.getAddress(), 120]
    );
    await spotOracle.waitForDeployment();
    await twap.waitForDeployment();

    const adapter = await ethers.deployContract("OracleAdapter", [
      await twap.getAddress(), 240, deviationBps
    ]);
    await adapter.waitForDeployment();

    const spotLender = await ethers.deployContract("LendingProtocol", [
      colAddr, usdcAddr, await spotOracle.getAddress()
    ]);
    const protectedLender = await ethers.deployContract("LendingProtocol", [
      colAddr, usdcAddr, await adapter.getAddress()
    ]);
    const flashLender = await ethers.deployContract("MockFlashLoan", [
      usdcAddr, 9n
    ]);

    for (const c of [spotLender, protectedLender, flashLender]) {
      await c.waitForDeployment();
    }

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

    await (await col.mint(owner.address, RESERVE + 2n * COLLATERAL)).wait();
    await (await usdc.mint(
      owner.address,
      RESERVE + 2n * LIQUIDITY + FLASH_LIQUIDITY
    )).wait();

    await (await col.approve(await amm.getAddress(), RESERVE)).wait();
    await (await usdc.approve(await amm.getAddress(), RESERVE)).wait();
    await (await amm.addLiquidity(RESERVE, RESERVE)).wait();

    for (const lender of [spotLender, protectedLender]) {
      await (await usdc.approve(
        await lender.getAddress(), LIQUIDITY
      )).wait();
      await (await lender.fundLiquidity(LIQUIDITY)).wait();
    }

    await (await usdc.transfer(
      await flashLender.getAddress(), FLASH_LIQUIDITY
    )).wait();

    for (const attack of [spotAttack, protectedAttack]) {
      await (await col.approve(
        await attack.getAddress(), COLLATERAL
      )).wait();
      await (await attack.depositCollateral(COLLATERAL)).wait();
    }

    // Establish a complete 120-second price history.
    await (await amm.recordObservation()).wait();
    await networkHelpers.time.increase(120);
    await (await amm.recordObservation()).wait();

    expect((await twap.getTwap())[0]).to.equal(U);
    expect(await adapter.getPrice()).to.equal(U);

    if (capital > 0n) {
      await (await usdc.mint(prefunder.address, capital)).wait();

      await (await usdc.connect(prefunder).approve(
        await amm.getAddress(), capital
      )).wait();

      await (await amm.connect(prefunder).swap(
        usdcAddr, capital, 0n
      )).wait();

      for (let i = 0; i < blocks; i++) {
        await networkHelpers.time.increase(12);
      }

      await (await amm.recordObservation()).wait();
    }

    return {
      owner, prefunder, user,
      col, usdc, amm, twap, adapter,
      spotLender, protectedLender,
      flashLender, spotAttack, protectedAttack,
      colAddr, usdcAddr
    };
  }

  // Reproduce the final AMM swap separately.
  // Restore the state before running the real atomic attack.
  async function probeFinalSwap(
    f: Awaited<ReturnType<typeof setup>>,
    flashAmount: bigint
  ) {
    const snapshot = await networkHelpers.takeSnapshot();

    const beforeSpot = await f.amm.getSpotPrice();
    const [beforeTwap] = await f.twap.getTwap();

    const quote = await f.amm.getAmountOut(
      f.usdcAddr, flashAmount
    );

    await (await f.usdc.mint(
      f.owner.address, flashAmount
    )).wait();

    await (await f.usdc.approve(
      await f.amm.getAddress(), flashAmount
    )).wait();

    await (await f.amm.swap(
      f.usdcAddr, flashAmount, 0n
    )).wait();

    const afterSpot = await f.amm.getSpotPrice();
    const [afterTwap] = await f.twap.getTwap();

    const diff = afterSpot >= afterTwap
      ? afterSpot - afterTwap
      : afterTwap - afterSpot;

    const deviationBps = diff * 10_000n / afterTwap;

    // Independently check the post-swap reserve calculation.
    const [collateralReserve, usdcReserve] =
      await f.amm.getReserves();

    expect(afterSpot).to.equal(
      usdcReserve * U / collateralReserve
    );

    expect(quote).to.be.greaterThan(0n);
    expect(afterSpot).to.be.greaterThan(beforeSpot);
    expect(afterTwap).to.equal(beforeTwap);

    let oracleAccepted = false;

    try {
      await f.adapter.getPrice();
      oracleAccepted = true;
    } catch {
      oracleAccepted = false;
    }

    await snapshot.restore();

    return {
      beforeSpot,
      beforeTwap,
      afterSpot,
      afterTwap,
      deviationBps,
      oracleAccepted
    };
  }

  function printResult(
    name: string,
    probe: Awaited<ReturnType<typeof probeFinalSwap>>,
    outcome: string,
    debt: bigint,
    safeLimit = SAFE_LIMIT
  ) {
    const excess = debt > safeLimit ? debt - safeLimit : 0n;

    console.log("\n========== " + name + " ==========");
    console.log("Spot before final swap:",
      ethers.formatUnits(probe.beforeSpot, 18));
    console.log("TWAP before final swap:",
      ethers.formatUnits(probe.beforeTwap, 18));
    console.log("Spot at borrowing:",
      ethers.formatUnits(probe.afterSpot, 18));
    console.log("TWAP at borrowing:",
      ethers.formatUnits(probe.afterTwap, 18));
    console.log("Deviation at borrowing:",
      probe.deviationBps.toString(), "BPS");
    console.log("Oracle preview:",
      probe.oracleAccepted ? "ACCEPTED" : "REJECTED");
    console.log("Attack:", outcome);
    console.log("Outstanding debt:",
      ethers.formatUnits(debt, 18), "mUSDC");
    console.log("Excess credit:",
      ethers.formatUnits(excess, 18), "mUSDC");
    console.log("====================================\n");
  }

  it("accepts a smaller flash attack after 10k prefunding for 10 blocks", async function () {
    const f = await setup(10_000n * U, 10, 500);
    const flash = 1_000n * U;
    const borrow = 800n * U;

    const probe = await probeFinalSwap(f, flash);
    expect(probe.oracleAccepted).to.equal(true);
    expect(probe.deviationBps).to.be.at.most(500n);

    await (await f.protectedAttack.executeAttack(
      flash, borrow
    )).wait();

    const debt = await f.protectedLender.debts(
      await f.protectedAttack.getAddress()
    );

    expect(debt).to.equal(borrow);
    expect(debt - SAFE_LIMIT).to.equal(100n * U);

    printResult("10K / 10 BLOCKS / SMALL FLASH",
      probe, "SUCCESS", debt);
  });

  it("accepts sustained 50k manipulation with a smaller final flash loan", async function () {
    const f = await setup(50_000n * U, 10, 500);
    const flash = 1_000n * U;
    const borrow = 1_000n * U;

    const probe = await probeFinalSwap(f, flash);
    expect(probe.oracleAccepted).to.equal(true);

    await (await f.protectedAttack.executeAttack(
      flash, borrow
    )).wait();

    const debt = await f.protectedLender.debts(
      await f.protectedAttack.getAddress()
    );

    expect(debt).to.equal(borrow);
    expect(debt - SAFE_LIMIT).to.equal(300n * U);

    printResult("50K / 10 BLOCKS / SMALL FLASH",
      probe, "SUCCESS", debt);
  });

  it("rejects shorter manipulation at a strict threshold", async function () {
    const f = await setup(10_000n * U, 5, 500);
    const flash = 1_000n * U;
    const borrow = 800n * U;

    const probe = await probeFinalSwap(f, flash);
    expect(probe.oracleAccepted).to.equal(false);
    expect(probe.deviationBps).to.be.greaterThan(500n);

    await expect(
      f.protectedAttack.executeAttack(flash, borrow)
    ).to.be.revertedWith("Price deviation is too big");

    const debt = await f.protectedLender.debts(
      await f.protectedAttack.getAddress()
    );

    expect(debt).to.equal(0n);

    printResult("10K / 5 BLOCKS / SMALL FLASH",
      probe, "REJECTED", debt);
  });

  it("rejects a large final flash loan despite sustained prefunding", async function () {
    const f = await setup(50_000n * U, 10, 500);
    const flash = 50_000n * U;
    const borrow = 1_000n * U;

    const probe = await probeFinalSwap(f, flash);
    expect(probe.oracleAccepted).to.equal(false);
    expect(probe.deviationBps).to.be.greaterThan(500n);

    await expect(
      f.protectedAttack.executeAttack(flash, borrow)
    ).to.be.revertedWith("Price deviation is too big");

    const debt = await f.protectedLender.debts(
      await f.protectedAttack.getAddress()
    );

    expect(debt).to.equal(0n);

    printResult("50K / 10 BLOCKS / LARGE FLASH",
      probe, "REJECTED", debt);
  });

  it("compares baseline and protected outcomes from identical state", async function () {
    const f = await setup(50_000n * U, 10, 500);
    const flash = 1_000n * U;
    const borrow = 1_000n * U;

    const snapshot = await networkHelpers.takeSnapshot();

    await (await f.spotAttack.executeAttack(
      flash, borrow
    )).wait();

    const baselineDebt = await f.spotLender.debts(
      await f.spotAttack.getAddress()
    );

    expect(baselineDebt).to.equal(borrow);

    await snapshot.restore();

    await (await f.protectedAttack.executeAttack(
      flash, borrow
    )).wait();

    const protectedDebt = await f.protectedLender.debts(
      await f.protectedAttack.getAddress()
    );

    expect(protectedDebt).to.equal(borrow);

    console.log("\nMATCHED BASELINE VS PROTECTED");
    console.log("Baseline debt:",
      ethers.formatUnits(baselineDebt, 18));
    console.log("Protected debt:",
      ethers.formatUnits(protectedDebt, 18));
    console.log("Reference safe limit: 700");
    console.log("Both lenders admit excess credit in this scenario.\n");
  });

  it("rejects a sudden legitimate price change then recovers", async function () {
    const f = await setup(0n, 0, 500);
    const trade = 7_000n * U;

    await (await f.usdc.mint(
      f.prefunder.address, trade
    )).wait();

    await (await f.usdc.connect(f.prefunder).approve(
      await f.amm.getAddress(), trade
    )).wait();

    await (await f.amm.connect(f.prefunder).swap(
      f.usdcAddr, trade, 0n
    )).wait();

    await expect(
      f.adapter.getPrice()
    ).to.be.revertedWith("Price deviation is too big");

    // Maintain the new price without additional trades.
    await networkHelpers.time.increase(120);
    await (await f.amm.recordObservation()).wait();

    const recoveredPrice = await f.adapter.getPrice();
    expect(recoveredPrice).to.be.greaterThan(U);

    // A legitimate user can now borrow.
    await (await f.col.mint(
      f.user.address, COLLATERAL
    )).wait();

    await (await f.col.connect(f.user).approve(
      await f.protectedLender.getAddress(), COLLATERAL
    )).wait();

    await (await f.protectedLender.connect(f.user)
      .depositCollateral(COLLATERAL)).wait();

    await (await f.protectedLender.connect(f.user)
      .borrow(300n * U)).wait();

    expect(
      await f.protectedLender.debts(f.user.address)
    ).to.equal(300n * U);

    console.log("\nLEGITIMATE PRICE CHANGE");
    console.log("Initially rejected by strict deviation rule.");
    console.log("Borrowing accepted after TWAP catches up.");
    console.log("Recovered oracle price:",
      ethers.formatUnits(recoveredPrice, 18));
  });
});
