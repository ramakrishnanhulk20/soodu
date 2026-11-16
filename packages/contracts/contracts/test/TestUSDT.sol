// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestUSDT
/// @notice Local stand-in for Zama's mock USDT: 6 decimals and a public mint. Tests only.
contract TestUSDT is ERC20 {
    constructor() ERC20("Test USDT", "tUSDT") {}

    /// @notice Mints `amount` base units to `to`. Anyone may call.
    /// @param to The receiver.
    /// @param amount The amount in base units.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @notice 6 decimals, like USDT.
    function decimals() public pure override returns (uint8) {
        return 6;
    }
}
