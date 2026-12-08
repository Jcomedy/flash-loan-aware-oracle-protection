// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "./MockERC20.sol";
import {SimpleAMM} from "./SimpleAMM.sol";
import {TwapOracle} from "./TwapOracle.sol";
import {OracleAdapter} from "./OracleAdapter.sol";

contract OracleProtectionTest is Test {
    MockERC20 private collateral;
    MockERC20 private usdc;
    SimpleAMM private amm;
    TwapOracle private twap;
    OracleAdapter private adapter;

    uint256 private constant UNIT = 1e18;
    uint256 private constant START = 1000;
    uint256 private constant WINDOW = 120;
    uint256 private constant MAX_AGE = 12;

    function setUp() public {
        vm.warp(START);
        collateral = new MockERC20("Collateral Token", "COL");
        usdc = new MockERC20("Mock USDC", "mUSDC");
        amm = new SimpleAMM(address(collateral), address(usdc), 30);
        twap = new TwapOracle(address(amm), WINDOW);
        adapter = new OracleAdapter(address(twap), MAX_AGE, 1000);

        collateral.mint(address(this), 100_000 * UNIT);
        usdc.mint(address(this), 200_000 * UNIT);
        collateral.approve(address(amm), type(uint256).max);
        usdc.approve(address(amm), type(uint256).max);
        amm.addLiquidity(100_000 * UNIT, 100_000 * UNIT);
    }

    function recordFullWindow() private {
        amm.recordObservation();
        vm.warp(START + WINDOW);
        amm.recordObservation();
    }

    function test_TwapRejectsMissingHistory() public {
        vm.expectRevert(bytes("Insufficient History"));
        twap.getTwap();
    }

    function test_TwapRejectsSingleObservation() public {
        amm.recordObservation();
        vm.expectRevert(bytes("Insufficient History"));
        twap.getTwap();
    }

    function test_TwapRejectsShortHistory() public {
        amm.recordObservation();
        vm.warp(START + WINDOW - 1);
        amm.recordObservation();
        vm.expectRevert(bytes("Insufficient History"));
        twap.getTwap();
    }

    function test_TwapRejectsWindowBeforeTimestampZero() public {
        recordFullWindow();
        TwapOracle longWindow = new TwapOracle(address(amm), START + WINDOW + 1);
        vm.expectRevert(bytes("Insufficient History"));
        longWindow.getTwap();
    }

    function test_TwapAcceptsExactWindow() public {
        recordFullWindow();
        (uint256 price, uint256 start, uint256 end) = twap.getTwap();
        assertEq(price, UNIT);
        assertEq(start, START);
        assertEq(end, START + WINDOW);
    }

    function test_TwapSelectsObservationAtCutoff() public {
        amm.recordObservation();
        vm.warp(START + 60);
        amm.recordObservation();
        vm.warp(START + 180);
        amm.recordObservation();
        (, uint256 start, uint256 end) = twap.getTwap();
        assertEq(start, START + 60);
        assertEq(end, START + 180);
    }

    function test_TwapSelectsObservationBeforeCutoff() public {
        amm.recordObservation();
        vm.warp(START + 60);
        amm.recordObservation();
        vm.warp(START + 150);
        amm.recordObservation();
        (, uint256 start, uint256 end) = twap.getTwap();
        assertEq(start, START);
        assertEq(end, START + 150);
    }

    function test_TwapWeightsCompletedPriceIntervals() public {
        amm.recordObservation();
        vm.warp(START + 60);
        amm.swap(address(usdc), 20_000 * UNIT, 0);
        uint256 newPrice = amm.getSpotPrice();
        vm.warp(START + WINDOW);
        amm.recordObservation();
        (uint256 price,,) = twap.getTwap();
        assertEq(price, (UNIT * 60 + newPrice * 60) / WINDOW);
    }

    function test_SameTimestampSwapDoesNotRewriteHistory() public {
        recordFullWindow();
        amm.swap(address(usdc), 20_000 * UNIT, 0);
        amm.recordObservation();
        (uint256 price,,) = twap.getTwap();
        assertEq(amm.observationCount(), 2);
        assertEq(price, UNIT);
        assertGt(amm.getSpotPrice(), UNIT);
    }

    function test_AdapterAcceptsFreshObservation() public {
        recordFullWindow();
        assertEq(adapter.getPrice(), UNIT);
    }

    function test_AdapterAcceptsExactMaximumAge() public {
        recordFullWindow();
        vm.warp(START + WINDOW + MAX_AGE);
        assertEq(adapter.getPrice(), UNIT);
    }

    function test_AdapterRejectsStaleObservation() public {
        recordFullWindow();
        vm.warp(START + WINDOW + MAX_AGE + 1);
        vm.expectRevert(bytes("Stale observation"));
        adapter.getPrice();
    }

    function test_AdapterRejectsIncompleteHistory() public {
        amm.recordObservation();
        vm.warp(START + WINDOW - 1);
        amm.recordObservation();
        vm.expectRevert(bytes("Insufficient History"));
        adapter.getPrice();
    }

    function testFuzz_AdapterAcceptsExactDeviation(uint16 threshold) public {
        uint256 thresholdBps = bound(uint256(threshold), 1, 9999);
        recordFullWindow();
        OracleAdapter gate = new OracleAdapter(address(twap), MAX_AGE, thresholdBps);
        uint256 difference = UNIT * thresholdBps / 10_000;

        // Isolate the inclusive boundary from AMM swap rounding, on both sides.
        vm.mockCall(address(amm), abi.encodeCall(SimpleAMM.getSpotPrice, ()), abi.encode(UNIT + difference));
        assertEq(gate.getPrice(), UNIT);
        vm.mockCall(address(amm), abi.encodeCall(SimpleAMM.getSpotPrice, ()), abi.encode(UNIT - difference));
        assertEq(gate.getPrice(), UNIT);
    }

    function testFuzz_AdapterRejectsDeviationBeyondLimit(uint16 threshold) public {
        uint256 thresholdBps = bound(uint256(threshold), 1, 9999);
        recordFullWindow();
        OracleAdapter gate = new OracleAdapter(address(twap), MAX_AGE, thresholdBps);
        uint256 difference = UNIT * thresholdBps / 10_000 + 1;

        vm.mockCall(address(amm), abi.encodeCall(SimpleAMM.getSpotPrice, ()), abi.encode(UNIT + difference));
        vm.expectRevert(bytes("Price deviation is too big"));
        gate.getPrice();
        vm.mockCall(address(amm), abi.encodeCall(SimpleAMM.getSpotPrice, ()), abi.encode(UNIT - difference));
        vm.expectRevert(bytes("Price deviation is too big"));
        gate.getPrice();
    }
}
