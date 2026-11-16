// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title IMintableERC20
/// @author Soodu
/// @notice An ERC-20 with a public mint, the shape of Zama's mock USDT on Sepolia.
/// @dev Zama's mock caps each call at 1,000,000 whole tokens and returns nothing from mint.
interface IMintableERC20 is IERC20 {
    /// @notice Mints `amount` base units to `to`.
    /// @param to The receiver of the new tokens.
    /// @param amount The amount in base units.
    function mint(address to, uint256 amount) external;
}
