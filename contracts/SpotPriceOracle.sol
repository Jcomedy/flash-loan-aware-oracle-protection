
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./interfaces/IPriceOracle.sol";

/**
 * @title IAMMSpotPrice
 * @notice Minimal interface for reading the AMM spot price.
 */
interface IAMMSpotPrice {

    function getSpotPrice()
        external
        view
        returns (uint256);
}

/**
 * @title SpotPriceOracle
 * @notice Spot price provider for the baseline lending system.
 * @dev Intended exclusively for controlled local experiments.
 *      Does not implement TWAP or additional oracle safeguards.
 */
contract SpotPriceOracle is IPriceOracle {

    // Price scale shared by all oracle implementations.
    uint256 public constant PRICE_SCALE = 1e18;

    // Address of the AMM supplying the spot price.
    IAMMSpotPrice public immutable amm;

    /**
     * @notice Initializes the spot price oracle.
     * @param amm_ Address of the SimpleAMM contract.
     */
    constructor(address amm_) {

        require(
            amm_ != address(0),
            "Invalid AMM address"
        );

        require(
            amm_.code.length > 0,
            "AMM must be a contract"
        );

        amm = IAMMSpotPrice(amm_);
    }

    /**
     * @notice Returns the current AMM spot price.
     * @return price Collateral price in Mock USDC,
     *         scaled by 1e18.
     */
    function getPrice()
        external
        view
        override
        returns (uint256 price)
    {
        price = amm.getSpotPrice();

        require(
            price > 0,
            "Invalid oracle price"
        );
    }
}