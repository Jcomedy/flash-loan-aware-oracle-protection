
import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.connect();

describe("AttackSimulation - local flash-loan experiment", function () {
  const U = 10n ** 18n;
  const AMM_LIQUIDITY = 100_000n * U;
  const LENDING_LIQUIDITY = 500_000n * U;
  const FLASH_LIQUIDITY = 200_000n * U;
  const COLLATERAL = 1_000n * U;
  const FLASH_AMOUNT = 50_000n * U;
  const EXCESSIVE_BORROW = 1_000n * U;
  const REFERENCE_SAFE_LIMIT = 700n * U;

  async function deployFixture() {
    const [owner, stranger] = await ethers.getSigners();

    const collateral = await ethers.deployContract("MockERC20", [
      "Collateral Token", "COL"
    ]);
    const usdc = await ethers.deployContract("MockERC20", [
      "Mock USDC", "mUSDC"
    ]);
    await collateral.waitForDeployment();
    await usdc.waitForDeployment();

    const collateralAddress = await collateral.getAddress();
    const usdcAddress = await usdc.getAddress();

    const amm = await ethers.deployContract("SimpleAMM", [
      collateralAddress, usdcAddress, 30n
    ]);
    await amm.waitForDeployment();

    const oracle = await ethers.deployContract("SpotPriceOracle", [
      await amm.getAddress()
    ]);
    await oracle.waitForDeployment();

    const lending = await ethers.deployContract("LendingProtocol", [
      collateralAddress, usdcAddress, await oracle.getAddress()
    ]);
    await lending.waitForDeployment();

    const flashLender = await ethers.deployContract("MockFlashLoan", [
      usdcAddress, 9n
    ]);
    await flashLender.waitForDeployment();

    const attack = await ethers.deployContract("AttackSimulation", [
      await flashLender.getAddress(),
      await amm.getAddress(),
      await lending.getAddress()
    ]);
    await attack.waitForDeployment();

    await (await collateral.mint(owner.address, 200_000n * U)).wait();
    await (await usdc.mint(owner.address, 1_000_000n * U)).wait();

    await (await collateral.approve(await amm.getAddress(), AMM_LIQUIDITY)).wait();
    await (await usdc.approve(await amm.getAddress(), AMM_LIQUIDITY)).wait();
    await (await amm.addLiquidity(AMM_LIQUIDITY, AMM_LIQUIDITY)).wait();

    await (await usdc.approve(await lending.getAddress(), LENDING_LIQUIDITY)).wait();
    await (await lending.fundLiquidity(LENDING_LIQUIDITY)).wait();

    await (await usdc.transfer(await flashLender.getAddress(), FLASH_LIQUIDITY)).wait();

    return { owner, stranger, collateral, usdc, amm, oracle, lending, flashLender, attack };
  }

  async function depositCollateral(
    collateral: Awaited<ReturnType<typeof deployFixture>>["collateral"],
    attack: Awaited<ReturnType<typeof deployFixture>>["attack"]
  ) {
    await (await collateral.approve(await attack.getAddress(), COLLATERAL)).wait();
    await (await attack.depositCollateral(COLLATERAL)).wait();
  }

  it("deposits collateral into the lending position", async function () {
    const { collateral, lending, attack } = await deployFixture();
    await depositCollateral(collateral, attack);

    const [collateralAmount, debt] = await lending.getPosition(await attack.getAddress());
    expect(collateralAmount).to.equal(COLLATERAL);
    expect(debt).to.equal(0n);
  });

  it("completes a baseline attack, repays the flash loan, and overborrows", async function () {
    const { collateral, usdc, amm, lending, flashLender, attack } = await deployFixture();
    await depositCollateral(collateral, attack);

    expect(await amm.getSpotPrice()).to.equal(U);
    expect(await lending.getBorrowLimit(await attack.getAddress()))
      .to.equal(REFERENCE_SAFE_LIMIT);

    const expectedFee = await flashLender.calculateFee(FLASH_AMOUNT);
    expect(expectedFee).to.equal(45n * U);

    await expect(attack.executeAttack(FLASH_AMOUNT, EXCESSIVE_BORROW))
      .to.emit(attack, "AttackExecuted");

    const [, debt] = await lending.getPosition(await attack.getAddress());
    expect(debt).to.equal(EXCESSIVE_BORROW);
    expect(debt - REFERENCE_SAFE_LIMIT).to.equal(300n * U);
    expect(await flashLender.availableLiquidity())
      .to.equal(FLASH_LIQUIDITY + expectedFee);
    expect(await lending.availableLiquidity())
      .to.equal(LENDING_LIQUIDITY - EXCESSIVE_BORROW);
    expect(await usdc.balanceOf(await attack.getAddress())).to.be.greaterThan(0n);
  });

  it("reverts the whole transaction if borrowing exceeds the manipulated LTV", async function () {
    const { collateral, amm, lending, flashLender, attack } = await deployFixture();
    await depositCollateral(collateral, attack);

    const reservesBefore = await amm.getReserves();

    await expect(attack.executeAttack(FLASH_AMOUNT, 2_000n * U))
      .to.be.revertedWith("Borrow exceeds LTV limit");

    const reservesAfter = await amm.getReserves();
    expect(reservesAfter[0]).to.equal(reservesBefore[0]);
    expect(reservesAfter[1]).to.equal(reservesBefore[1]);
    expect(await lending.debts(await attack.getAddress())).to.equal(0n);
    expect(await flashLender.availableLiquidity()).to.equal(FLASH_LIQUIDITY);
  });

  it("reverts the whole transaction if flash-loan repayment is insufficient", async function () {
    const { collateral, amm, lending, flashLender, attack } = await deployFixture();
    await depositCollateral(collateral, attack);

    const reservesBefore = await amm.getReserves();

    await expect(attack.executeAttack(FLASH_AMOUNT, 1n * U))
      .to.be.revertedWith("Insufficient flash repayment");

    const reservesAfter = await amm.getReserves();
    expect(reservesAfter[0]).to.equal(reservesBefore[0]);
    expect(reservesAfter[1]).to.equal(reservesBefore[1]);
    expect(await lending.debts(await attack.getAddress())).to.equal(0n);
    expect(await lending.availableLiquidity()).to.equal(LENDING_LIQUIDITY);
    expect(await flashLender.availableLiquidity()).to.equal(FLASH_LIQUIDITY);
  });

  it("rejects unauthorized attack execution and callbacks", async function () {
    const { stranger, attack } = await deployFixture();

    await expect(
      attack.connect(stranger).executeAttack(FLASH_AMOUNT, EXCESSIVE_BORROW)
    ).to.be.revertedWithCustomError(attack, "OwnableUnauthorizedAccount")
      .withArgs(stranger.address);

    await expect(
      attack.connect(stranger).onFlashLoan(FLASH_AMOUNT, 0n, "0x")
    ).to.be.revertedWith("Unauthorized callback");
  });

  it("rejects zero-amount attack requests", async function () {
    const { attack } = await deployFixture();

    await expect(attack.executeAttack(0n, EXCESSIVE_BORROW))
      .to.be.revertedWith("Invalid flash amount");
    await expect(attack.executeAttack(FLASH_AMOUNT, 0n))
      .to.be.revertedWith("Invalid borrow amount");
  });

  it("allows debt repayment and collateral withdrawal after an attack", async function () {
    const { owner, collateral, usdc, lending, attack } = await deployFixture();
    await depositCollateral(collateral, attack);
    await (await attack.executeAttack(FLASH_AMOUNT, EXCESSIVE_BORROW)).wait();

    await (await usdc.approve(await attack.getAddress(), EXCESSIVE_BORROW)).wait();
    await (await attack.repayDebt(EXCESSIVE_BORROW)).wait();
    expect(await lending.debts(await attack.getAddress())).to.equal(0n);

    const ownerBalanceBefore = await collateral.balanceOf(owner.address);
    await (await attack.withdrawCollateral(COLLATERAL)).wait();

    expect(await lending.collateralBalances(await attack.getAddress())).to.equal(0n);
    expect(await collateral.balanceOf(owner.address))
      .to.equal(ownerBalanceBefore + COLLATERAL);
  });
});
