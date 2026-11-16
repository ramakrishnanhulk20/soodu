// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// C4.2 and C1.5 on a fork of Sepolia, against the real deployed game: the exact blocks at which the dig
// window closes, a stranger may finish, and the treasure may be made public. A live chain cannot be stopped
// on a chosen block; a fork can.
// Does NOT cover: confirmReveal with a genuine proof (a fork has no key holders; the live script does it).

import { Vm } from "forge-std/Vm.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { ForkBase } from "./ForkBase.sol";

contract C4_Transitions is ForkBase {
    function test_C4_2_digWindowClosesAndAStrangerMayFinishOnTheSameBlock() public {
        uint256 huntId = _alicePaidHunt();
        uint256 deadline = uint256(_startBlock(huntId)) + game.digWindow();

        // The last block of the window: the player still digs, a stranger still cannot finish.
        vm.roll(deadline - 1);
        vm.prank(stranger);
        vm.expectRevert(SoloHunt.NotYetFinishable.selector);
        game.finish(huntId);
        _aliceDig(huntId, 0);
        assertEq(_digs(huntId), 1, "the dig on the last block of the window failed");

        // The deadline block: the dig is refused, and the stranger's finish goes through. Never both.
        vm.roll(deadline);
        vm.prank(alice);
        vm.expectRevert(SoloHunt.DigWindowClosed.selector);
        game.dig(huntId, _external(aliceSquares[1]), aliceProof);
        vm.prank(stranger);
        game.finish(huntId);
        assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Finished), "the stranger's finish at the deadline failed");
        assertEq(_finishBlock(huntId), deadline, "finishBlock is not the block of the finish");

        vm.prank(alice);
        vm.expectRevert(SoloHunt.NotLive.selector);
        game.dig(huntId, _external(aliceSquares[1]), aliceProof);
    }

    function test_C4_2_thePlayerMayFinishAtAnyTime() public {
        uint256 huntId = _alicePaidHunt();
        vm.prank(alice);
        game.finish(huntId);
        assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Finished), "a zero-dig finish by the player failed");
        assertFalse(_pending(huntId), "a zero-dig finish deferred its payout");

        // And after the window, with digs made, the player still finishes.
        uint256 second = _start(alice, 5 * CUSDT_UNIT);
        _aliceDig(second, 0);
        vm.roll(uint256(_startBlock(second)) + game.digWindow() + 1_000);
        vm.prank(alice);
        game.finish(second);
        assertEq(uint256(_stage(second)), uint256(SoloHunt.Stage.Finished), "the player's late finish failed");
    }

    function test_C1_5_theTreasureGoesPublicOnlyFromFinishPlus96() public {
        uint256 huntId = _alicePaidHunt();
        _aliceDig(huntId, 0);
        vm.prank(alice);
        game.finish(huntId);
        uint256 due = uint256(_finishBlock(huntId)) + game.revealDelay();
        assertEq(game.revealDelay(), 96, "the live reveal delay is not 96");
        (bytes32 treasure, bytes32 paid, bytes32 winnings, bytes32[6] memory squares, bytes32[6] memory clues) = game.handlesOf(huntId);
        bytes32 found = _foundOf(huntId);

        // Every block from the finish to one before the due block: refused, and nothing is public.
        for (uint256 blockNumber = _finishBlock(huntId); blockNumber < due; ++blockNumber) {
            vm.roll(blockNumber);
            vm.prank(stranger);
            vm.expectRevert(SoloHunt.RevealTooEarly.selector);
            game.requestReveal(huntId);
        }
        assertFalse(acl.isAllowedForDecryption(treasure), "the treasure is public before the delay");
        vm.prank(alice);
        vm.expectRevert(SoloHunt.NotRevealed.selector);
        game.publish(huntId);

        vm.roll(due);
        vm.recordLogs();
        vm.prank(stranger);
        game.requestReveal(huntId);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.RevealRequested), "the reveal was not requested at finish + 96");
        assertTrue(acl.isAllowedForDecryption(treasure), "the treasure is not public after the request");
        // Only the treasure: the request publishes nothing else.
        uint256 published;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == address(acl) && logs[i].topics[0] == keccak256("AllowedForDecryption(address,bytes32[])")) {
                bytes32[] memory list = abi.decode(logs[i].data, (bytes32[]));
                for (uint256 j = 0; j < list.length; ++j) {
                    assertEq(list[j], treasure, "requestReveal made something other than the treasure public");
                    published++;
                }
            }
        }
        assertEq(published, 1, "requestReveal did not publish exactly one handle");
        bytes32[5] memory stillSecret = [paid, found, winnings, squares[0], clues[0]];
        for (uint256 i = 0; i < stillSecret.length; ++i) {
            assertFalse(acl.isAllowedForDecryption(stillSecret[i]), "the request made a second value public");
        }

        vm.expectRevert(SoloHunt.NotFinished.selector);
        game.requestReveal(huntId);
        vm.prank(stranger);
        vm.expectRevert(SoloHunt.NotPlayer.selector);
        game.publish(huntId);

        // A forged confirmation: no proof, a random proof, and a proof-shaped blob. None may set the square.
        bytes[3] memory forged = [bytes(""), abi.encodePacked(keccak256("not a proof")), abi.encodePacked(uint8(1), bytes32(0), bytes32(0), uint8(27))];
        for (uint256 i = 0; i < forged.length; ++i) {
            vm.prank(stranger);
            vm.expectRevert();
            game.confirmReveal(huntId, 0x4b, forged[i]);
        }
        assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.RevealRequested), "a forged confirmation changed the stage");

        vm.prank(alice);
        game.publish(huntId);
        bytes32[4] memory nowPublic = [paid, winnings, squares[0], clues[0]];
        for (uint256 i = 0; i < nowPublic.length; ++i) {
            assertTrue(acl.isAllowedForDecryption(nowPublic[i]), "publish left a value of the hunt sealed");
        }
        vm.prank(alice);
        vm.expectRevert(SoloHunt.AlreadyPublished.selector);
        game.publish(huntId);
    }

    function test_C1_5_theConstructorRefusesADelayOf95() public {
        vm.expectRevert(SoloHunt.RevealDelayTooShort.selector);
        new SoloHunt(IERC7984ERC20Wrapper(address(cusdt)), IERC20(address(usdt)), 300, 95, gameOwner);
        SoloHunt local = new SoloHunt(IERC7984ERC20Wrapper(address(cusdt)), IERC20(address(usdt)), 300, 96, gameOwner);
        assertEq(local.revealDelay(), 96, "a delay of 96 was not accepted");
        assertEq(game.MIN_REVEAL_DELAY(), 96, "the live minimum is not 96");
    }
}
