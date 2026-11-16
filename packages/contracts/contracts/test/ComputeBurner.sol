// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { SoloHunt } from "../SoloHunt.sol";

/// @title ComputeBurner
/// @notice A test helper for C3.3 only. It plays a stranger who spends most of Zama's per-transaction
///         compute meter on values of its own, then calls finish in the same transaction, so the token's
///         payment inside finish is the call the meter refuses. It holds no money and guards nothing, so
///         anyone may call it. Never part of the game.
contract ComputeBurner is ZamaEthereumConfig {
    /// @notice Spends `rounds` encrypted multiplications on fresh values of its own, then finishes the hunt.
    /// @dev Each round multiplies two new encryptions of constants no other round uses, so no round builds
    ///      on another and the meter's depth limit cannot trip before its total. The loop is bounded by the
    ///      caller's own gas and compute: a count too large reverts on the meter here, before finish runs,
    ///      and no one else's call is affected. Otherwise reverts with whatever finish reverts with.
    /// @param game The game to finish.
    /// @param huntId The hunt.
    /// @param rounds How many multiplications to spend before finishing.
    function burnThenFinish(SoloHunt game, uint256 huntId, uint256 rounds) external {
        for (uint256 i = 0; i < rounds; ++i) {
            FHE.mul(FHE.asEuint64(uint64(2 * i + 1)), FHE.asEuint64(uint64(2 * i + 2)));
        }
        game.finish(huntId);
    }
}
