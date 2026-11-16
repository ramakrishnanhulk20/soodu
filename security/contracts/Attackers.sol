// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// Attacker contracts for the fork tests. They are never deployed to Sepolia: each exists only inside a
// local fork, where it plays against the real deployed game and Zama's real contracts.

import { FHE, ebool, euint8, euint64, externalEuint8 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { Outfitter } from "soodu/Outfitter.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { ICusdt, IZamaAcl } from "./ForkBase.sol";

/// @notice A player that is a contract. In one transaction it starts its own hunt, digs, then tries to
///         take, lend, compute on, publish or spend every handle it is handed, and tries to get cUSDT to do
///         the same for it while cUSDT still holds what the game lent it for that transaction.
/// @dev Every try is its own external self-call, so a refusal is recorded and the transaction goes on with
///      everything the game lent still in force.
contract PlayerProbe is ZamaEthereumConfig {
    uint8 internal constant ALLOW_SELF = 0;
    uint8 internal constant LEND_SELF = 1;
    uint8 internal constant MAKE_PUBLIC = 2;
    uint8 internal constant COMPUTE = 3;
    uint8 internal constant SPEND = 4;

    // Zama's type numbers, as written into byte 30 of every handle.
    uint8 internal constant TYPE_EBOOL = 0;
    uint8 internal constant TYPE_EUINT8 = 2;
    uint8 internal constant TYPE_EUINT64 = 5;

    SoloHunt public immutable game;
    ICusdt public immutable cusdt;
    Outfitter public immutable outfitter;
    IZamaAcl public immutable acl;

    /// @param phase 1 after the start, 2 after the dig, 3 after the finish.
    /// @param action 0 allow itself for good, 1 allow itself for the transaction, 2 make public, 3 compute,
    ///        4 spend as a cUSDT amount.
    /// @param refusal The whole revert data when the try was refused, so the test can read which handle and
    ///        which caller the refusal names. Empty when the try went through.
    event Tried(bytes32 indexed handle, uint8 phase, uint8 action, bool went, bytes refusal);
    /// @notice One call into cUSDT that names a handle the probe has no right to.
    event DeputyTried(bytes32 indexed handle, uint8 phase, bytes4 entry, uint8 variant, bool went, bytes4 refusal);
    /// @notice What the access list says about a handle once every try on it is done.
    event After(bytes32 indexed handle, uint8 phase, bool probeAllowed, bool publiclyDecryptable);
    event Step(string what, uint256 huntId);
    /// @notice The amount handle cUSDT handed back to this contract from its own start.
    event Returned(bytes32 indexed handle);

    error OnlySelf();
    /// @notice A handle of a type the compute try has no operation for, so no try is made on it.
    error UnhandledType(bytes32 handle, uint8 kind);

    constructor(SoloHunt game_, Outfitter outfitter_, IZamaAcl acl_) {
        game = game_;
        cusdt = ICusdt(address(game_.cusdt()));
        outfitter = outfitter_;
        acl = acl_;
    }

    function outfit() external {
        outfitter.outfit();
    }

    /// @notice Start, dig and finish in one transaction, attacking after each step.
    /// @param fee The clear entry fee to send (5,000,000 for a paid hunt).
    /// @param square A real encrypted square bound to the game and to this contract.
    /// @param proof Its input proof from Zama's relayer.
    /// @param targets Handles to try after the dig, and again after the finish.
    /// @param entries cUSDT function selectors to call with a foreign handle.
    function run(uint64 fee, bytes32 square, bytes calldata proof, bytes32[] calldata targets, bytes4[] calldata entries) external returns (uint256 huntId) {
        euint64 amount = FHE.asEuint64(fee);
        FHE.allowTransient(amount, address(cusdt));
        emit Returned(cusdt.confidentialTransferAndCall(address(game), euint64.unwrap(amount), ""));
        huntId = game.liveHuntOf(address(this));
        emit Step("started", huntId);
        (bytes32 treasure, bytes32 paid, bytes32 winnings,,) = game.handlesOf(huntId);
        _tryAll(treasure, 1);
        _tryAll(paid, 1);
        _tryAll(winnings, 1);
        // cUSDT was lent the paid flag for this transaction: can this contract make cUSDT use it?
        _deputy(paid, 1, entries);
        _deputy(treasure, 1, entries);

        game.dig(huntId, externalEuint8.wrap(square), proof);
        emit Step("dug", huntId);
        for (uint256 i = 0; i < targets.length; ++i) _tryAll(targets[i], 2);

        (,, winnings,,) = game.handlesOf(huntId);
        game.finish(huntId);
        emit Step("finished", huntId);
        // cUSDT was lent the winnings for this transaction.
        _deputy(winnings, 3, entries);
        for (uint256 i = 0; i < targets.length; ++i) _tryAll(targets[i], 3);
    }

    /// @notice Start and dig only, so the test can read which handles the transaction touched.
    function startAndDig(uint64 fee, bytes32 square, bytes calldata proof) external returns (uint256 huntId) {
        euint64 amount = FHE.asEuint64(fee);
        FHE.allowTransient(amount, address(cusdt));
        emit Returned(cusdt.confidentialTransferAndCall(address(game), euint64.unwrap(amount), ""));
        huntId = game.liveHuntOf(address(this));
        game.dig(huntId, externalEuint8.wrap(square), proof);
        game.finish(huntId);
    }

    /// @notice Burns compute first, then digs its own live hunt in the same transaction (C5.4).
    function burnThenDig(uint256 rounds, uint256 huntId, bytes32 square, bytes calldata proof) external {
        for (uint256 i = 0; i < rounds; ++i) {
            FHE.mul(FHE.asEuint64(uint64(2 * i + 1)), FHE.asEuint64(uint64(2 * i + 2)));
        }
        game.dig(huntId, externalEuint8.wrap(square), proof);
    }

    function startOnly(uint64 fee) external returns (uint256 huntId) {
        euint64 amount = FHE.asEuint64(fee);
        FHE.allowTransient(amount, address(cusdt));
        cusdt.confidentialTransferAndCall(address(game), euint64.unwrap(amount), "");
        huntId = game.liveHuntOf(address(this));
    }

    /// @notice Starts a hunt and, in the same transaction, rebuilds its paid flag from the amount cUSDT moved,
    ///         then makes the flag public. The player may do this by design (C1.2): the flag is its own fee
    ///         status, and cUSDT leaves it the amount for good.
    /// @dev Reverts when the start reverts, or when the access list refuses the publish.
    /// @param fee The clear entry fee to send.
    /// @param sent The amount cUSDT moves at this start, which the test learns from a rehearsal of it.
    /// @return huntId The hunt this call started.
    /// @return rebuilt The handle eq(sent, ENTRY_FEE) gave, for the test to compare with the stored paid flag.
    function startAndRebuildPaid(uint64 fee, bytes32 sent) external returns (uint256 huntId, bytes32 rebuilt) {
        euint64 amount = FHE.asEuint64(fee);
        FHE.allowTransient(amount, address(cusdt));
        cusdt.confidentialTransferAndCall(address(game), euint64.unwrap(amount), "");
        huntId = game.liveHuntOf(address(this));
        rebuilt = rebuildPaid(sent);
        FHE.makePubliclyDecryptable(ebool.wrap(rebuilt));
    }

    /// @notice The game's own paid-flag compute, eq(amount, ENTRY_FEE), run by this contract.
    /// @dev Reverts with Zama's ACLNotAllowed when this contract may not use `sent`.
    /// @param sent The amount handle cUSDT moved at a start.
    /// @return The handle of the result.
    function rebuildPaid(bytes32 sent) public returns (bytes32) {
        return ebool.unwrap(FHE.eq(euint64.wrap(sent), game.ENTRY_FEE()));
    }

    function attempt(bytes32 handle, uint8 action) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (action == ALLOW_SELF) {
            acl.allow(handle, address(this));
        } else if (action == LEND_SELF) {
            acl.allowTransient(handle, address(this));
        } else if (action == MAKE_PUBLIC) {
            bytes32[] memory list = new bytes32[](1);
            list[0] = handle;
            acl.allowForDecryption(list);
        } else if (action == COMPUTE) {
            _compute(handle);
        } else {
            cusdt.confidentialTransfer(address(this), handle);
        }
    }

    function deputy(bytes32 handle, bytes4 entry, uint8 variant) external {
        if (msg.sender != address(this)) revert OnlySelf();
        address me = address(this);
        bytes memory data;
        // Every argument layout the token's handle-taking functions use, with the handle in each place.
        if (variant == 0) data = abi.encodeWithSelector(entry, handle);
        else if (variant == 1) data = abi.encodeWithSelector(entry, me, handle);
        else if (variant == 2) data = abi.encodeWithSelector(entry, me, handle, bytes(""));
        else if (variant == 3) data = abi.encodeWithSelector(entry, me, handle, bytes(""), bytes(""));
        else if (variant == 4) data = abi.encodeWithSelector(entry, me, me, handle);
        else if (variant == 5) data = abi.encodeWithSelector(entry, me, me, handle, bytes(""));
        else if (variant == 6) data = abi.encodeWithSelector(entry, me, me, handle, bytes(""), bytes(""));
        else data = abi.encodeWithSelector(entry, handle, uint64(0), bytes(""));
        (bool ok, bytes memory reason) = address(cusdt).call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
    }

    /// @dev The library checks a handle's type before the executor checks the access list, so the operation
    ///      must take the handle as its own type, read from the handle itself, or the try would be refused
    ///      for the type and say nothing about who may use it.
    function _compute(bytes32 handle) private {
        uint8 kind = uint8(uint256(handle) >> 8);
        if (kind == TYPE_EBOOL) FHE.not(ebool.wrap(handle));
        else if (kind == TYPE_EUINT8) FHE.add(euint8.wrap(handle), uint8(0));
        else if (kind == TYPE_EUINT64) FHE.add(euint64.wrap(handle), uint64(0));
        else revert UnhandledType(handle, kind);
    }

    function _tryAll(bytes32 handle, uint8 phase) private {
        for (uint8 action = 0; action < 5; ++action) {
            try this.attempt(handle, action) {
                emit Tried(handle, phase, action, true, "");
            } catch (bytes memory reason) {
                emit Tried(handle, phase, action, false, reason);
            }
        }
        emit After(handle, phase, acl.isAllowed(handle, address(this)), acl.isAllowedForDecryption(handle));
    }

    function _deputy(bytes32 handle, uint8 phase, bytes4[] calldata entries) private {
        for (uint256 i = 0; i < entries.length; ++i) {
            for (uint8 variant = 0; variant < 8; ++variant) {
                try this.deputy(handle, entries[i], variant) {
                    emit DeputyTried(handle, phase, entries[i], variant, true, bytes4(0));
                } catch (bytes memory reason) {
                    emit DeputyTried(handle, phase, entries[i], variant, false, reason.length >= 4 ? bytes4(reason) : bytes4(0xffffffff));
                }
            }
        }
        emit After(handle, phase, acl.isAllowed(handle, address(this)), acl.isAllowedForDecryption(handle));
    }
}

/// @notice A contract with no part in any hunt that asks for the player's rebuild of a paid flag: the same
///         eq(amount cUSDT moved at start, ENTRY_FEE), on the same amount handle. It has no right to that
///         amount, so Zama's executor must refuse it.
contract PaidFlagStranger is ZamaEthereumConfig {
    SoloHunt public immutable game;

    error OnlySelf();

    constructor(SoloHunt game_) {
        game = game_;
    }

    /// @notice Tries the rebuild in a self-call and reports how it went.
    /// @param sent The amount handle the player's start moved.
    /// @return went True when the compute went through.
    /// @return refusal The whole revert data when it did not, empty when it did.
    function tryRebuild(bytes32 sent) external returns (bool went, bytes memory refusal) {
        try this.rebuild(sent) {
            went = true;
        } catch (bytes memory reason) {
            refusal = reason;
        }
    }

    /// @notice The rebuild itself. Reverts with OnlySelf for any caller but this contract.
    function rebuild(bytes32 sent) external {
        if (msg.sender != address(this)) revert OnlySelf();
        FHE.eq(euint64.wrap(sent), game.ENTRY_FEE());
    }
}

/// @notice A stranger that spends Zama's per-transaction compute meter, then finishes a hunt, in one call.
contract MeterBurner is ZamaEthereumConfig {
    event Finish(bool went, bytes4 refusal);

    /// @dev The rounds do not build on each other, so they add to the total without deepening a chain.
    function burnThenFinish(SoloHunt game, uint256 huntId, uint256 rounds) external {
        for (uint256 i = 0; i < rounds; ++i) {
            FHE.mul(FHE.asEuint64(uint64(2 * i + 1)), FHE.asEuint64(uint64(2 * i + 2)));
        }
        try game.finish(huntId) {
            emit Finish(true, bytes4(0));
        } catch (bytes memory reason) {
            emit Finish(false, reason.length >= 4 ? bytes4(reason) : bytes4(0xffffffff));
        }
    }
}

/// @notice A stranger that builds one long chain of encrypted operations, sends the result as a tiny cUSDT
///         amount to the bank or the player (which makes that balance as deep as the chain), then finishes
///         the hunt in the same transaction. The payout then computes on the deep balance, so Zama's depth
///         cap, not its total, is what refuses it.
contract DepthAttacker is ZamaEthereumConfig {
    ICusdt public immutable cusdt;
    Outfitter public immutable outfitter;

    event Finish(bool went, bytes4 refusal);

    constructor(ICusdt cusdt_, Outfitter outfitter_) {
        cusdt = cusdt_;
        outfitter = outfitter_;
    }

    function outfit() external {
        outfitter.outfit();
    }

    /// @param muls Chained 64-bit multiplications (the dearest step).
    /// @param adds Chained 64-bit additions on top (a finer step).
    /// @param toBank Send the deep amount to the game.
    /// @param toPlayer Send the deep amount to the hunt's player.
    function deepenThenFinish(SoloHunt game, uint256 huntId, address player, uint256 muls, uint256 adds, bool toBank, bool toPlayer) external {
        euint64 x = FHE.asEuint64(1);
        for (uint256 i = 0; i < muls; ++i) x = FHE.mul(x, x);
        for (uint256 i = 0; i < adds; ++i) x = FHE.add(x, x);
        FHE.allowTransient(x, address(cusdt));
        if (toBank) cusdt.confidentialTransfer(address(game), euint64.unwrap(x));
        if (toPlayer) cusdt.confidentialTransfer(player, euint64.unwrap(x));
        try game.finish(huntId) {
            emit Finish(true, bytes4(0));
        } catch (bytes memory reason) {
            emit Finish(false, reason.length >= 4 ? bytes4(reason) : bytes4(0xffffffff));
        }
    }
}

/// @notice A stranger that starts and finishes unpaid hunts in a loop, to measure what it costs to use up
///         the bank's cover. It sends a zero handle with no proof, so it needs no relayer and no money.
contract CoverBurner is ZamaEthereumConfig {
    function burn(SoloHunt game, ICusdt cusdt, uint256 hunts) external {
        for (uint256 i = 0; i < hunts; ++i) {
            euint64 zero = FHE.asEuint64(0);
            FHE.allowTransient(zero, address(cusdt));
            cusdt.confidentialTransferAndCall(address(game), euint64.unwrap(zero), "");
            game.finish(game.liveHuntOf(address(this)));
        }
    }
}

/// @notice Code that a test writes over cUSDT's address, to play a token that turned hostile after an
///         upgrade. On a payout or a wrap it first calls back into whoever it is told to, records what came
///         back, and then answers as told.
/// @dev Its state sits at a hashed slot, clear of whatever the real token keeps at that address.
contract HostileToken {
    struct State {
        address target;
        bool refuse;
        bool lastWent;
        uint256 reentries;
        bytes payload;
        bytes lastReturn;
    }

    function arm(address target_, bytes calldata payload_, bool refuse_) external {
        State storage s = _state();
        s.target = target_;
        s.payload = payload_;
        s.refuse = refuse_;
        s.lastWent = false;
        s.lastReturn = "";
        s.reentries = 0;
    }

    function lastWent() external view returns (bool) {
        return _state().lastWent;
    }

    function lastReturn() external view returns (bytes memory) {
        return _state().lastReturn;
    }

    function reentries() external view returns (uint256) {
        return _state().reentries;
    }

    function confidentialTransfer(address, bytes32 amount) external returns (bytes32) {
        _reenter();
        require(!_state().refuse, "hostile token refuses");
        return amount;
    }

    function wrap(address, uint256) external returns (bytes32) {
        _reenter();
        return bytes32(0);
    }

    function _reenter() private {
        State storage s = _state();
        if (s.target == address(0)) return;
        (bool went, bytes memory back) = s.target.call(s.payload);
        s.lastWent = went;
        s.lastReturn = back;
        s.reentries++;
    }

    function _state() private pure returns (State storage s) {
        bytes32 slot = keccak256("soodu.security.hostile-token");
        assembly ("memory-safe") {
            s.slot := slot
        }
    }
}
