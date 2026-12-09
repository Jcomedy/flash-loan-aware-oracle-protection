
import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

describe("MultiBlockAttack - prefunded baseline experiment", function () {
  const U = 10n ** 18n;
  const AMM_RESERVE = 100_000n * U;
  const LENDING_LIQUIDITY = 500_000n * U;
  const FLASH_LIQUIDITY = 200_000n * U;
  const COLLATERAL = 1_000n * U;
  const FLASH_AMOUNT = 50_000n * U;
  const BORROW_AMOUNT = 1_000n * U;
  const SAFE_LIMIT = 700n * U;


  async function deployFixture(prefund: bigint) {
    const [deployer, prefunder] = await ethers.getSigners();

    const collateral = await ethers.deployContract("MockERC20", ["Collateral Token", "COL"]);
    const usdc = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);
    await collateral.waitForDeployment();
    await usdc.waitForDeployment();

    const colAddress = await collateral.getAddress();
    const usdcAddress = await usdc.getAddress();

    const amm = await ethers.deployContract("SimpleAMM", [colAddress, usdcAddress, 30n]);
    await amm.waitForDeployment();

    const oracle = await ethers.deployContract("SpotPriceOracle", [await amm.getAddress()]);
    await oracle.waitForDeployment();

    const lending = await ethers.deployContract("LendingProtocol", [
      colAddress, usdcAddress, await oracle.getAddress()
    ]);
    await lending.waitForDeployment();

    const flashLender = await ethers.deployContract("MockFlashLoan", [usdcAddress, 9n]);
    await flashLender.waitForDeployment();

    const attack = await ethers.deployContract("AttackSimulation", [
      await flashLender.getAddress(), await amm.getAddress(), await lending.getAddress()
    ]);
    await attack.waitForDeployment();

    // the deployer will fund the protocol and the prefunder will receive only the test budget
    await (await collateral.mint(deployer.address, AMM_RESERVE + COLLATERAL)).wait();
    await (await usdc.mint(deployer.address, AMM_RESERVE + LENDING_LIQUIDITY + FLASH_LIQUIDITY)).wait();
    await (await usdc.mint(prefunder.address, prefund)).wait();

    await (await collateral.approve(await amm.getAddress(), AMM_RESERVE)).wait();
    await (await usdc.approve(await amm.getAddress(), AMM_RESERVE)).wait();
    await (await amm.addLiquidity(AMM_RESERVE, AMM_RESERVE)).wait();

    await (await usdc.approve(await lending.getAddress(), LENDING_LIQUIDITY)).wait();
    await (await lending.fundLiquidity(LENDING_LIQUIDITY)).wait();
    await (await usdc.transfer(await flashLender.getAddress(), FLASH_LIQUIDITY)).wait();


    await (await collateral.approve(await attack.getAddress(), COLLATERAL)).wait();
    await (await attack.depositCollateral(COLLATERAL)).wait();

    return { prefunder, collateral, usdc, amm, oracle, lending, flashLender, attack,
      colAddress, usdcAddress };
  }


  async function manipulateWithPrefunding(
    fixture: Awaited<ReturnType<typeof deployFixture>>,
    prefund: bigint,
    blocks: number
  ) {
    const { prefunder, collateral, usdc, amm, oracle, usdcAddress } = fixture;

    const referencePrice = await oracle.getPrice();
    expect(referencePrice).to.equal(U);

    await (await usdc.connect(prefunder).approve(await amm.getAddress(), prefund)).wait();
    await (await amm.connect(prefunder).swap(usdcAddress, prefund, 0n)).wait();

    const acquiredCollateral = await collateral.balanceOf(prefunder.address);
    const manipulatedPrice = await amm.getSpotPrice();
    expect(acquiredCollateral).to.be.greaterThan(0n);
    expect(manipulatedPrice).to.be.greaterThan(referencePrice);

    const startedAt = await networkHelpers.time.latest();
    for (let i = 0; i < blocks; i++) {
      await networkHelpers.time.increase(12);
    }
    const elapsedSeconds = (await networkHelpers.time.latest()) - startedAt;

    expect(elapsedSeconds).to.equal(blocks * 12);
    expect(await amm.getSpotPrice()).to.equal(manipulatedPrice);
    expect(await oracle.getPrice()).to.equal(manipulatedPrice);

    return { referencePrice, manipulatedPrice, acquiredCollateral, elapsedSeconds };

    
  }

  for (const capital of [10_000, 50_000, 100_000]) {
    for (const blocks of [1, 5, 10]) {
      it(`overborrows after ${capital} mUSDC prefunding for ${blocks} blocks`, async function () {
        const prefund = BigInt(capital) * U;
        const f = await deployFixture(prefund);
        const { prefunder, collateral, usdc, amm, lending, flashLender, attack } = f;

        expect(await lending.getBorrowLimit(await attack.getAddress()))
          .to.equal(SAFE_LIMIT);

        const { manipulatedPrice, acquiredCollateral, elapsedSeconds } =
          await manipulateWithPrefunding(f, prefund, blocks);

        const fee = await flashLender.calculateFee(FLASH_AMOUNT);
        const tx = await attack.executeAttack(FLASH_AMOUNT, BORROW_AMOUNT);
        const receipt = await tx.wait();
        expect(receipt?.status).to.equal(1);

        const debt = await lending.debts(await attack.getAddress());
        const excess = debt > SAFE_LIMIT ? debt - SAFE_LIMIT : 0n;
        expect(debt).to.equal(BORROW_AMOUNT);
        expect(excess).to.equal(300n * U);
        expect(await flashLender.availableLiquidity()).to.equal(FLASH_LIQUIDITY + fee);

        // reverse the earlier prefunded trade in a transaction later
        await (await collateral.connect(prefunder).approve(
          await amm.getAddress(), acquiredCollateral
        )).wait();
        await (await amm.connect(prefunder).swap(f.colAddress, acquiredCollateral, 0n)).wait();
        const returnedUSDC = await usdc.balanceOf(prefunder.address);
        const prefundingCost = prefund - returnedUSDC;


        console.log("RESULT " + JSON.stringify({
          prefundUSDC: capital,
          blocks,
          elapsedSeconds,
          spotAfterPrefund: ethers.formatUnits(manipulatedPrice, 18),
          borrowedUSDC: ethers.formatUnits(debt, 18),
          excessBorrowUSDC: ethers.formatUnits(excess, 18),
          flashFeeUSDC: ethers.formatUnits(fee, 18),
          prefundReversalCostUSDC: ethers.formatUnits(prefundingCost, 18)
        }));

      });
    }


  }

  it("keeps the earlier prefunded manipulation if the later flash attack reverts", async function () {
    const prefund = 10_000n * U;
    const f = await deployFixture(prefund);
    const { amm, oracle, lending, flashLender, attack } = f;
    await manipulateWithPrefunding(f, prefund, 5);

    const reservesBefore = await amm.getReserves();
    const priceBefore = await oracle.getPrice();

    
    await expect(attack.executeAttack(FLASH_AMOUNT, 10_000n * U))
      .to.be.revertedWith("Borrow exceeds LTV limit");

    const reservesAfter = await amm.getReserves();
    expect(reservesAfter[0]).to.equal(reservesBefore[0]);
    expect(reservesAfter[1]).to.equal(reservesBefore[1]);
    expect(await oracle.getPrice()).to.equal(priceBefore);
    expect(await lending.debts(await attack.getAddress())).to.equal(0n);
    expect(await flashLender.availableLiquidity()).to.equal(FLASH_LIQUIDITY);

    
  });

});
