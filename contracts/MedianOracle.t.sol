// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "./MockERC20.sol";
import {SimpleAMM} from "./SimpleAMM.sol";
import {TwapOracle} from "./TwapOracle.sol";
import {ThreeMarketMedianOracle} from "./ThreeMarketMedianOracle.sol";

contract MedianOracleTest is Test {
    address[3] sources;
    ThreeMarketMedianOracle oracle;
    function setUp() public {
        vm.chainId(31337);
        vm.warp(1000);
        MockERC20 col = new MockERC20("Collateral", "COL");
        MockERC20 usd = new MockERC20("USD", "USD");
        for (uint256 i; i < 3; i++) {
            SimpleAMM amm = new SimpleAMM(address(col), address(usd), 30);
            sources[i] = address(new TwapOracle(address(amm), 120));
            quote(i, 1e18, 1000);
        }
        oracle = new ThreeMarketMedianOracle(sources, 24, 500);
    }
    function quote(uint256 i, uint256 price, uint256 end) private {
        vm.mockCall(sources[i], abi.encodeWithSelector(TwapOracle.getTwap.selector), abi.encode(price, end-120, end));
    }
    function test_OneOutlyingQuoteDoesNotChangeMedian() public {
        quote(0, 12e17, 1000);
        assertEq(oracle.getPrice(), 1e18);
    }
    function test_TwoMatchingQuotesSetMedian() public {
        quote(0, 12e17, 1000);
        quote(1, 12e17, 1000);
        assertEq(oracle.getPrice(), 12e17);
    }
    function test_OneStaleSourceRejectsDespiteTwoFreshSources() public {
        quote(2, 1e18, 975);
        vm.expectRevert(bytes("Stale market observation"));oracle.getPrice();
    }
    function test_ExactFreshnessBoundaryPasses() public {
        quote(2, 1e18, 976);assertEq(oracle.getPrice(), 1e18);
    }
    function test_NoAgreeingPairRejects() public {
        quote(0, 1e18, 1000);quote(1, 12e17, 1000);quote(2, 15e17, 1000);
        vm.expectRevert(bytes("No agreeing market pair"));oracle.getPrice();
    }
    function test_ExactAgreementBoundaryPasses() public {
        quote(1, 105e16, 1000);quote(2, 15e17, 1000);assertEq(oracle.getPrice(),105e16);
    }
    function test_FutureSourceRejects() public {
        quote(2,1e18,1001);vm.expectRevert(bytes("Future observation"));oracle.getPrice();
    }
    function test_DuplicateMarketRejects() public {
        sources[2]=sources[0];vm.expectRevert(bytes("Duplicate market"));new ThreeMarketMedianOracle(sources,24,500);
    }
}
