// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

/// @title IHCULimitErrors
/// @author Soodu
/// @notice The errors Zama's HCULimit contract raises when an operation would pass the compute meter.
/// @dev Copied from Zama's host contract interface (fhevm-host, HCULimit.sol). The game only reads their
///      selectors, to tell a payment the meter refused from one the token refused.
interface IHCULimitErrors {
    error HCUBlockLimitExceeded();
    error HCUTransactionLimitExceeded();
    error HCUTransactionDepthLimitExceeded();
}
