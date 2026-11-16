// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, ebool, euint8 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { SooduClue } from "../lib/Clue.sol";

/// @title ClueHarness
/// @author Soodu
/// @notice A test helper for C2.1 and C2.2 only. It runs SooduClue.encrypted, the same library code
///         SoloHunt.dig runs, on a treasure and a square it encrypts itself with FHE.asEuint8, so a test can
///         pick any pair instead of waiting for Zama's random draw. It holds no money and guards nothing,
///         so anyone may call it. Never part of the game.
contract ClueHarness is ZamaEthereumConfig {
    /// @notice A clue was computed under encryption for `caller`.
    /// @param caller The account that may open both values.
    /// @param clue The handle of the encrypted clue level.
    /// @param hit The handle of the encrypted flag that is true when the distance is 0.
    event ClueComputed(address indexed caller, bytes32 clue, bytes32 hit);

    /// @notice Encrypts `treasure` and `square`, runs the hunt's clue rule on them under encryption, and
    ///         lets the caller open the clue and the hit flag.
    /// @dev Every byte is a valid square, so no input is refused. Emits ClueComputed.
    /// @param treasure The treasure square, column in the low 4 bits and row in the high 4 bits.
    /// @param square The dug square, in the same encoding.
    /// @return The handle of the encrypted clue level.
    function clue(uint8 treasure, uint8 square) external returns (bytes32) {
        (euint8 level, ebool hit) = SooduClue.encrypted(FHE.asEuint8(treasure), FHE.asEuint8(square));

        // A private open needs the value allowed to the contract as well as to the user.
        FHE.allowThis(level);
        FHE.allowThis(hit);
        FHE.allow(level, msg.sender);
        FHE.allow(hit, msg.sender);

        emit ClueComputed(msg.sender, FHE.toBytes32(level), FHE.toBytes32(hit));
        return FHE.toBytes32(level);
    }
}
