
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IPriceOracle
 * @notice Common price interface for the local lending prototype.
 * @dev All implementations return the collateral price
 *      denominated in Mock USDC and scaled by 1e18.
 */
interface IPriceOracle {

    /**
     * @notice Returns the current collateral price.
     * @return price Collateral price scaled by 1e18.
     *
     * @dev Implementations should revert if a valid
     *      price is unavailable.
     */
    function getPrice()
        external
        view
        returns (uint256 price);
}