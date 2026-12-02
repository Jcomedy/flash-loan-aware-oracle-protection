
import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.connect();

describe("MockERC20", function () {

    async function deployTokenFixture() {
        const [owner, user, spender] =
            await ethers.getSigners();

        const collateral = await ethers.deployContract(
            "MockERC20",
            ["Collateral Token", "COL"]
        );

        const usdc = await ethers.deployContract(
            "MockERC20",
            ["Mock USDC", "mUSDC"]
        );

        await collateral.waitForDeployment();
        await usdc.waitForDeployment();

        return {
            owner,
            user,
            spender,
            collateral,
            usdc
        };
    }

    // Test 1: Collateral token deployment
    it("Should deploy the collateral token correctly", async function () {
        const { collateral } = await deployTokenFixture();

        expect(await collateral.name())
            .to.equal("Collateral Token");

        expect(await collateral.symbol())
            .to.equal("COL");

        expect(await collateral.decimals())
            .to.equal(18n);

        expect(await collateral.totalSupply())
            .to.equal(0n);
    });

    // Test 2: Mock USDC deployment
    it("Should deploy Mock USDC correctly", async function () {
        const { collateral, usdc } =
            await deployTokenFixture();

        expect(await usdc.name())
            .to.equal("Mock USDC");

        expect(await usdc.symbol())
            .to.equal("mUSDC");

        expect(await usdc.decimals())
            .to.equal(18n);

        expect(await usdc.totalSupply())
            .to.equal(0n);

        expect(await collateral.getAddress())
            .to.not.equal(await usdc.getAddress());
    });

    // Test 3: Owner minting
    it("Should allow the owner to mint tokens", async function () {
        const { owner, collateral, usdc } =
            await deployTokenFixture();

        const amount = ethers.parseUnits("1000", 18);

        await (
            await collateral.mint(owner.address, amount)
        ).wait();

        expect(await collateral.balanceOf(owner.address))
            .to.equal(amount);

        expect(await collateral.totalSupply())
            .to.equal(amount);

        expect(await usdc.balanceOf(owner.address))
            .to.equal(0n);
    });

    // Test 4: Token transfer
    it("Should transfer tokens between accounts", async function () {
        const { owner, user, collateral } =
            await deployTokenFixture();

        await (
            await collateral.mint(
                owner.address,
                ethers.parseUnits("1000", 18)
            )
        ).wait();

        await (
            await collateral.transfer(
                user.address,
                ethers.parseUnits("100", 18)
            )
        ).wait();

        expect(await collateral.balanceOf(user.address))
            .to.equal(ethers.parseUnits("100", 18));

        expect(await collateral.balanceOf(owner.address))
            .to.equal(ethers.parseUnits("900", 18));
    });

    // Test 5: Unauthorized minting
    it("Should reject minting by a non-owner", async function () {
        const { user, usdc } =
            await deployTokenFixture();

        await expect(
            usdc.connect(user).mint(
                user.address,
                ethers.parseUnits("1000", 18)
            )
        ).to.be.revertedWithCustomError(
            usdc,
            "OwnableUnauthorizedAccount"
        ).withArgs(user.address);

        expect(await usdc.totalSupply())
            .to.equal(0n);
    });

    // Test 6: Token approval and transferFrom
    it("Should support approve and transferFrom", async function () {
        const { owner, user, spender, collateral } =
            await deployTokenFixture();

        await (
            await collateral.mint(
                owner.address,
                ethers.parseUnits("1000", 18)
            )
        ).wait();

        await (
            await collateral.approve(
                spender.address,
                ethers.parseUnits("200", 18)
            )
        ).wait();

        expect(
            await collateral.allowance(
                owner.address,
                spender.address
            )
        ).to.equal(ethers.parseUnits("200", 18));

        await (
            await collateral.connect(spender).transferFrom(
                owner.address,
                user.address,
                ethers.parseUnits("100", 18)
            )
        ).wait();

        expect(await collateral.balanceOf(user.address))
            .to.equal(ethers.parseUnits("100", 18));

        expect(await collateral.balanceOf(owner.address))
            .to.equal(ethers.parseUnits("900", 18));

        expect(
            await collateral.allowance(
                owner.address,
                spender.address
            )
        ).to.equal(ethers.parseUnits("100", 18));
    });
});