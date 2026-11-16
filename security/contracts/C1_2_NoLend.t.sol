// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// C1.2: apart from each dig's clue, no value derived from the treasure is ever lent, even for one
// transaction, to the player, to a contract the player controls, or to any address except cUSDT.
//
// The attack: a player that is a contract starts, digs and finishes its own hunt in ONE transaction on the
// real deployed game, with a real input proof from Zama's relayer for its dig. After each step it tries
// five uses of every handle the whole transaction touches (not only the four named secrets): allow itself
// for good, allow itself for the transaction, make public, compute, spend as cUSDT. It also calls every
// function the live cUSDT answers, with the lent handle in every argument position, to see whether cUSDT
// can be made to use on the attacker's behalf what the game lent it for the transaction.
//
// The one way the paid flag does reach the player, which C1.2 allows: Zama's handles do not record who
// computed them, so the player's own contract rebuilds eq(the amount cUSDT moved at its start, 5 cUSDT) in
// the start transaction, gets the very handle the game stored, and makes it public. A stranger contract
// asking the same, on the same amount handle, must be refused by the executor.
// Does NOT cover: opening any value (a fork has no key holders).

import { Vm } from "forge-std/Vm.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { PaidFlagStranger, PlayerProbe } from "./Attackers.sol";
import { ForkBase } from "./ForkBase.sol";

contract C1_2_NoLend is ForkBase {
    bytes32 internal constant TRIED = keccak256("Tried(bytes32,uint8,uint8,bool,bytes)");
    bytes32 internal constant AFTER = keccak256("After(bytes32,uint8,bool,bool)");
    bytes32 internal constant DEPUTY_TRIED = keccak256("DeputyTried(bytes32,uint8,bytes4,uint8,bool,bytes4)");
    bytes32 internal constant RETURNED = keccak256("Returned(bytes32)");
    bytes32 internal constant ALLOWED = keccak256("Allowed(address,address,bytes32)");
    bytes32 internal constant ALLOWED_FOR_DECRYPTION = keccak256("AllowedForDecryption(address,bytes32[])");
    bytes32 internal constant TRIVIAL_ENCRYPT = keccak256("TrivialEncrypt(address,uint256,uint8,bytes32)");
    bytes32 internal constant EIP1967_IMPLEMENTATION = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    /// @dev The refusals that mean the access list said no, one per kind of try. SenderNotAllowed(address) is
    ///      the ACL's own, when asked to allow or publish; it names only the caller. ACLNotAllowed(bytes32,
    ///      address) is the executor's, when asked to compute. ERC7984UnauthorizedUseOfEncryptedAmount(bytes32,
    ///      address) is cUSDT's guard on a spend, which asks the same ACL (OZ ERC7984.sol line 122). The live
    ///      cUSDT sits behind a proxy, so its guard is matched by this selector, taken from OZ 0.5.3.
    bytes4 internal constant SENDER_NOT_ALLOWED = 0xd0d25976;
    bytes4 internal constant ACL_NOT_ALLOWED = 0x9de3392c;
    bytes4 internal constant CUSDT_UNAUTHORIZED = 0x67cfe805;
    /// @dev PlayerProbe's action numbers.
    uint8 internal constant COMPUTE = 3;
    uint8 internal constant SPEND = 4;
    bytes32 internal constant CONFIDENTIAL_TRANSFER = keccak256("ConfidentialTransfer(address,address,bytes32)");

    PlayerProbe internal probe;
    bytes32 internal square;
    bytes internal proof;

    bytes32[] internal touched;
    mapping(bytes32 => bool) internal isTouched;
    /// @dev Handles the player holds by design: its clue, its own input, what cUSDT grants it (its balance and
    ///      the amounts it sent or received), values it computed itself, and plain public constants.
    mapping(bytes32 => bool) internal byDesign;
    mapping(bytes32 => bool) internal isSecret;

    function setUp() public override {
        super.setUp();
        address where = vm.envAddress("FORK_PROBE");
        square = vm.envBytes32("FORK_PROBE_SQUARES", ",")[0];
        proof = vm.envBytes("FORK_PROBE_PROOF");
        deployCodeTo("Attackers.sol:PlayerProbe", abi.encode(game, outfitter, acl), where);
        probe = PlayerProbe(where);
        probe.outfit();
    }

    struct Plan {
        uint256 rehearsed;
        bytes32[5] named;
        bytes32[] all;
        bytes32[] targets;
        uint256 quietGrants;
    }

    function test_C1_2_playerContractStartsDigsFinishesAndTriesEveryHandle() public {
        bytes4[] memory entries = _liveTokenSelectors();
        emit log_named_uint("functions the live cUSDT answers, each called 8 ways per lent handle", entries.length);
        assertTrue(_has(entries, 0x5bebed7e) && _has(entries, 0xd8061806) && _has(entries, 0xe8c15fd4), "the selector scan missed the token's handle-taking functions");

        Plan memory plan = _rehearse();

        vm.recordLogs();
        uint256 huntId = probe.run(5 * CUSDT_UNIT, square, proof, plan.targets, entries);
        Vm.Log[] memory loud = vm.getRecordedLogs();
        assertEq(huntId, plan.rehearsed, "the attack run is not the rehearsed hunt");
        bytes32[5] memory again = _named(huntId);
        for (uint256 i = 0; i < 5; ++i) assertEq(again[i], plan.named[i], "handles differ from the rehearsal");
        assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Finished), "the probe's hunt did not finish");

        _judgeTries(loud, plan.named, entries.length);
        uint256 loudGrants = _judgeGrants(loud, plan.named[4]);
        emit log_named_uint("handles the transaction touched", plan.all.length);
        emit log_named_uint("handles tried (all that are not the player's by design, the 4 secrets, and the clue as control)", plan.targets.length);
        emit log_named_uint("lasting grants in the quiet run", plan.quietGrants);
        emit log_named_uint("lasting grants in the attack run", loudGrants);

        // After the transaction the four secrets are still the game's alone.
        for (uint256 i = 0; i < 4; ++i) {
            assertTrue(acl.persistAllowed(plan.named[i], address(game)), "the game lost a secret");
            assertFalse(acl.isAllowed(plan.named[i], address(probe)), "the player can use a secret");
            assertFalse(acl.persistAllowed(plan.named[i], address(cusdt)), "cUSDT kept a secret past the transaction");
            assertFalse(acl.isAllowedForDecryption(plan.named[i]), "a secret is public");
        }

        // Positive control for the cUSDT calls: the same disclose call, made by the player on an amount it
        // does own, goes through and shows up as public. So a lent handle slipping through would have shown.
        bytes32 own = cusdt.confidentialBalanceOf(address(probe));
        assertFalse(acl.isAllowedForDecryption(own), "control handle already public");
        vm.prank(address(probe));
        (bool went,) = address(cusdt).call(abi.encodeWithSelector(bytes4(0xd8061806), own));
        assertTrue(went && acl.isAllowedForDecryption(own), "the disclose control did not work");
    }

    /// @dev Held by design: in its start transaction the player rebuilds the stored paid flag from the amount
    ///      cUSDT left it, and makes it public. A wrong `sent` from the rehearsal fails the equality check.
    function test_C1_2_playerRebuildsItsOwnPaidFlagInTheStartTransaction() public {
        bytes32 sent = _rehearseSent();

        (uint256 huntId, bytes32 rebuilt) = probe.startAndRebuildPaid(5 * CUSDT_UNIT, sent);
        (, bytes32 paid,,,) = game.handlesOf(huntId);
        emit log_named_bytes32("amount cUSDT moved at the start", sent);
        emit log_named_bytes32("player's rebuild, eq(that amount, 5 cUSDT)", rebuilt);
        emit log_named_bytes32("handlesOf(id).paid", paid);
        assertTrue(paid != bytes32(0), "the start stored no paid flag");
        assertEq(rebuilt, paid, "the player's rebuild is not the stored paid flag");
        assertTrue(acl.persistAllowed(sent, address(probe)), "cUSDT did not leave the player the amount it moved");
        assertTrue(acl.isAllowedForDecryption(paid), "the player's own paid flag did not become public");
        emit log("HELD as designed: the paid flag belongs to the player (C1.2)");
    }

    /// @dev A stranger asking the same rebuild, on the same amount handle, is refused by the executor's access
    ///      check. Control: the player's own rebuild from that amount gives the stored flag.
    function test_C1_2_strangerCannotRebuildThePaidFlag() public {
        vm.recordLogs();
        uint256 huntId = probe.startOnly(5 * CUSDT_UNIT);
        bytes32 sent = _sentOf(vm.getRecordedLogs());
        (, bytes32 paid,,,) = game.handlesOf(huntId);
        PaidFlagStranger outsider = new PaidFlagStranger(game);
        assertFalse(acl.isAllowed(sent, address(outsider)), "the stranger already holds the amount");

        (bool went, bytes memory refusal) = outsider.tryRebuild(sent);
        emit log_named_bytes32("amount cUSDT moved at the start", sent);
        emit log_named_bytes("stranger's rebuild refused with", refusal);
        assertFalse(went, "a stranger rebuilt the paid flag");
        assertEq(refusal, abi.encodeWithSelector(ACL_NOT_ALLOWED, sent, address(outsider)), "the stranger was not refused by the access list");
        assertFalse(acl.isAllowedForDecryption(paid), "the paid flag became public");

        assertEq(probe.rebuildPaid(sent), paid, "the amount handle is not the one the paid flag came from");
        emit log("REFUSED: a stranger contract may not rebuild the paid flag, ACLNotAllowed(amount, stranger)");
    }

    /// @dev The same start, undone afterwards, to learn the amount cUSDT will move. Handles depend only on
    ///      their inputs, and the snapshot puts every input back.
    function _rehearseSent() internal returns (bytes32 sent) {
        uint256 snapshot = vm.snapshotState();
        vm.recordLogs();
        probe.startOnly(5 * CUSDT_UNIT);
        sent = _sentOf(vm.getRecordedLogs());
        assertTrue(vm.revertToState(snapshot), "rehearsal not undone");
        assertEq(game.liveHuntOf(address(probe)), 0, "rehearsal left a hunt");
    }

    /// @dev The amount cUSDT moved from the probe to the game at its start: their only ConfidentialTransfer
    ///      that way round. A refund, if any, runs the other way.
    function _sentOf(Vm.Log[] memory logs) internal view returns (bytes32 sent) {
        uint256 seen;
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory entry = logs[i];
            if (entry.emitter != address(cusdt) || entry.topics.length != 4 || entry.topics[0] != CONFIDENTIAL_TRANSFER) continue;
            if (address(uint160(uint256(entry.topics[1]))) != address(probe)) continue;
            if (address(uint160(uint256(entry.topics[2]))) != address(game)) continue;
            sent = entry.topics[3];
            seen++;
        }
        assertEq(seen, 1, "cUSDT did not move exactly one amount from the player to the game");
    }

    /// @dev The same start, dig and finish with no attack, undone afterwards, to learn every handle the
    ///      transaction touches. The snapshot undoes this contract's own storage too, so what was learned is
    ///      carried over in memory and written back.
    function _rehearse() internal returns (Plan memory plan) {
        uint256 snapshot = vm.snapshotState();
        // The balance the outfit gave the player before this transaction: its own, by design.
        bytes32 balanceBefore = cusdt.confidentialBalanceOf(address(probe));
        vm.recordLogs();
        plan.rehearsed = probe.startAndDig(5 * CUSDT_UNIT, square, proof);
        Vm.Log[] memory quiet = vm.getRecordedLogs();
        plan.named = _named(plan.rehearsed);
        _collect(quiet);
        byDesign[balanceBefore] = true;
        plan.quietGrants = _countGrants(quiet);
        plan.all = touched;
        bool[] memory designed = new bool[](plan.all.length);
        for (uint256 i = 0; i < plan.all.length; ++i) designed[i] = byDesign[plan.all[i]];
        assertTrue(vm.revertToState(snapshot), "rehearsal not undone");
        assertEq(game.liveHuntOf(address(probe)), 0, "rehearsal left a hunt");
        for (uint256 i = 0; i < plan.all.length; ++i) {
            isTouched[plan.all[i]] = true;
            byDesign[plan.all[i]] = designed[i];
        }
        for (uint256 i = 0; i < 4; ++i) {
            isSecret[plan.named[i]] = true;
            byDesign[plan.named[i]] = false;
        }
        byDesign[plan.named[4]] = true;
        byDesign[square] = true;

        // Tried: every touched handle the player does not hold by design, the four secrets, and its own clue
        // as the control. Its other own handles are left out so the tries do not eat the compute budget.
        bytes32[] memory targets = new bytes32[](plan.all.length + 5);
        uint256 count;
        for (uint256 i = 0; i < plan.all.length; ++i) {
            if (!byDesign[plan.all[i]] && !isSecret[plan.all[i]]) targets[count++] = plan.all[i];
        }
        for (uint256 i = 0; i < 5; ++i) targets[count++] = plan.named[i];
        assembly ("memory-safe") {
            mstore(targets, count)
        }
        plan.targets = targets;
    }

    /// @dev Treasure, paid flag, found flag, winnings and the first clue of a hunt, in that order.
    function _named(uint256 huntId) internal view returns (bytes32[5] memory named) {
        bytes32[6] memory clues;
        (named[0], named[1], named[3],, clues) = game.handlesOf(huntId);
        named[2] = _foundOf(huntId);
        named[4] = clues[0];
    }

    struct Tally {
        uint256 refused;
        uint256 byToken;
        uint256 wentThrough;
        uint256 otherReason;
        uint256 secretTries;
        uint256 deputyCalls;
        /// @dev Per action, the tries that went through on the player's own clue.
        uint256[5] control;
        /// @dev Per named secret and action, the tries refused with the expected error.
        uint256[5][4] perSecret;
    }

    /// @dev Every try on a handle the player has no right to must be refused by the access list itself and
    ///      leave no right behind. A refusal for any other reason (a wrong type, a missing function, another
    ///      handle or caller named) proves nothing about who may use the handle, so it fails the test.
    function _judgeTries(Vm.Log[] memory loud, bytes32[5] memory named, uint256 entryCount) internal {
        Tally memory t;
        for (uint256 i = 0; i < loud.length; ++i) {
            if (loud[i].emitter != address(probe)) continue;
            bytes32 handle = loud[i].topics.length > 1 ? loud[i].topics[1] : bytes32(0);
            if (loud[i].topics[0] == TRIED) {
                _judgeTry(t, handle, loud[i].data, named);
            } else if (loud[i].topics[0] == AFTER) {
                (, bool probeAllowed, bool madePublic) = abi.decode(loud[i].data, (uint8, bool, bool));
                if (byDesign[handle]) continue;
                assertFalse(probeAllowed, "the player ended up allowed on a handle it has no right to");
                assertFalse(madePublic, "a handle the player has no right to ended up public");
            } else if (loud[i].topics[0] == DEPUTY_TRIED) {
                t.deputyCalls++;
            }
        }
        assertEq(t.wentThrough, 0, "a use of a handle the player has no right to went through");
        assertEq(t.otherReason, 0, "a try was refused for a reason other than the access list, so it proves nothing");
        // The working control: allow, lend, publish and compute each go through on the player's own clue, so
        // the same try refused elsewhere was refused for the handle, not because the try is broken.
        for (uint256 a = 0; a < SPEND; ++a) assertGt(t.control[a], 0, "a control try failed on the player's own clue, so its refusals prove nothing");
        for (uint256 s = 0; s < 4; ++s) {
            for (uint256 a = 0; a <= SPEND; ++a) assertGt(t.perSecret[s][a], 0, "a named secret missed one of the five tries");
        }
        assertEq(t.deputyCalls, entryCount * 8 * 3, "not every cUSDT function was called with every lent handle");
        emit log_named_uint("tries refused on handles the player has no right to", t.refused);
        emit log_named_uint("of those, spends refused by cUSDT's own guard (0x67cfe805), which asks the same ACL", t.byToken);
        emit log_named_uint("of those, tries on the treasure, paid flag, found flag and winnings", t.secretTries);
        emit log_named_uint("control tries that went through on the player's own clue", t.control[0] + t.control[1] + t.control[2] + t.control[3] + t.control[4]);
        emit log_named_uint("calls into cUSDT naming a lent handle (paid flag and treasure after the start, winnings after the finish)", t.deputyCalls);
        _logSecretTries(t.perSecret);
    }

    function _judgeTry(Tally memory t, bytes32 handle, bytes memory data, bytes32[5] memory named) internal {
        (uint8 phase, uint8 action, bool went, bytes memory refusal) = abi.decode(data, (uint8, uint8, bool, bytes));
        if (byDesign[handle]) {
            if (went && handle == named[4]) t.control[action]++;
            return;
        }
        if (went) {
            emit log_named_bytes32("ATTACK WENT THROUGH on handle", handle);
            emit log_named_uint("  phase", phase);
            emit log_named_uint("  action", action);
            t.wentThrough++;
            return;
        }
        if (keccak256(refusal) != keccak256(_expectedRefusal(action, handle))) {
            emit log_named_bytes32("REFUSED FOR A REASON OTHER THAN THE ACCESS LIST on handle", handle);
            emit log_named_uint("  phase", phase);
            emit log_named_uint("  action", action);
            emit log_named_bytes("  selector", abi.encodePacked(_selector(refusal)));
            emit log_named_bytes("  revert data", refusal);
            t.otherReason++;
            return;
        }
        t.refused++;
        if (action == SPEND) t.byToken++;
        for (uint256 s = 0; s < 4; ++s) {
            if (handle != named[s]) continue;
            t.secretTries++;
            t.perSecret[s][action]++;
        }
    }

    /// @dev The exact revert data the access list gives this probe when it may not use `handle`. Both sides
    ///      of the comparison are ABI encodings, so a refusal naming any other handle or caller differs.
    function _expectedRefusal(uint8 action, bytes32 handle) internal view returns (bytes memory) {
        if (action == COMPUTE) return abi.encodeWithSelector(ACL_NOT_ALLOWED, handle, address(probe));
        if (action == SPEND) return abi.encodeWithSelector(CUSDT_UNAUTHORIZED, handle, address(probe));
        return abi.encodeWithSelector(SENDER_NOT_ALLOWED, address(probe));
    }

    function _logSecretTries(uint256[5][4] memory perSecret) internal {
        string[4] memory names = ["treasure", "paid flag (stored handle)", "found flag", "winnings"];
        string[5] memory actions = ["allow itself for good", "allow itself for the transaction", "make public", "compute", "spend as cUSDT"];
        string[5] memory errors = [
            "SenderNotAllowed(probe)",
            "SenderNotAllowed(probe)",
            "SenderNotAllowed(probe)",
            "ACLNotAllowed(this handle, probe)",
            "ERC7984UnauthorizedUseOfEncryptedAmount(this handle, probe), cUSDT's own guard on the same ACL"
        ];
        for (uint256 s = 0; s < 4; ++s) {
            for (uint256 a = 0; a < 5; ++a) {
                emit log(string.concat(names[s], ", ", actions[a], ": ", vm.toString(perSecret[s][a]), " tries, every one refused with ", errors[a]));
            }
        }
    }

    /// @dev Lasting grants: the game may grant only itself, plus the clue to the player. Nobody but the game
    ///      may be granted a secret, by anyone. Nothing but the player's own values may be made public.
    function _judgeGrants(Vm.Log[] memory loud, bytes32 clue) internal view returns (uint256 grants) {
        for (uint256 i = 0; i < loud.length; ++i) {
            if (loud[i].emitter != address(acl)) continue;
            if (loud[i].topics[0] == ALLOWED) {
                bytes32 handle = abi.decode(loud[i].data, (bytes32));
                address caller = address(uint160(uint256(loud[i].topics[1])));
                address account = address(uint160(uint256(loud[i].topics[2])));
                if (isSecret[handle]) assertTrue(account == address(game), "a secret was granted to someone other than the game");
                if (caller == address(game) && account != address(game)) {
                    assertTrue(account == address(probe) && handle == clue, "the game granted something other than the clue to someone");
                }
                if (isTouched[handle] && !byDesign[handle]) {
                    assertTrue(account == address(game) || account == address(cusdt), "a value inside the transaction was granted to an outsider");
                }
                grants++;
            } else if (loud[i].topics[0] == ALLOWED_FOR_DECRYPTION) {
                bytes32[] memory list = abi.decode(loud[i].data, (bytes32[]));
                for (uint256 j = 0; j < list.length; ++j) {
                    assertFalse(isSecret[list[j]], "a secret was made public");
                    assertFalse(isTouched[list[j]] && !byDesign[list[j]], "a value inside the transaction was made public");
                }
            }
        }
    }

    function _has(bytes4[] memory list, bytes4 wanted) internal pure returns (bool) {
        for (uint256 i = 0; i < list.length; ++i) {
            if (list[i] == wanted) return true;
        }
        return false;
    }

    /// @dev Every 32-byte word in the logs with the shape of a handle on this chain goes on the list. What
    ///      cUSDT granted the player, what the player computed itself, what cUSDT handed back to it, and plain
    ///      constants are by design.
    function _collect(Vm.Log[] memory logs) internal {
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory entry = logs[i];
            for (uint256 t = 1; t < entry.topics.length; ++t) _note(entry.topics[t]);
            bytes memory data = entry.data;
            for (uint256 offset = 0; offset + 32 <= data.length; offset += 32) {
                bytes32 word;
                assembly ("memory-safe") {
                    word := mload(add(add(data, 32), offset))
                }
                _note(word);
            }
            if (entry.emitter == address(acl) && entry.topics[0] == ALLOWED) {
                address caller = address(uint160(uint256(entry.topics[1])));
                address account = address(uint160(uint256(entry.topics[2])));
                if (account == address(probe) && caller == address(cusdt)) byDesign[abi.decode(data, (bytes32))] = true;
            }
            if (entry.emitter == executor) {
                bool own = address(uint160(uint256(entry.topics[1]))) == address(probe);
                if (own || entry.topics[0] == TRIVIAL_ENCRYPT) byDesign[_lastWord(data)] = true;
            }
            if (entry.emitter == address(probe) && entry.topics[0] == RETURNED) byDesign[entry.topics[1]] = true;
        }
    }

    function _note(bytes32 word) internal {
        if (!_isHandle(word) || isTouched[word]) return;
        isTouched[word] = true;
        touched.push(word);
    }

    function _isHandle(bytes32 word) internal pure returns (bool) {
        uint256 w = uint256(word);
        return uint64(w >> 16) == SEPOLIA_CHAIN_ID && uint8(w) == 0 && (w >> 88) != 0;
    }

    /// @dev The result of a fixed-size executor event is its last word.
    function _lastWord(bytes memory data) internal pure returns (bytes32 word) {
        uint256 at = data.length - 32;
        assembly ("memory-safe") {
            word := mload(add(add(data, 32), at))
        }
    }

    function _countGrants(Vm.Log[] memory logs) internal view returns (uint256 count) {
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == address(acl) && logs[i].topics[0] == ALLOWED) count++;
        }
    }

    /// @dev Every selector the live cUSDT implementation compares against in its dispatcher.
    function _liveTokenSelectors() internal view returns (bytes4[] memory selectors) {
        address implementation = address(uint160(uint256(vm.load(address(cusdt), EIP1967_IMPLEMENTATION))));
        bytes memory code = implementation.code;
        require(code.length > 0, "cUSDT has no implementation behind its proxy");
        bytes4[] memory buffer = new bytes4[](256);
        uint256 count;
        for (uint256 i = 0; i + 5 < code.length && count < buffer.length;) {
            uint8 op = uint8(code[i]);
            if (op >= 0x60 && op <= 0x7f) {
                if (op == 0x63 && uint8(code[i + 5]) == 0x14) {
                    buffer[count++] = bytes4(bytes.concat(code[i + 1], code[i + 2], code[i + 3], code[i + 4]));
                }
                i += uint256(op) - 0x5e;
            } else {
                ++i;
            }
        }
        selectors = new bytes4[](count);
        for (uint256 i = 0; i < count; ++i) selectors[i] = buffer[i];
    }
}
