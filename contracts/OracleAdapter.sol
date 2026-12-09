// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPriceOracle} from "./interfaces/IPriceOracle.sol";
import {TwapOracle} from "./TwapOracle.sol";

/// @notice Supplies the lending protocol with a TWAP that passes freshness and spot-price deviation checks.
/// @dev Prices are in mock USDC per collateral token, scaled by 1e18.
contract OracleAdapter is IPriceOracle{
    //10,000 BPS is equivelant to 100%
    uint256 public constant maxBPS = 10_000;
    

    TwapOracle public immutable twapOracle;
    uint256 public immutable maxAgeSeconds;
    uint256 public immutable maxDeviationBps;

    constructor(address twapOracleAddess, uint256 maxAgeSec,  uint256 maxDevBps){
        require(twapOracleAddess.code.length > 0, "Invalid TWAP Oracle");
        require(maxAgeSec > 0, "Invalid maxinum age");
        require(maxDevBps < maxBPS, "Invalid deviation threshold");

        twapOracle = TwapOracle(twapOracleAddess);
        maxAgeSeconds = maxAgeSec;
        maxDeviationBps = maxDevBps;
    }

    /// @notice Returns the validated TWAP used to value collateral.
    /// @dev A failed check reverts the lending operation that requested the price.
    function getPrice() external view override returns (uint256 price){
        uint256 endTimestamp;
        (price, , endTimestamp) = twapOracle.getTwap();

        //freshness check
        uint256 ageSec = block.timestamp - endTimestamp;
        require(ageSec <= maxAgeSeconds, "Stale observation");

        //price deviation check
        uint256 spotPrice = twapOracle.amm().getSpotPrice();
        require(spotPrice > 0, "Invalid spot price");
        ///take the absolute value of the different between TWAP and spot price
        uint256 difference = spotPrice >= price ? spotPrice - price : price - spotPrice;
        uint256 devThreshold = (price * maxDeviationBps) / maxBPS;
        require(difference <= devThreshold, "Price deviation is too big");

        //return the TWAP if both checks are passed
        return price;


    }
}