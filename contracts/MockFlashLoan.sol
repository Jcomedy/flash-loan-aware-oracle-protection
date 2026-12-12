pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/math/Math.sol";


interface IFlashLoanReceiver {
    function onFlashLoan(uint256 amount, uint256 fee, bytes calldata data) external;
}



contract MockFlashLoan is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;

    IERC20 public immutable token;
    uint256 public immutable feeBps;

    event FlashLoan(address indexed borrower, uint256 amount, uint256 fee);



    constructor(address token_, uint256 feeBps_) {
        require(block.chainid == 31337, "Local network only");
        require(token_.code.length > 0, "Invalid token");
        require(feeBps_ < BPS, "Invalid fee");

        token = IERC20(token_);
        feeBps = feeBps_;
    }

    function calculateFee(uint256 amount) public view returns (uint256) {
        return Math.mulDiv(amount, feeBps, BPS);
    }

    function availableLiquidity() public view returns (uint256) {
        return token.balanceOf(address(this));

    }

    function flashLoan(uint256 amount, bytes calldata data) external nonReentrant {

        require(amount > 0, "Invalid loan amount");
        require(msg.sender.code.length > 0, "Borrower must be a contract");

        uint256 balanceBefore = availableLiquidity();
        require(amount <= balanceBefore, "Insufficient flash liquidity");

        uint256 fee = calculateFee(amount);

        token.safeTransfer(msg.sender, amount);
        IFlashLoanReceiver(msg.sender).onFlashLoan(amount, fee, data);

        // Repayment must occur before the transaction completes

        token.safeTransferFrom(msg.sender, address(this), amount + fee);

        require(availableLiquidity() >= balanceBefore + fee, "Flash loan not repaid");
        emit FlashLoan(msg.sender, amount, fee);

    }

}