pragma solidity ^0.8.24;

import {IPriceOracle} from "./interfaces/IPriceOracle.sol";
import {TwapOracle} from "./TwapOracle.sol";
import {SimpleAMM} from "./SimpleAMM.sol";

/**
 * @notice Experimental median oracle using three separate AMMs.
 * @dev All markets must trade the same two test tokens.
 *      This is for local experiments, not production deployment.
 */
contract ThreeMarketMedianOracle is IPriceOracle {
    uint256 public constant BPS = 10_000;

    TwapOracle[3] public sources;

    uint256 public immutable maxAgeSeconds;
    uint256 public immutable maxPairDeviationBps;

    constructor(
        address[3] memory twaps,
        uint256 maxAgeSeconds_,
        uint256 maxPairDeviationBps_
    ) {
        require(block.chainid == 31337, "Local network only");
        require(maxAgeSeconds_ > 0, "Invalid maximum age");
        require(
            maxPairDeviationBps_ < BPS,
            "Invalid pair tolerance"
        );

        address referenceCollateral;
        address referenceUSDC;

        for (uint256 i = 0; i < 3; i++) {
            require(twaps[i].code.length > 0, "Invalid TWAP");

            TwapOracle twap = TwapOracle(twaps[i]);
            SimpleAMM amm = twap.amm();

            require(address(amm).code.length > 0, "Invalid AMM");

            for (uint256 j = 0; j < i; j++) {
                require(
                    address(amm) != address(sources[j].amm()),
                    "Duplicate market"
                );
            }

            if (i == 0) {
                referenceCollateral =
                    address(amm.collateralToken());

                referenceUSDC =
                    address(amm.usdcToken());
            } else {
                require(
                    address(amm.collateralToken()) ==
                        referenceCollateral &&
                    address(amm.usdcToken()) ==
                        referenceUSDC,
                    "Different token pairs"
                );
            }

            sources[i] = twap;
        }

        maxAgeSeconds = maxAgeSeconds_;
        maxPairDeviationBps = maxPairDeviationBps_;
    }

    /**
     * @notice Returns the median of three valid TWAP prices.
     * @dev Requires all three observations to be fresh and
     *      at least one adjacent pair to agree within tolerance.
     */
    function getPrice()
        external
        view
        override
        returns (uint256)
    {
        uint256[3] memory prices;

        for (uint256 i = 0; i < 3; i++) {
            uint256 endTimestamp;

            (prices[i], , endTimestamp) =
                sources[i].getTwap();

            require(prices[i] > 0, "Invalid source price");

            require(
                endTimestamp <= block.timestamp,
                "Future observation"
            );

            require(
                block.timestamp - endTimestamp <=
                    maxAgeSeconds,
                "Stale market observation"
            );
        }

        if (prices[0] > prices[1]) {
            (prices[0], prices[1]) =
                (prices[1], prices[0]);
        }

        if (prices[1] > prices[2]) {
            (prices[1], prices[2]) =
                (prices[2], prices[1]);
        }

        if (prices[0] > prices[1]) {
            (prices[0], prices[1]) =
                (prices[1], prices[0]);
        }

        bool lowerPairAgrees =
            (prices[1] - prices[0]) * BPS <=
            prices[0] * maxPairDeviationBps;

        bool upperPairAgrees =
            (prices[2] - prices[1]) * BPS <=
            prices[1] * maxPairDeviationBps;

        require(
            lowerPairAgrees || upperPairAgrees,
            "No agreeing market pair"
        );

        return prices[1];
    }
}
