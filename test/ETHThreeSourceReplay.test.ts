
import { expect } from "chai";
import { network } from "hardhat";
import { readFileSync } from "node:fs";


type TestNetwork = Awaited<ReturnType<typeof network.create>>;

let ethers: TestNetwork["ethers"];
let networkHelpers: TestNetwork["networkHelpers"];


describe("ETHThreeSourceReplay", function () {

  before(async function () {
    const connection = await network.create();
    ethers = connection.ethers;
    networkHelpers = connection.networkHelpers;
  });

  const U = 10n ** 18n;

  const data = JSON.parse(
    readFileSync("data/eth-three-sources.json", "utf8")
  );

  const observations = data.observations as {
    timestamp: number;
    coinbase: number;
    kraken: number;
    chainlink: number;
    median: number;
  }[];

  it("replays three historical ETH feeds and tests local manipulation", async function () {
    expect(observations.length).to.be.at.least(10);

    const [owner, user] = await ethers.getSigners();

    const weth = await ethers.deployContract(
      "MockERC20", ["Mock WETH", "mWETH"]
    );

    const usd = await ethers.deployContract(
      "MockERC20", ["Mock USD", "mUSD"]
    );

    await weth.waitForDeployment();
    await usd.waitForDeployment();

    const wethAddress = await weth.getAddress();
    const usdAddress = await usd.getAddress();

    await (await weth.mint(
      owner.address, 100_000n * U
    )).wait();

    await (await usd.mint(
      owner.address, 30_000_000n * U
    )).wait();

    const markets = [];
    const twaps = [];
    const keys = [
      "coinbase",
      "kraken",
      "chainlink"
    ] as const;

    // Create three local pools with different real-data prices.
    for (const key of keys) {
      const amm = await ethers.deployContract(
        "SimpleAMM",
        [wethAddress, usdAddress, 30n]
      );

      await amm.waitForDeployment();

      const wethAmount = 1_000n * U;
      const usdAmount = ethers.parseUnits(
        (observations[0][key] * 1000).toFixed(6),
        18
      );

      await (await weth.approve(
        await amm.getAddress(), ethers.MaxUint256
      )).wait();

      await (await usd.approve(
        await amm.getAddress(), ethers.MaxUint256
      )).wait();

      await (await amm.addLiquidity(
        wethAmount, usdAmount
      )).wait();

      const twap = await ethers.deployContract(
        "TwapOracle",
        [await amm.getAddress(), 120]
      );

      await twap.waitForDeployment();
      await (await amm.recordObservation()).wait();

      markets.push(amm);
      twaps.push(twap);
    }

    // Move each market toward its own recorded price.
    // These are LOCAL swaps, not historical exchange trades.
    for (const row of observations.slice(1)) {
      await networkHelpers.time.increase(300);

      for (let i = 0; i < 3; i++) {
        const amm = markets[i];
        const target = row[keys[i]];

        const current = Number(
          ethers.formatUnits(
            await amm.getSpotPrice(), 18
          )
        );

        const [x, y] = await amm.getReserves();

        const reserveETH = Number(
          ethers.formatUnits(x, 18)
        );

        const reserveUSD = Number(
          ethers.formatUnits(y, 18)
        );

        if (target > current) {
          const amount =
            reserveUSD *
            (Math.sqrt(target / current) - 1) /
            0.997;

          if (amount > 1e-7) {
            await (await amm.swap(
              usdAddress,
              ethers.parseUnits(
                amount.toFixed(8), 18
              ),
              0n
            )).wait();
          }
        } else if (target < current) {
          const amount =
            reserveETH *
            (Math.sqrt(current / target) - 1) /
            0.997;

          if (amount > 1e-9) {
            await (await amm.swap(
              wethAddress,
              ethers.parseUnits(
                amount.toFixed(10), 18
              ),
              0n
            )).wait();
          }
        }

        await (await amm.recordObservation()).wait();

        const actual = Number(
          ethers.formatUnits(
            await amm.getSpotPrice(), 18
          )
        );

        expect(
          Math.abs(actual - target) / target
        ).to.be.lessThan(0.002);
      }
    }

    const median = await ethers.deployContract(
      "ThreeMarketMedianOracle",
      [
        await Promise.all(
          twaps.map(t => t.getAddress())
        ),
        60,
        500
      ]
    );

    await median.waitForDeployment();

    const spot = await ethers.deployContract(
      "SpotPriceOracle",
      [await markets[0].getAddress()]
    );

    const flash = await ethers.deployContract(
      "MockFlashLoan",
      [usdAddress, 9n]
    );

    await spot.waitForDeployment();
    await flash.waitForDeployment();

    await (await usd.transfer(
      await flash.getAddress(),
      500_000n * U
    )).wait();

    const lenders = [];
    const attackers = [];

    for (const oracle of [spot, median]) {
      const lending = await ethers.deployContract(
        "LendingProtocol",
        [
          wethAddress,
          usdAddress,
          await oracle.getAddress()
        ]
      );

      await lending.waitForDeployment();

      await (await usd.approve(
        await lending.getAddress(),
        1_000_000n * U
      )).wait();

      await (await lending.fundLiquidity(
        1_000_000n * U
      )).wait();

      const attack = await ethers.deployContract(
        "AttackSimulation",
        [
          await flash.getAddress(),
          await markets[0].getAddress(),
          await lending.getAddress()
        ]
      );

      await attack.waitForDeployment();

      await (await weth.approve(
        await attack.getAddress(), U
      )).wait();

      await (await attack.depositCollateral(U)).wait();

      // Simulated prefunding for flash-loan trading costs.
      await (await usd.transfer(
        await attack.getAddress(),
        10_000n * U
      )).wait();

      lenders.push(lending);
      attackers.push(attack);
    }

    const reference = await median.getPrice();
    const safeLimit = reference * 7n / 10n;

    const attemptedBorrow = safeLimit + 100n * U;
    const flashAmount = 200_000n * U;

    // Identical starting state for both lending outcomes.
    const snapshot = await networkHelpers.takeSnapshot();

    await (await attackers[0].executeAttack(
      flashAmount, attemptedBorrow
    )).wait();

    const baselineDebt = await lenders[0].debts(
      await attackers[0].getAddress()
    );

    expect(baselineDebt).to.equal(attemptedBorrow);

    await snapshot.restore();

    await expect(
      attackers[1].executeAttack(
        flashAmount, attemptedBorrow
      )
    ).to.be.revertedWith("Borrow exceeds LTV limit");

    const protectedDebt = await lenders[1].debts(
      await attackers[1].getAddress()
    );

    expect(protectedDebt).to.equal(0n);

    // Confirm normal borrowing succeeds under real-data pricing.
    await (await weth.mint(user.address, U)).wait();

    await (await weth.connect(user).approve(
      await lenders[1].getAddress(), U
    )).wait();

    await (await lenders[1].connect(user)
      .depositCollateral(U)).wait();

    await (await lenders[1].connect(user)
      .borrow(300n * U)).wait();

    expect(
      await lenders[1].debts(user.address)
    ).to.equal(300n * U);

    console.log("\n===== THREE REAL ETH DATA SOURCES =====");
    console.log("Coinbase:", observations.at(-1)?.coinbase);
    console.log("Kraken:", observations.at(-1)?.kraken);
    console.log("Chainlink:", observations.at(-1)?.chainlink);

    console.log(
      "Validated median TWAP:",
      ethers.formatUnits(reference, 18)
    );

    console.log(
      "Reference safe limit:",
      ethers.formatUnits(safeLimit, 18)
    );

    console.log(
      "Spot lender debt:",
      ethers.formatUnits(baselineDebt, 18)
    );

    console.log(
      "Enhanced lender debt:",
      ethers.formatUnits(protectedDebt, 18)
    );

    console.log("Normal borrowing: ACCEPTED");
    console.log("Manipulated borrowing: REJECTED");
    console.log("Attack transactions: LOCAL HARDHAT ONLY");
    console.log("======================================\n");
  });
});
