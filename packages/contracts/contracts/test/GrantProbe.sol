// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, ebool, euint8, euint64, externalEuint8, externalEuint64 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { SoloHunt } from "../SoloHunt.sol";

/// @title GrantProbe
/// @notice A player contract for tests. In one transaction, `run` starts a hunt with this contract as the
///         player, digs once, then tries to use every hunt value whose handle it can see: the treasure,
///         the paid flag, the winnings, its dug square and its clue. Each value gets three tries: keep it
///         (allowThis), compute on it, and make it public. Each try runs in its own self-call, so a
///         refusal is recorded in an event instead of ending the transaction, and anything the game lent
///         for this transaction only is still in force when the try runs. Tests only.
/// @dev Does not cover `found`. At start it is a plain encryption of false, and that handle depends only on
///      the value, the type, the chain and the block, so another contract that makes false in the same block
///      gets the same handle and may use it. That gives away no secret. The fork suite covers `found` at start.
contract GrantProbe is ZamaEthereumConfig {
    enum Target {
        Treasure,
        Paid,
        Winnings,
        Square,
        Clue
    }

    enum Action {
        AllowThis,
        Compute,
        MakePublic
    }

    /// @notice The game this probe plays.
    SoloHunt public immutable game;
    /// @notice The game's cUSDT, which this probe pays the entry fee in.
    IERC7984ERC20Wrapper public immutable cusdt;

    /// @notice One try at using one hunt value.
    /// @param target Which hunt value.
    /// @param action What was tried.
    /// @param handle The handle tried.
    /// @param succeeded Whether the try went through.
    /// @param reason The revert data when it did not, empty when it did.
    event Tried(Target indexed target, Action indexed action, bytes32 handle, bool succeeded, bytes reason);

    error OnlySelf();

    /// @param game_ The game to play.
    constructor(SoloHunt game_) {
        game = game_;
        cusdt = game_.cusdt();
    }

    /// @notice Starts a hunt as its own player, digs once, and tries all 15 uses, in this one call.
    /// @dev `fee` must be encrypted for cUSDT and this contract, `square` for the game and this contract,
    ///      and this contract must hold the fee in cUSDT. Reverts when the start or the dig reverts. Emits
    ///      Tried 15 times: treasure, paid, winnings, square, clue, each with allowThis, compute and make
    ///      public, in that order.
    /// @param fee The encrypted entry fee.
    /// @param feeProof The input proof for `fee`.
    /// @param square The encrypted square to dig.
    /// @param squareProof The input proof for `square`.
    /// @return huntId The hunt this call started.
    function run(
        externalEuint64 fee,
        bytes calldata feeProof,
        externalEuint8 square,
        bytes calldata squareProof
    ) external returns (uint256 huntId) {
        cusdt.confidentialTransferAndCall(address(game), fee, feeProof, "");
        huntId = game.liveHuntOf(address(this));
        game.dig(huntId, square, squareProof);

        (bytes32 treasure, bytes32 paid, bytes32 winnings, bytes32[6] memory squares, bytes32[6] memory clues) = game
            .handlesOf(huntId);
        _tryEach(Target.Treasure, treasure);
        _tryEach(Target.Paid, paid);
        _tryEach(Target.Winnings, winnings);
        _tryEach(Target.Square, squares[0]);
        _tryEach(Target.Clue, clues[0]);
    }

    /// @notice One use of one hunt value. Only this contract may call it, from `run`.
    /// @dev Reverts with OnlySelf for any other caller, and with Zama's access list or executor error when
    ///      this contract may not use `handle`. The paid flag is an ebool, the winnings a euint64, and the
    ///      treasure, square and clue are euint8.
    /// @param target Which hunt value `handle` is.
    /// @param action What to try.
    /// @param handle The handle.
    function attempt(Target target, Action action, bytes32 handle) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (target == Target.Paid) {
            ebool flag = ebool.wrap(handle);
            if (action == Action.AllowThis) FHE.allowThis(flag);
            else if (action == Action.Compute) FHE.not(flag);
            else FHE.makePubliclyDecryptable(flag);
        } else if (target == Target.Winnings) {
            euint64 amount = euint64.wrap(handle);
            if (action == Action.AllowThis) FHE.allowThis(amount);
            else if (action == Action.Compute) FHE.add(amount, uint64(0));
            else FHE.makePubliclyDecryptable(amount);
        } else {
            euint8 byteValue = euint8.wrap(handle);
            if (action == Action.AllowThis) FHE.allowThis(byteValue);
            else if (action == Action.Compute) FHE.add(byteValue, uint8(0));
            else FHE.makePubliclyDecryptable(byteValue);
        }
    }

    function _tryEach(Target target, bytes32 handle) private {
        _try(target, Action.AllowThis, handle);
        _try(target, Action.Compute, handle);
        _try(target, Action.MakePublic, handle);
    }

    function _try(Target target, Action action, bytes32 handle) private {
        try this.attempt(target, action, handle) {
            emit Tried(target, action, handle, true, "");
        } catch (bytes memory reason) {
            emit Tried(target, action, handle, false, reason);
        }
    }
}
