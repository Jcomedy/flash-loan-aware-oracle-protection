// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SimpleAMM} from "./SimpleAMM.sol";

/// @notice Calculates the time-weighted COL price in mUSDC, scaled by 1e18.
contract TwapOracle {
    SimpleAMM public immutable amm;
    uint256 public immutable windowSeconds;

    constructor(address ammAddress, uint256 windowSec){
        require(ammAddress.code.length > 0, "Invalid AMM");
        require(windowSec > 0, "Invalid window");

        amm = SimpleAMM(ammAddress);
        windowSeconds = windowSec;
    }

    /// @return price Average price across the selected observations.
    /// @return startTimestamp Timestamp of the observation that starts the average.
    /// @return endTimestamp Timestamp of the latest saved observation.
    function getTwap() external view 
        returns (uint256 price, uint256 startTimestamp, uint256 endTimestamp){
        uint256 count = amm.observationCount();
        require(count >= 2, "Insufficient History");

        uint256 endCumulative;
        (endTimestamp, endCumulative) = amm.priceObservations(count - 1);

        (uint256 oldestTimestamp, ) = amm.priceObservations(0);
        require(endTimestamp - oldestTimestamp >= windowSeconds, "Insufficient History");

        uint256 cutoff = endTimestamp - windowSeconds;
        require(cutoff > 0, "Insufficient History");

        // Find the newest observation <= the cutoff. The oldest observation qualifies and the latest is after the cutoff.
        uint256 low = 0;
        uint256 high = count - 1;

        while (high - low > 1) {
            uint256 middle = low + (high - low) / 2;
            (uint256 timestamp, ) = amm.priceObservations(middle);

            if (timestamp <= cutoff) {
                low = middle;
            } else {
                high = middle;
            }
        }

        uint256 startCumulative;
        (startTimestamp, startCumulative) = amm.priceObservations(low);

        price = (endCumulative - startCumulative) / (endTimestamp - startTimestamp);



    }


}

