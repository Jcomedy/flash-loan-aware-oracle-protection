
import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

describe("ThreeMarketDefenseDemo", function () {
  const U = 10n ** 18n;
  const POOL = 100_000n * U;
  const LENDING = 500_000n * U;
  const FLASH = 1_000n * U;
  const BORROW = 1_000n * U;
  const CAPITAL = 50_000n * U;
  const SAFE = 700n * U;

  async function setup() {
    const [owner, manipulator, normalUser] =
      await ethers.getSigners();

    const col = await ethers.deployContract("MockERC20", [
      "Mock WETH", "mWETH"
    ]);

    const usd = await ethers.deployContract("MockERC20", [
      "Mock USD", "mUSD"
    ]);

    await col.waitForDeployment();
    await usd.waitForDeployment();

    const colAddress = await col.getAddress();
    const usdAddress = await usd.getAddress();

    const markets = [];
    const twaps = [];

    await (await col.mint(
      owner.address, 303_000n * U
    )).wait();

    await (await usd.mint(
      owner.address, 2_000_000n * U
    )).wait();
    // three independent simulted pools
    for (let i = 0; i < 3; i++) {
      const amm = await ethers.deployContract(
        "SimpleAMM",
        [colAddress, usdAddress, 30n]
      );

      await amm.waitForDeployment();

      await (await col.approve(
        await amm.getAddress(), POOL
      )).wait();

      await (await usd.approve(
        await amm.getAddress(), POOL
      )).wait();

      await (await amm.addLiquidity(
        POOL, POOL
      )).wait();

      const twap = await ethers.deployContract(
        "TwapOracle",
        [await amm.getAddress(), 120]
      );

      await twap.waitForDeployment();

      markets.push(amm);
      twaps.push(twap);
    }

    const spotOracle = await ethers.deployContract(
      "SpotPriceOracle",
      [await markets[0].getAddress()]
    );

    const oldDefense = await ethers.deployContract(
      "OracleAdapter",
      [await twaps[0].getAddress(), 30, 500]
    );

    const enhancedOracle = await ethers.deployContract(
      "ThreeMarketMedianOracle",
      [
        await Promise.all(
          twaps.map(t => t.getAddress())
        ),
        30,
        500
      ]
    );

    const flashLender = await ethers.deployContract(
      "MockFlashLoan",
      [usdAddress, 9n]
    );

    for (const c of [
      spotOracle,
      oldDefense,
      enhancedOracle,
      flashLender
    ]) {
      await c.waitForDeployment();
    }

    await (await usd.transfer(
      await flashLender.getAddress(),
      200_000n * U
    )).wait();

    const lenders = [];
    const attacks = [];

    // three lending configurations
    for (const oracle of [
      spotOracle,
      oldDefense,
      enhancedOracle
    ]) {
      const lending = await ethers.deployContract(
        "LendingProtocol",
        [
          colAddress,
          usdAddress,
          await oracle.getAddress()
        ]
      );

      await lending.waitForDeployment();

      await (await usd.approve(
        await lending.getAddress(),
        LENDING
      )).wait();

      await (await lending.fundLiquidity(
        LENDING
      )).wait();

      const attack = await ethers.deployContract(
        "AttackSimulation",
        [
          await flashLender.getAddress(),
          await markets[0].getAddress(),
          await lending.getAddress()
        ]
      );

      await attack.waitForDeployment();

      await (await col.approve(
        await attack.getAddress(),
        1_000n * U
      )).wait();

      await (await attack.depositCollateral(
        1_000n * U
      )).wait();

      lenders.push(lending);
      attacks.push(attack);
    }

    for (const amm of markets) {
      await (await amm.recordObservation()).wait();
    }

    await networkHelpers.time.increase(120);

    for (const amm of markets) {
      await (await amm.recordObservation()).wait();
    }

    expect(
      await enhancedOracle.getPrice()
    ).to.equal(U);

    expect(
      await oldDefense.getPrice()
    ).to.equal(U);

    return {
      owner,
      manipulator,
      normalUser,
      col,
      usd,
      markets,
      twaps,
      spotOracle,
      oldDefense,
      enhancedOracle,
      flashLender,
      lenders,
      attacks,
      usdAddress
    };
  }

  async function manipulate(
    f: Awaited<ReturnType<typeof setup>>,
    indices: number[],
    capital = CAPITAL
  ) {
    await (await f.usd.mint(
      f.manipulator.address,
      capital * BigInt(indices.length)
    )).wait();

    for (const i of indices) {
      const amm = f.markets[i];

      await (await f.usd.connect(
        f.manipulator
      ).approve(
        await amm.getAddress(),
        capital
      )).wait();

      await (await amm.connect(
        f.manipulator
      ).swap(
        f.usdAddress,
        capital,
        0n
      )).wait();
    }

    for (let i = 0; i < 10; i++) {
      await networkHelpers.time.increase(12);
    }

    for (const amm of f.markets) {
      await (await amm.recordObservation()).wait();
    }
  }

  it("normal borrowing works with three fresh market histories", async function () {
    const f = await setup();

    await (await f.col.mint(
      f.normalUser.address,
      1_000n * U
    )).wait();

    await (await f.col.connect(
      f.normalUser
    ).approve(
      await f.lenders[2].getAddress(),
      1_000n * U
    )).wait();

    await (await f.lenders[2].connect(
      f.normalUser
    ).depositCollateral(
      1_000n * U
    )).wait();

    const limit = await f.lenders[2].getBorrowLimit(
      f.normalUser.address
    );

    expect(limit).to.equal(SAFE);

    await (await f.lenders[2].connect(
      f.normalUser
    ).borrow(
      300n * U
    )).wait();

    const debt = await f.lenders[2].debts(
      f.normalUser.address
    );

    expect(debt).to.equal(300n * U);

    console.log("\n========== DEMO 1 ==========");
    console.log("NORMAL BORROWING");
    console.log("Enhanced oracle price: 1.00");
    console.log("Safe borrowing limit: 700 mUSD");
    console.log("Borrowed: 300 mUSD");
    console.log("Result: ACCEPTED");
    console.log("============================\n");
  });

  it("one manipulated market cannot inflate the median", async function () {
    const f = await setup();

    await manipulate(f, [0]);

    const prices = await Promise.all(
      f.twaps.map(async t => {
        const result = await t.getTwap();
        return result[0];
      })
    );

    expect(prices[0]).to.be.greaterThan(U);
    expect(prices[1]).to.equal(U);
    expect(prices[2]).to.equal(U);

    expect(
      await f.enhancedOracle.getPrice()
    ).to.equal(U);

    await expect(
      f.attacks[2].executeAttack(FLASH, BORROW)
    ).to.be.revertedWith(
      "Borrow exceeds LTV limit"
    );

    expect(
      await f.lenders[2].debts(
        await f.attacks[2].getAddress()
      )
    ).to.equal(0n);
  });

  it("three-way matched attack", async function () {
    const f = await setup();

    await manipulate(f, [0]);

    const medianPrice =
      await f.enhancedOracle.getPrice();

    const attackedTwap =
      (await f.twaps[0].getTwap())[0];

    const snapshot =
      await networkHelpers.takeSnapshot();

    const debts: bigint[] = [];

    for (let i = 0; i < 3; i++) {
      await snapshot.restore();

      if (i < 2) {
        await (await f.attacks[i].executeAttack(
          FLASH,
          BORROW
        )).wait();

        debts.push(
          await f.lenders[i].debts(
            await f.attacks[i].getAddress()
          )
        );
      } else {
        await expect(
          f.attacks[i].executeAttack(
            FLASH,
            BORROW
          )
        ).to.be.revertedWith(
          "Borrow exceeds LTV limit"
        );

        debts.push(
          await f.lenders[i].debts(
            await f.attacks[i].getAddress()
          )
        );
      }
    }

    expect(debts).to.deep.equal([
      BORROW,
      BORROW,
      0n
    ]);

    console.log("\n===== DEMO III: SUSTAINED ATTACK =====");
    console.log("MATCHED SUSTAINED ATTACK");
    console.log("Attacked AMM TWAP:",
      ethers.formatUnits(attackedTwap, 18));

    console.log("Independent market median:",
      ethers.formatUnits(medianPrice, 18));

    console.log("Safe reference limit: 700 mUSD");

    console.log("Spot lender debt:",
      ethers.formatUnits(debts[0], 18));

    console.log("TWAP-only lender debt:",
      ethers.formatUnits(debts[1], 18));

    console.log("Enhanced lender debt:",
      ethers.formatUnits(debts[2], 18));

    console.log("Enhanced result: ATTACK BLOCKED");
    console.log("============================\n");
  });

  it("two manipulated markets can compromise the median", async function () {
    const f = await setup();

    await manipulate(f, [0, 1]);

    const medianPrice =
      await f.enhancedOracle.getPrice();

    expect(medianPrice).to.be.greaterThan(U);

    await (await f.attacks[2].executeAttack(
      FLASH,
      BORROW
    )).wait();

    const debt = await f.lenders[2].debts(
      await f.attacks[2].getAddress()
    );

    expect(debt).to.equal(BORROW);

    console.log("\n========== DEMO 3 ==========");
    console.log("DEFENSE LIMITATION");
    console.log("Manipulated markets: 2 of 3");
    console.log("Median price:",
      ethers.formatUnits(medianPrice, 18));
    console.log("Safe reference limit: 700 mUSD");
    console.log("Protected lender debt:",
      ethers.formatUnits(debt, 18));
    console.log("Excess credit: 300 mUSD");
    console.log("Result: MULTI-MARKET MANIPULATION SUCCEEDED");
    console.log("============================\n");
  });

  it("stale observations reject new borrowing", async function () {
    const f = await setup();

    await networkHelpers.time.increase(31);

    await expect(
      f.enhancedOracle.getPrice()
    ).to.be.revertedWith(
      "Stale market observation"
    );
  });

  it("genuine price changes across all markets are accepted", async function () {
    const f = await setup();

    await manipulate(
      f,
      [0, 1, 2],
      7_000n * U
    );

    const validatedPrice =
      await f.enhancedOracle.getPrice();

    expect(validatedPrice).to.be.greaterThan(U);

    await (await f.col.mint(
      f.normalUser.address,
      1_000n * U
    )).wait();

    await (await f.col.connect(
      f.normalUser
    ).approve(
      await f.lenders[2].getAddress(),
      1_000n * U
    )).wait();

    await (await f.lenders[2].connect(
      f.normalUser
    ).depositCollateral(
      1_000n * U
    )).wait();

    await (await f.lenders[2].connect(
      f.normalUser
    ).borrow(
      300n * U
    )).wait();

    expect(
      await f.lenders[2].debts(
        f.normalUser.address
      )
    ).to.equal(300n * U);
  });
});
