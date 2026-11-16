// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, ebool, euint64 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { IERC7984Receiver } from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title HookCaller
/// @notice A fake confidential token for tests. It reports the underlying, decimals and rate it was built
///         with, so a game can be deployed over it (or refuse to be), and it calls a receiver's transfer
///         hook with any arguments it is given. It can also call back into whoever pays it, to try
///         re-entering. Tests only: anyone may set the call-back.
contract HookCaller is ZamaEthereumConfig {
    address public immutable underlying;
    uint8 public immutable decimals;
    uint256 public immutable rate;

    /// @notice Calldata sent back to the caller of `wrap` or `confidentialTransfer` before they return.
    ///         Empty means no call-back.
    bytes public reentry;

    event HookAnswered(bytes32 answer);
    /// @notice The call-back reverted with `reason`. This token then reverts with the same data, which
    ///         discards this event from the receipt, so it is read from a trace of the transaction.
    /// @param reason The call-back's revert data.
    event ReentryReverted(bytes reason);

    /// @param underlying_ The address reported as the wrapped token.
    /// @param decimals_ The decimals reported for this token.
    /// @param rate_ The wrap rate reported for this token.
    constructor(address underlying_, uint8 decimals_, uint256 rate_) {
        underlying = underlying_;
        decimals = decimals_;
        rate = rate_;
    }

    /// @notice Sets the call-back calldata. Empty turns it off.
    /// @param data The calldata to send back.
    function setReentry(bytes calldata data) external {
        reentry = data;
    }

    /// @notice Pulls `amount` of the underlying from the caller, the way a real wrap does. Credits nobody.
    /// @dev Reverts with the call-back's error when it fails, after emitting ReentryReverted, and with the
    ///      underlying token's error when the pull fails.
    /// @param amount The amount in base units.
    /// @return An empty handle: nothing is minted.
    function wrap(address, uint256 amount) external returns (euint64) {
        _callBack();
        SafeERC20.safeTransferFrom(IERC20(underlying), msg.sender, address(this), amount);
        return euint64.wrap(bytes32(0));
    }

    /// @notice Accepts any payment and moves nothing.
    /// @dev Reverts with the call-back's error when it fails, after emitting ReentryReverted.
    /// @param amount The encrypted amount.
    /// @return The same handle.
    function confidentialTransfer(address, euint64 amount) external returns (euint64) {
        _callBack();
        return amount;
    }

    /// @notice Calls `receiver.onConfidentialTransferReceived(operator, from, sent, data)`, where `sent` is
    ///         `amount` encrypted here and allowed to the receiver, as a real token allows a moved amount.
    /// @dev Reverts with whatever the receiver reverts with. Emits HookAnswered with the returned handle.
    /// @param receiver The contract whose hook is called.
    /// @param operator The operator passed to the hook.
    /// @param from The sender passed to the hook.
    /// @param amount The clear amount to encrypt and pass.
    /// @param data The data passed to the hook.
    /// @return answer The receiver's answer.
    function callHook(
        IERC7984Receiver receiver,
        address operator,
        address from,
        uint64 amount,
        bytes calldata data
    ) external returns (ebool answer) {
        euint64 sent = FHE.asEuint64(amount);
        FHE.allow(sent, address(receiver));
        answer = receiver.onConfidentialTransferReceived(operator, from, sent, data);
        emit HookAnswered(ebool.unwrap(answer));
    }

    function _callBack() private {
        bytes memory data = reentry;
        if (data.length == 0) return;
        (bool ok, bytes memory reason) = msg.sender.call(data);
        if (!ok) {
            emit ReentryReverted(reason);
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
    }
}
