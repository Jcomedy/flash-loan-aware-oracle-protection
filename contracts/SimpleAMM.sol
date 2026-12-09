// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title SimpleAMM
 * @notice Simplified constant-product AMM for local DeFi experiments.
 * @dev Both test tokens use 18 decimals.
 *      This contract is intended for controlled local experiments,
 *      not production deployment.
 */
contract SimpleAMM is Ownable, ReentrancyGuard {

    using SafeERC20 for IERC20;

    // =============================================================
    // Constants
    // =============================================================

    uint256 public constant BPS = 10_000;
    uint256 public constant PRICE_SCALE = 1e18;

    // =============================================================
    // Token addresses
    // =============================================================

    IERC20 public immutable collateralToken;
    IERC20 public immutable usdcToken;

    // =============================================================
    // Pool reserves
    // =============================================================

    uint256 public reserveCollateral;
    uint256 public reserveUSDC;

    // Trading fee in basis points.
    // For example, 30 BPS = 0.3%.
    uint256 public feeBps;

    // =============================================================
    // Price Observation
    // =============================================================

    struct PriceObservation {
    uint256 timestamp;
    uint256 cumulativePrice;
    }

    // Cumulative mUSDC-per-COL price, scaled by 1e18, multiplied by seconds.
    uint256 public priceCumulative;
    uint256 public lastPriceTimestamp;

    PriceObservation[] public priceObservations;

    // =============================================================
    // Events
    // =============================================================

    event LiquidityAdded(
        address indexed provider,
        uint256 collateralAmount,
        uint256 usdcAmount
    );

    event ReservesUpdated(
        uint256 reserveCollateral,
        uint256 reserveUSDC
    );

    event FeeUpdated(
        uint256 oldFeeBps,
        uint256 newFeeBps
    );

    event Swap(
        address indexed trader,
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut
    );

    event PriceObservationRecorded(
        uint256 indexed timestamp,
        uint256 cumulativePrice
    );

    // =============================================================
    // Constructor
    // =============================================================

    constructor(
        address collateralToken_,
        address usdcToken_,
        uint256 feeBps_
    ) Ownable(msg.sender) {

        require(
            collateralToken_ != address(0),
            "Invalid collateral token"
        );

        require(
            usdcToken_ != address(0),
            "Invalid USDC token"
        );

        require(
            collateralToken_ != usdcToken_,
            "Identical tokens"
        );

        require(
            feeBps_ < BPS,
            "Invalid fee"
        );

        collateralToken = IERC20(collateralToken_);
        usdcToken = IERC20(usdcToken_);

        feeBps = feeBps_;
    }

    // =============================================================
    // Liquidity management
    // =============================================================

    /**
     * @notice Adds liquidity to the pool.
     * @dev Only the owner can initialize or extend liquidity
     *      in this experimental prototype.
     *
     *      Additional liquidity must preserve the existing
     *      reserve ratio.
     */
    function addLiquidity(
        uint256 collateralAmount,
        uint256 usdcAmount
    ) external onlyOwner nonReentrant {

        require(
            collateralAmount > 0 &&
            usdcAmount > 0,
            "Invalid liquidity amount"
        );

        // Additional liquidity must preserve the current price.
        if (reserveCollateral > 0) {
            require(
                collateralAmount * reserveUSDC ==
                usdcAmount * reserveCollateral,
                "Invalid liquidity ratio"
            );
        }

        // Transfer collateral tokens into the pool.
        collateralToken.safeTransferFrom(
            msg.sender,
            address(this),
            collateralAmount
        );

        // Transfer Mock USDC into the pool.
        usdcToken.safeTransferFrom(
            msg.sender,
            address(this),
            usdcAmount
        );

        // Update recorded reserves.
        _updateReserves(
            reserveCollateral + collateralAmount,
            reserveUSDC + usdcAmount
        );

        emit LiquidityAdded(
            msg.sender,
            collateralAmount,
            usdcAmount
        );
    }

    // =============================================================
    // Reserve queries
    // =============================================================

    /**
     * @notice Returns the current pool reserves.
     */
    function getReserves()
        external
        view
        returns (
            uint256 collateralReserve,
            uint256 usdcReserve
        )
    {
        return (
            reserveCollateral,
            reserveUSDC
        );
    }

    // =============================================================
    // Spot price
    // =============================================================

    /**
     * @notice Returns the collateral price in Mock USDC.
     * @dev Price is scaled by 1e18.
     *
     *      Spot Price = USDC Reserve / Collateral Reserve
     */
    function getSpotPrice()
        public
        view
        returns (uint256)
    {
        require(
            reserveCollateral > 0 &&
            reserveUSDC > 0,
            "Insufficient liquidity"
        );

        return
            reserveUSDC * PRICE_SCALE /
            reserveCollateral;
    }

    // =============================================================
    // Price cumulation observations
    // =============================================================
    function currentCumulativePrice() public view
        returns (uint256 cumulativePrice, uint256 timestamp)
    {
        uint256 spotPrice = getSpotPrice();
        timestamp = block.timestamp;

        cumulativePrice = priceCumulative + spotPrice * (timestamp - lastPriceTimestamp);
    }

    function recordObservation() external {
        (uint256 cumulativePrice, uint256 timestamp) = currentCumulativePrice();
        uint256 count = priceObservations.length;
        //make sure there’s a previous observation to compare against and see whether this timestamp is already recorded
        //what if diff prices in the same timestamp
        if (count != 0 && priceObservations[count - 1].timestamp == timestamp) {
        return;
        }

        priceObservations.push(PriceObservation({timestamp: timestamp, cumulativePrice: cumulativePrice}));

        emit PriceObservationRecorded(timestamp, cumulativePrice);
        
    }

    function observationCount() external view returns (uint256) {
    return priceObservations.length;
    }
    // =============================================================
    // Swap quotation
    // =============================================================

    /**
     * @notice Calculates the expected output of a token swap.
     * @dev Uses the constant-product formula with trading fees.
     */
    function getAmountOut(
        address tokenIn,
        uint256 amountIn
    ) public view returns (uint256 amountOut) {

        require(
            amountIn > 0,
            "Invalid input amount"
        );

        require(
            reserveCollateral > 0 &&
            reserveUSDC > 0,
            "Insufficient liquidity"
        );

        uint256 reserveIn;
        uint256 reserveOut;

        // Determine the input and output reserves.
        if (tokenIn == address(collateralToken)) {

            reserveIn = reserveCollateral;
            reserveOut = reserveUSDC;

        } else if (tokenIn == address(usdcToken)) {

            reserveIn = reserveUSDC;
            reserveOut = reserveCollateral;

        } else {

            revert("Invalid token");
        }

        // Apply the configured trading fee.
        uint256 amountInWithFee =
            amountIn * (BPS - feeBps);

        // Constant-product swap formula.
        uint256 numerator =
            amountInWithFee * reserveOut;

        uint256 denominator =
            reserveIn * BPS + amountInWithFee;

        amountOut = numerator / denominator;
    }

    // =============================================================
    // Token swaps
    // =============================================================

    /**
     * @notice Executes a token swap in the local AMM.
     * @param tokenIn Address of the input token.
     * @param amountIn Amount of input tokens.
     * @param minAmountOut Minimum acceptable output amount.
     */
    function swap(
        address tokenIn,
        uint256 amountIn,
        uint256 minAmountOut
    ) external nonReentrant returns (uint256 amountOut) {

        // Calculate the expected output.
        amountOut = getAmountOut(
            tokenIn,
            amountIn
        );

        require(
            amountOut > 0,
            "Insufficient output"
        );

        // Protect the trader against unacceptable slippage.
        require(
            amountOut >= minAmountOut,
            "Slippage limit exceeded"
        );

        address tokenOut;

        // COL -> Mock USDC
        if (tokenIn == address(collateralToken)) {

            tokenOut = address(usdcToken);

            // Receive collateral tokens from the trader.
            collateralToken.safeTransferFrom(
                msg.sender,
                address(this),
                amountIn
            );

            // Send Mock USDC to the trader.
            usdcToken.safeTransfer(
                msg.sender,
                amountOut
            );

            // Update both reserves.
            _updateReserves(
                reserveCollateral + amountIn,
                reserveUSDC - amountOut
            );

        // Mock USDC -> COL
        } else {

            tokenOut = address(collateralToken);

            // Receive Mock USDC from the trader.
            usdcToken.safeTransferFrom(
                msg.sender,
                address(this),
                amountIn
            );

            // Send collateral tokens to the trader.
            collateralToken.safeTransfer(
                msg.sender,
                amountOut
            );

            // Update both reserves.
            _updateReserves(
                reserveCollateral - amountOut,
                reserveUSDC + amountIn
            );
        }

        emit Swap(
            msg.sender,
            tokenIn,
            tokenOut,
            amountIn,
            amountOut
        );
    }

    // =============================================================
    // Trading fee configuration
    // =============================================================

    /**
     * @notice Updates the trading fee.
     * @dev Only the contract owner can change the fee.
     */
    function setFeeBps(
        uint256 newFeeBps
    ) external onlyOwner {

        require(
            newFeeBps < BPS,
            "Invalid fee"
        );

        uint256 oldFeeBps = feeBps;

        feeBps = newFeeBps;

        emit FeeUpdated(
            oldFeeBps,
            newFeeBps
        );
    }

    // =============================================================
    // Internal reserve management
    // =============================================================

    /**
     * @dev Centralized reserve update function.
     *
     *      All reserve changes pass through this function.
     *      The cumulative price integration hook is called
     *      before the old reserves are replaced.
     */
    function _updateReserves(
        uint256 newCollateralReserve,
        uint256 newUSDCReserve
    ) internal {

        _beforeReserveUpdate();

        reserveCollateral = newCollateralReserve;
        reserveUSDC = newUSDCReserve;

        emit ReservesUpdated(
            newCollateralReserve,
            newUSDCReserve
        );
    }

    /**
     * @dev Integration hook for Member 2's
     *      cumulative price mechanism.
     *
     *      The old reserves remain available when this
     *      function is called.
     */
    function _beforeReserveUpdate() internal virtual
    {
        // Cumulative price integration point.
        uint256 currTimestamp = block.timestamp;

        if (lastPriceTimestamp != 0){
            uint256 interval = currTimestamp - lastPriceTimestamp;
            if (interval != 0) {
                priceCumulative += getSpotPrice()*interval;
            }
        }
        
        lastPriceTimestamp = currTimestamp;
    }
}