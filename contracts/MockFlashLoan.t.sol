pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "./MockERC20.sol";
import {MockFlashLoan, IFlashLoanReceiver} from "./MockFlashLoan.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract FlashLoanTestReceiver is IFlashLoanReceiver {

    MockFlashLoan private immutable lender;
    IERC20 private immutable token;

    uint256 public balanceDuringCallback;


    constructor(MockFlashLoan lender_) {
        lender = lender_;
        token = lender_.token();
    }

    function borrow(uint256 amount, bool approveRepayment) external {
        lender.flashLoan(amount, abi.encode(approveRepayment));
    }

    function onFlashLoan(
        uint256 amount,
        uint256 fee,

        bytes calldata data
    ) external override {

        require(msg.sender == address(lender), "Invalid lender");

        balanceDuringCallback = token.balanceOf(address(this));

        if (abi.decode(data, (bool))) {
            require(
                token.approve(address(lender), amount + fee),
                "Approval failed"
            );

        }
    }


}

contract MockFlashLoanTest is Test {
    MockERC20 private token;
    MockFlashLoan private lender;
    FlashLoanTestReceiver private receiver;

    uint256 private constant LIQUIDITY = 100_000 ether;
    uint256 private constant AMOUNT = 10_000 ether;
    uint256 private constant FEE = 9 ether;


    function setUp() public {
        token = new MockERC20("Mock USDC", "mUSDC");
        lender = new MockFlashLoan(address(token), 9);
        receiver = new FlashLoanTestReceiver(lender);

        token.mint(address(lender), LIQUIDITY);
    }

    function test_RepaysPrincipalAndFee() public {
        token.mint(address(receiver), FEE);

        receiver.borrow(AMOUNT, true);

        assertEq(lender.calculateFee(AMOUNT), FEE);
        assertEq(receiver.balanceDuringCallback(), AMOUNT + FEE);
        assertEq(lender.availableLiquidity(), LIQUIDITY + FEE);
        assertEq(token.balanceOf(address(receiver)), 0);
    }

    function test_RevertsWithoutApproval() public {
        token.mint(address(receiver), FEE);

        vm.expectRevert();
        receiver.borrow(AMOUNT, false);

        assertEq(lender.availableLiquidity(), LIQUIDITY);
        assertEq(token.balanceOf(address(receiver)), FEE);
        assertEq(receiver.balanceDuringCallback(), 0);
    }

    function test_RevertsWithoutEnoughFunds() public {
        vm.expectRevert();
        receiver.borrow(AMOUNT, true);

        assertEq(lender.availableLiquidity(), LIQUIDITY);
        assertEq(token.balanceOf(address(receiver)), 0);
    }
    

    function test_RejectsExcessLoan() public {
        vm.expectRevert(bytes("Insufficient flash liquidity"));
        receiver.borrow(LIQUIDITY + 1, true);
    }

    function test_RejectsZeroLoan() public {
        vm.expectRevert(bytes("Invalid loan amount"));
        receiver.borrow(0, true);

    }



}