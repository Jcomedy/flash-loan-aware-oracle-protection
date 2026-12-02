
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/math/Math.sol";

import "./interfaces/IPriceOracle.sol";

/**
 * @title LendingProtocol
 * @notice Simplified collateralized lending protocol
 *         for controlled local DeFi experiments.
 *
 * @dev Both tokens use 18 decimals.
 *      Oracle prices are scaled by 1e18.
 *
 *      The protocol uses a fixed 70% LTV and supports
 *      interchangeable oracle implementations.
 *
 *      Interest accrual, liquidation, and governance
 *      are outside the scope of this prototype.
 */
contract LendingProtocol is ReentrancyGuard {

    using SafeERC20 for IERC20;

    // =============================================================
    // Constants
    // =============================================================

    uint256 public constant BPS = 10_000;
    uint256 public constant PRICE_SCALE = 1e18;

    // 7000 basis points = 70%
    uint256 public constant LTV_BPS = 7_000;

    // =============================================================
    // Contract dependencies
    // =============================================================

    IERC20 public immutable collateralToken;
    IERC20 public immutable usdcToken;

    IPriceOracle public immutable oracle;

    // =============================================================
    // User accounting
    // =============================================================

    mapping(address => uint256) public collateralBalances;
    mapping(address => uint256) public debts;

    uint256 public totalCollateral;
    uint256 public totalDebt;

    // =============================================================
    // Events
    // =============================================================

    event LiquidityFunded(
        address indexed provider,
        uint256 amount
    );

    event CollateralDeposited(
        address indexed user,
        uint256 amount,
        uint256 totalUserCollateral
    );

    event CollateralWithdrawn(
        address indexed user,
        uint256 amount,
        uint256 remainingCollateral
    );

    event Borrowed(
        address indexed borrower,
        uint256 amount,
        uint256 totalUserDebt,
        uint256 oraclePrice
    );

    event Repaid(
        address indexed borrower,
        uint256 amount,
        uint256 remainingDebt
    );

    // =============================================================
    // Constructor
    // =============================================================

    constructor(
        address collateralToken_,
        address usdcToken_,
        address oracle_
    ) {

        require(
            collateralToken_ != address(0),
            "Invalid collateral token"
        );

        require(
            usdcToken_ != address(0),
            "Invalid USDC token"
        );

        require(
            oracle_ != address(0),
            "Invalid oracle"
        );

        require(
            collateralToken_ != usdcToken_,
            "Identical tokens"
        );

        require(
            collateralToken_.code.length > 0,
            "Collateral must be a contract"
        );

        require(
            usdcToken_.code.length > 0,
            "USDC must be a contract"
        );

        require(
            oracle_.code.length > 0,
            "Oracle must be a contract"
        );

        collateralToken = IERC20(collateralToken_);
        usdcToken = IERC20(usdcToken_);
        oracle = IPriceOracle(oracle_);
    }

    // =============================================================
    // Lending liquidity
    // =============================================================

    /**
     * @notice Funds the protocol with Mock USDC.
     * @dev Funding is non-redeemable in this simplified prototype.
     */
    function fundLiquidity(
        uint256 amount
    ) external nonReentrant {

        require(
            amount > 0,
            "Invalid funding amount"
        );

        usdcToken.safeTransferFrom(
            msg.sender,
            address(this),
            amount
        );

        emit LiquidityFunded(
            msg.sender,
            amount
        );
    }

    /**
     * @notice Returns the available Mock USDC balance.
     */
    function availableLiquidity()
        public
        view
        returns (uint256)
    {
        return usdcToken.balanceOf(address(this));
    }

    // =============================================================
    // Collateral management
    // =============================================================

    /**
     * @notice Deposits collateral into the lending protocol.
     */
    function depositCollateral(
        uint256 amount
    ) external nonReentrant {

        require(
            amount > 0,
            "Invalid collateral amount"
        );

        collateralToken.safeTransferFrom(
            msg.sender,
            address(this),
            amount
        );

        collateralBalances[msg.sender] += amount;
        totalCollateral += amount;

        emit CollateralDeposited(
            msg.sender,
            amount,
            collateralBalances[msg.sender]
        );
    }

    /**
     * @notice Withdraws collateral while maintaining
     *         the required collateralization level.
     */
    function withdrawCollateral(
        uint256 amount
    ) external nonReentrant {

        require(
            amount > 0,
            "Invalid withdrawal amount"
        );

        require(
            amount <= collateralBalances[msg.sender],
            "Insufficient collateral"
        );

        uint256 remainingCollateral =
            collateralBalances[msg.sender] - amount;

        // Debt-free users do not require an oracle price.
        if (debts[msg.sender] > 0) {

            uint256 price = _readOraclePrice();

            uint256 newBorrowLimit =
                _calculateBorrowLimit(
                    remainingCollateral,
                    price
                );

            require(
                debts[msg.sender] <= newBorrowLimit,
                "Withdrawal exceeds LTV limit"
            );
        }

        collateralBalances[msg.sender] =
            remainingCollateral;

        totalCollateral -= amount;

        collateralToken.safeTransfer(
            msg.sender,
            amount
        );

        emit CollateralWithdrawn(
            msg.sender,
            amount,
            remainingCollateral
        );
    }

    // =============================================================
    // Oracle and collateral valuation
    // =============================================================

    /**
     * @notice Returns the price from the configured oracle.
     */
    function getOraclePrice()
        public
        view
        returns (uint256)
    {
        return _readOraclePrice();
    }

    /**
     * @notice Returns the current collateral value of a user.
     */
    function getCollateralValue(
        address user
    ) public view returns (uint256) {

        uint256 price = _readOraclePrice();

        return Math.mulDiv(
            collateralBalances[user],
            price,
            PRICE_SCALE
        );
    }

    /**
     * @notice Returns the maximum permitted total debt.
     */
    function getBorrowLimit(
        address user
    ) public view returns (uint256) {

        uint256 price = _readOraclePrice();

        return _calculateBorrowLimit(
            collateralBalances[user],
            price
        );
    }

    /**
     * @notice Returns remaining borrowing capacity.
     * @dev Does not include the pool liquidity constraint.
     */
    function getAvailableBorrow(
        address user
    ) public view returns (uint256) {

        uint256 borrowLimit =
            getBorrowLimit(user);

        uint256 currentDebt =
            debts[user];

        if (currentDebt >= borrowLimit) {
            return 0;
        }

        return borrowLimit - currentDebt;
    }

    // =============================================================
    // Borrowing
    // =============================================================

    /**
     * @notice Borrows Mock USDC against deposited collateral.
     */
    function borrow(
        uint256 amount
    ) external nonReentrant {

        require(
            amount > 0,
            "Invalid borrow amount"
        );

        require(
            collateralBalances[msg.sender] > 0,
            "No collateral deposited"
        );

        uint256 price = _readOraclePrice();

        uint256 borrowLimit =
            _calculateBorrowLimit(
                collateralBalances[msg.sender],
                price
            );

        uint256 newDebt =
            debts[msg.sender] + amount;

        require(
            newDebt <= borrowLimit,
            "Borrow exceeds LTV limit"
        );

        require(
            amount <= availableLiquidity(),
            "Insufficient lending liquidity"
        );

        // Update debt accounting before transferring funds.
        debts[msg.sender] = newDebt;
        totalDebt += amount;

        usdcToken.safeTransfer(
            msg.sender,
            amount
        );

        emit Borrowed(
            msg.sender,
            amount,
            newDebt,
            price
        );
    }

    // =============================================================
    // Repayment
    // =============================================================

    /**
     * @notice Repays some or all outstanding debt.
     * @dev Repayment does not depend on oracle availability.
     */
    function repay(
        uint256 amount
    ) external nonReentrant {

        require(
            amount > 0,
            "Invalid repayment amount"
        );

        require(
            amount <= debts[msg.sender],
            "Repayment exceeds debt"
        );

        debts[msg.sender] -= amount;
        totalDebt -= amount;

        usdcToken.safeTransferFrom(
            msg.sender,
            address(this),
            amount
        );

        emit Repaid(
            msg.sender,
            amount,
            debts[msg.sender]
        );
    }

    // =============================================================
    // User position queries
    // =============================================================

    /**
     * @notice Returns a user's collateral and outstanding debt.
     */
    function getPosition(
        address user
    )
        external
        view
        returns (
            uint256 collateralAmount,
            uint256 debtAmount
        )
    {
        return (
            collateralBalances[user],
            debts[user]
        );
    }

    // =============================================================
    // Internal calculations
    // =============================================================

    /**
     * @dev Reads the configured oracle and validates its price.
     *
     *      Oracle rejection is propagated to the calling operation.
     */
    function _readOraclePrice()
        internal
        view
        returns (uint256 price)
    {
        price = oracle.getPrice();

        require(
            price > 0,
            "Invalid oracle price"
        );
    }

    /**
     * @dev Calculates collateral value and applies the fixed LTV.
     */
    function _calculateBorrowLimit(
        uint256 collateralAmount,
        uint256 price
    ) internal pure returns (uint256) {

        uint256 collateralValue =
            Math.mulDiv(
                collateralAmount,
                price,
                PRICE_SCALE
            );

        return Math.mulDiv(
            collateralValue,
            LTV_BPS,
            BPS
        );
    }
}