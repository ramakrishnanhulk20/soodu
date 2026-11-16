// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { euint64 } from "@fhevm/solidity/lib/FHE.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { TestCusdt } from "./TestCusdt.sol";

/// @title TestCusdtBlocking
/// @notice TestCusdt with an owner-set block list: any transfer to a blocked address reverts, the way
///         cUSDT's deny list does. Tests only.
contract TestCusdtBlocking is TestCusdt, Ownable {
    mapping(address account => bool) public blocked;

    event BlockedSet(address indexed account, bool isBlocked);

    error ReceiverBlocked(address account);

    /// @param underlying_ The 6-decimal ERC-20 to wrap.
    constructor(IERC20 underlying_) TestCusdt(underlying_) Ownable(msg.sender) {}

    /// @notice Blocks or unblocks `account` as a receiver.
    /// @dev Only the owner. Emits BlockedSet.
    /// @param account The account.
    /// @param isBlocked Whether transfers to it revert.
    function setBlocked(address account, bool isBlocked) external onlyOwner {
        blocked[account] = isBlocked;
        emit BlockedSet(account, isBlocked);
    }

    function _update(address from, address to, euint64 amount) internal override returns (euint64) {
        if (blocked[to]) revert ReceiverBlocked(to);
        return super._update(from, to, amount);
    }
}
