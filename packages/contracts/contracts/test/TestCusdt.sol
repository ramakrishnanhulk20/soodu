// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { ERC7984 } from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import { ERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title TestCusdt
/// @notice Local stand-in for cUSDT: OpenZeppelin's ERC-7984 wrapper over a 6-decimal token, so one
///         underlying unit wraps into one confidential unit. Tests only.
contract TestCusdt is ZamaEthereumConfig, ERC7984ERC20Wrapper {
    /// @param underlying_ The 6-decimal ERC-20 to wrap.
    constructor(IERC20 underlying_) ERC7984("Test cUSDT", "tcUSDT", "") ERC7984ERC20Wrapper(underlying_) {}
}
