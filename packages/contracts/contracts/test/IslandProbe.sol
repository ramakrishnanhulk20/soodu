// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, ebool, euint8, euint32, euint64, externalEuint8, externalEuint64 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { SharedIsland } from "../SharedIsland.sol";

/// @title IslandProbe
/// @notice A player contract for tests. In one transaction, `run` buys a book with this contract as the
///         player, digs once, then tries to use every island value whose handle it can see: the round's
///         treasure, marker and pot, the next pot, its own counted flag, square and clue, and a rival's
///         square and clue. Each value gets three tries: keep it (allowThis), compute on it, and make it
///         public. Each try runs in its own self-call, so a refusal is recorded in an event instead of
///         ending the transaction, and anything the island lent for this transaction only is still in
///         force when the try runs. It can also settle after burning compute, and dig several squares in
///         one transaction. Tests only.
contract IslandProbe is ZamaEthereumConfig {
    enum Target {
        Treasure,
        Marker,
        Pot,
        NextPot,
        Counted,
        Square,
        Clue,
        RivalSquare,
        RivalClue
    }

    enum Action {
        AllowThis,
        Compute,
        MakePublic
    }

    /// @notice The island this probe plays.
    SharedIsland public immutable island;
    /// @notice The island's cUSDT, which this probe pays the entry fee in.
    IERC7984ERC20Wrapper public immutable cusdt;

    /// @notice One try at using one island value.
    /// @param target Which value.
    /// @param action What was tried.
    /// @param handle The handle tried.
    /// @param succeeded Whether the try went through.
    /// @param reason The revert data when it did not, empty when it did.
    event Tried(Target indexed target, Action indexed action, bytes32 handle, bool succeeded, bytes reason);

    error OnlySelf();

    /// @param island_ The island to play.
    constructor(SharedIsland island_) {
        island = island_;
        cusdt = island_.cusdt();
    }

    /// @notice Buys a book as its own player, digs once, and tries all 27 uses, in this one call.
    /// @dev `fee` must be encrypted for cUSDT and this contract, `square` for the island and this
    ///      contract, and this contract must hold the fee in cUSDT. Reverts when the entry or the dig
    ///      reverts. Emits Tried 27 times: each target in enum order, each with allowThis, compute and
    ///      make public, in that order.
    /// @param fee The encrypted entry fee.
    /// @param feeProof The input proof for `fee`.
    /// @param square The encrypted square to dig.
    /// @param squareProof The input proof for `square`.
    /// @param rivalSquare A square handle of another player's book.
    /// @param rivalClue A clue handle of another player's book.
    /// @return bookId The book this call bought.
    function run(
        externalEuint64 fee,
        bytes calldata feeProof,
        externalEuint8 square,
        bytes calldata squareProof,
        bytes32 rivalSquare,
        bytes32 rivalClue
    ) external returns (uint32 bookId) {
        cusdt.confidentialTransferAndCall(address(island), fee, feeProof, "");
        bookId = island.bookCount();
        island.dig(bookId, square, squareProof);

        (bytes32 treasure, bytes32 marker, bytes32 pot) = island.roundHandlesOf(island.openRoundId());
        (bytes32 counted, bytes32[6] memory squares, bytes32[6] memory clues, ) = island.bookHandlesOf(bookId);
        _tryEach(Target.Treasure, treasure);
        _tryEach(Target.Marker, marker);
        _tryEach(Target.Pot, pot);
        _tryEach(Target.NextPot, island.nextPotHandle());
        _tryEach(Target.Counted, counted);
        _tryEach(Target.Square, squares[0]);
        _tryEach(Target.Clue, clues[0]);
        _tryEach(Target.RivalSquare, rivalSquare);
        _tryEach(Target.RivalClue, rivalClue);
    }

    /// @notice One use of one island value. Only this contract may call it, from `run`.
    /// @dev Reverts with OnlySelf for any other caller, and with Zama's access list or executor error when
    ///      this contract may not use `handle`. The counted flag is an ebool, the marker a euint32, the
    ///      pots euint64, and the treasure, squares and clues euint8.
    /// @param target Which value `handle` is.
    /// @param action What to try.
    /// @param handle The handle.
    function attempt(Target target, Action action, bytes32 handle) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (target == Target.Counted) {
            ebool flag = ebool.wrap(handle);
            if (action == Action.AllowThis) FHE.allowThis(flag);
            else if (action == Action.Compute) FHE.not(flag);
            else FHE.makePubliclyDecryptable(flag);
        } else if (target == Target.Marker) {
            euint32 marker = euint32.wrap(handle);
            if (action == Action.AllowThis) FHE.allowThis(marker);
            else if (action == Action.Compute) FHE.eq(marker, uint32(0));
            else FHE.makePubliclyDecryptable(marker);
        } else if (target == Target.Pot || target == Target.NextPot) {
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

    /// @notice Spends `rounds` encrypted multiplications on fresh values of its own, then settles.
    /// @dev Each round multiplies two new encryptions of constants no other round uses, so no round builds
    ///      on another and the meter's depth limit cannot trip before its total. Reverts with whatever the
    ///      burn or the settle reverts with.
    /// @param rounds How many multiplications to burn first.
    /// @param bookId Passed to settle.
    /// @param digIndex Passed to settle.
    /// @param winningBook Passed to settle.
    /// @param proof Passed to settle.
    function burnThenSettle(uint256 rounds, uint32 bookId, uint8 digIndex, uint32 winningBook, bytes calldata proof) external {
        for (uint256 i = 0; i < rounds; ++i) {
            FHE.mul(FHE.asEuint64(uint64(2 * i + 1)), FHE.asEuint64(uint64(2 * i + 2)));
        }
        island.settle(bookId, digIndex, winningBook, proof);
    }

    /// @notice Buys one book and digs up to six squares with it, all in this one call.
    /// @dev `fee` must be encrypted for cUSDT and this contract, each square for the island and this
    ///      contract, each with its own proof. Reverts when the entry or any dig reverts.
    /// @param fee The encrypted entry fee.
    /// @param feeProof The input proof for `fee`.
    /// @param squares The encrypted squares to dig, in order.
    /// @param proofs The input proof for each square.
    /// @return bookId The book this call bought.
    function enterAndDig(
        externalEuint64 fee,
        bytes calldata feeProof,
        externalEuint8[] calldata squares,
        bytes[] calldata proofs
    ) external returns (uint32 bookId) {
        cusdt.confidentialTransferAndCall(address(island), fee, feeProof, "");
        bookId = island.bookCount();
        for (uint256 i = 0; i < squares.length; ++i) {
            island.dig(bookId, squares[i], proofs[i]);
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
