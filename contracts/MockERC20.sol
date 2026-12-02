
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title MockERC20
 * @notice ERC20 test token for the local DeFi prototype.
 * @dev Used to deploy both the collateral token and Mock USDC.
 */
contract MockERC20 is ERC20, Ownable {

    constructor(
        string memory name_,
        string memory symbol_
    )
        ERC20(name_, symbol_)
        Ownable(msg.sender)
    {}

    /**
     * @notice Mints test tokens to a specified account.
     * @dev Only the contract owner can mint tokens.
     */
    function mint(
        address to,
        uint256 amount
    ) external onlyOwner {
        _mint(to, amount);
    }
}