// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IHistoricalOracle {
    function getUnderlyingPrice(address market)
        external view returns (uint256);
}

interface IHistoricalKeep3r {
    function quote(
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256 points
    ) external view returns (uint256, uint256);
}

interface IHistoricalEthFeed {
    function latestAnswer() external view returns (int256);
    function decimals() external view returns (uint8);
}

contract HistoricalOracleGuard {
    bool public constant isPriceOracle = true;

    address public immutable originalOracle;
    address public immutable xinvMarket;
    address public immutable keep3r;
    address public immutable ethFeed;
    address public immutable inv;
    address public immutable weth;
    uint256 public immutable maxDeviationBps;

    constructor(
        address originalOracle_,
        address xinvMarket_,
        address keep3r_,
        address ethFeed_,
        address inv_,
        address weth_,
        uint256 maxDeviationBps_
    ) {
        require(block.chainid == 31337, "LOCAL_FORK_ONLY");
        require(maxDeviationBps_ < 10000, "BAD_THRESHOLD");

        originalOracle = originalOracle_;
        xinvMarket = xinvMarket_;
        keep3r = keep3r_;
        ethFeed = ethFeed_;
        inv = inv_;
        weth = weth_;
        maxDeviationBps = maxDeviationBps_;
    }

    function getUnderlyingPrice(address market)
        external view returns (uint256)
    {
        uint256 original =
            IHistoricalOracle(originalOracle).getUnderlyingPrice(market);

        if (market != xinvMarket) {
            return original;
        }

        (uint256 invEth, uint256 referenceAge) = IHistoricalKeep3r(keep3r).quote(
            inv, 1e18, weth, 2
        );

        require(referenceAge <= 3600, "STALE_REFERENCE");

        int256 ethAnswer = IHistoricalEthFeed(ethFeed).latestAnswer();
        require(ethAnswer > 0, "BAD_ETH_PRICE");

        uint8 decimals = IHistoricalEthFeed(ethFeed).decimals();
        uint256 referencePrice = invEth * uint256(ethAnswer)
            / (10 ** uint256(decimals));

        require(referencePrice > 0, "BAD_REFERENCE");

        uint256 difference = original > referencePrice
            ? original - referencePrice
            : referencePrice - original;

        require(
            difference * 10000 <= referencePrice * maxDeviationBps,
            "ORACLE_DEVIATION"
        );

        return original;
    }
}
