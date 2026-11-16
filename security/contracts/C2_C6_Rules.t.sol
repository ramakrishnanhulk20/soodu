// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// C2.1, C2.2, C2.3 and C6.1 on a fork of Sepolia, against the real deployed game.
//
// C2 the deployed contract's own clue rule, clueOf, is asked about all 65,536 pairs of treasure and dig and
//    compared with a reference written here from the threat model's words, not copied from the contract.
//    Run on a fork only so that 65,536 calls do not load a public RPC: clueOf is pure, so the answer is the
//    deployed bytecode's own.
// C6 which storage slots a dig writes, on the game and on Zama's access list, is the same for two hunts with
//    different treasures and different squares, once the hunt's own position is taken out.
// Does NOT cover: the encrypted clue path value by value (a fork cannot open a clue); the live scripts
//    compare opened clues with clueOf for the hunts they reveal.

import { SoloHunt } from "soodu/SoloHunt.sol";
import { ForkBase } from "./ForkBase.sol";

contract C2_Clue is ForkBase {
    /// @dev The rule as the threat model states it: distance 0 is a hit (5), 1 is 4, 2 to 3 is 3, 4 to 6 is 2,
    ///      7 to 10 is 1, 11 or more is 0. Distance is steps along columns plus steps along rows; a square's
    ///      column is its low 4 bits and its row its high 4 bits.
    function _reference(uint256 treasure, uint256 dug) internal pure returns (uint8) {
        uint256 tc = treasure % 16;
        uint256 tr = treasure / 16;
        uint256 dc = dug % 16;
        uint256 dr = dug / 16;
        uint256 distance = (tc > dc ? tc - dc : dc - tc) + (tr > dr ? tr - dr : dr - tr);
        if (distance == 0) return 5;
        if (distance == 1) return 4;
        if (distance <= 3) return 3;
        if (distance <= 6) return 2;
        if (distance <= 10) return 1;
        return 0;
    }

    /// @dev One treasure against all 256 digs. Its own external call, so each row starts with fresh memory:
    ///      65,536 calls made from one frame run the test out of memory.
    function checkRow(uint256 treasure) external view returns (uint256[6] memory seen, uint256 wraps) {
        for (uint256 dug = 0; dug < 256; ++dug) {
            (bool went, bytes memory back) = address(game).staticcall(abi.encodeCall(SoloHunt.clueOf, (uint8(treasure), uint8(dug))));
            require(went && back.length == 32, "clueOf reverted for a pair of squares");
            uint256 clue = abi.decode(back, (uint256));
            require(clue < 6, "a clue outside 0 to 5");
            require(clue == _reference(treasure, dug), "the deployed clue rule differs from the written one");
            seen[clue]++;
            // Pairs where a plain subtraction on some axis would wrap below zero.
            if (treasure % 16 < dug % 16 || treasure / 16 < dug / 16) wraps++;
        }
    }

    function test_C2_everyPairOfTreasureAndDigFollowsTheWrittenRule() public {
        uint256[6] memory seen;
        uint256 wraps;
        uint256 pairs;
        for (uint256 treasure = 0; treasure < 256; ++treasure) {
            (uint256[6] memory row, uint256 rowWraps) = this.checkRow(treasure);
            for (uint256 level = 0; level < 6; ++level) {
                seen[level] += row[level];
                pairs += row[level];
            }
            wraps += rowWraps;
        }
        assertEq(pairs, 65_536, "not every pair was checked");
        emit log_named_uint("pairs checked", pairs);
        emit log_named_uint("pairs where one axis runs the other way (a plain subtraction would wrap)", wraps);
        for (uint256 level = 0; level < 6; ++level) emit log_named_uint(string.concat("pairs with clue ", vm.toString(level)), seen[level]);
        assertEq(seen[5], 256, "a hit must be exactly the 256 pairs where the dig is the treasure");
        assertEq(game.UNPAID_CLUE(), 7, "the unpaid clue is not 7");
    }

    function test_C2_3_theEncodingExampleAndTheCorners() public view {
        // Column 3, row 10 is 0xA3.
        assertEq(uint256(10) * 16 + 3, 0xA3, "encoding");
        assertEq(game.clueOf(0xA3, 0xA3), 5, "same square");
        assertEq(game.clueOf(0xA3, 0xA4), 4, "one column over");
        assertEq(game.clueOf(0xA3, 0xA2), 4, "one column back");
        assertEq(game.clueOf(0xA3, 0xB3), 4, "one row down");
        assertEq(game.clueOf(0xA3, 0x93), 4, "one row up");
        assertEq(game.clueOf(0xA3, 0x03), 1, "ten rows up");
        // Opposite corners: 15 + 15 steps. With an 8-bit wrap this would come out wrong.
        assertEq(game.clueOf(0x00, 0xFF), 0, "corner to corner");
        assertEq(game.clueOf(0xFF, 0x00), 0, "corner to corner, reversed");
        assertEq(game.clueOf(0x0F, 0xF0), 0, "the other corners");
        assertEq(game.clueOf(0xF0, 0x0F), 0, "the other corners, reversed");
    }
}

contract C6_Shape is ForkBase {
    struct Trace {
        bytes32[] gameWrites;
        uint256 aclWrites;
        uint256 executorWrites;
        uint256 tokenWrites;
    }

    function _digTrace(uint256 huntId, uint256 which) internal returns (Trace memory trace) {
        vm.record();
        _aliceDig(huntId, which);
        (, trace.gameWrites) = vm.accesses(address(game));
        (, bytes32[] memory aclWrites) = vm.accesses(address(acl));
        (, bytes32[] memory executorWrites) = vm.accesses(executor);
        (, bytes32[] memory tokenWrites) = vm.accesses(address(cusdt));
        trace.aclWrites = aclWrites.length;
        trace.executorWrites = executorWrites.length;
        trace.tokenWrites = tokenWrites.length;
        vm.stopRecord();
    }

    /// @dev Two hunts with different treasures, each dug once on a different square: the game writes the same
    ///      slots of the hunt's record in the same order, and Zama's access list is written the same number
    ///      of times.
    function test_C6_1_aDigWritesTheSameSlotsWhateverTheSecrets() public {
        uint256 first = _alicePaidHunt();
        Trace memory a = _digTrace(first, 0);
        vm.prank(alice);
        game.finish(first);
        uint256 second = _start(alice, 5 * CUSDT_UNIT);
        Trace memory b = _digTrace(second, 1);
        (bytes32 treasureA,,,,) = game.handlesOf(first);
        (bytes32 treasureB,,,,) = game.handlesOf(second);
        assertTrue(treasureA != treasureB, "the two hunts share a treasure handle");

        assertEq(a.gameWrites.length, b.gameWrites.length, "the two digs wrote a different number of game slots");
        uint256 baseA = uint256(_huntSlot(first, 0));
        uint256 baseB = uint256(_huntSlot(second, 0));
        for (uint256 i = 0; i < a.gameWrites.length; ++i) {
            assertEq(uint256(a.gameWrites[i]) - baseA, uint256(b.gameWrites[i]) - baseB, "the two digs wrote different slots of their hunt records");
            assertLt(uint256(a.gameWrites[i]) - baseA, 18, "a dig wrote outside its own hunt record");
        }
        assertEq(a.aclWrites, b.aclWrites, "the two digs wrote Zama's access list a different number of times");
        assertEq(a.executorWrites, b.executorWrites, "the two digs wrote the executor a different number of times");
        assertEq(a.tokenWrites, 0, "a dig wrote cUSDT");
        assertEq(b.tokenWrites, 0, "a dig wrote cUSDT");
        emit log_named_uint("game slots written by each dig, all inside the hunt's own record", a.gameWrites.length);
        emit log_named_uint("access list slots written by each dig", a.aclWrites);
    }
}
