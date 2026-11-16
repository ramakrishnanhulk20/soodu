// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// C3.3, C3.6, C3.7 and C3.8 on a fork of Sepolia, against the real deployed game.
//
// C3.3 a hunt pays out at most once, to its stored player, and no caller can force the payout to be
//      deferred by starving it of gas or of Zama's compute meter (its total, or its depth).
// C3.6 a hunt starts only inside a genuine cUSDT callback.
// C3.7 the owner cannot touch a started hunt; pause blocks only new starts; cUSDT cannot be rescued.
// C3.8 nothing can be re-entered, even by a token that turned hostile.
// Does NOT cover: any encrypted amount (a fork cannot open one); the live scripts open the real balances.

import { Vm } from "forge-std/Vm.sol";
import { euint64 } from "@fhevm/solidity/lib/FHE.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IHCULimitErrors } from "soodu/interfaces/IHCULimitErrors.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { DepthAttacker, HostileToken, MeterBurner } from "./Attackers.sol";
import { ForkBase, ICusdt } from "./ForkBase.sol";

abstract contract MoneyBase is ForkBase {
    bytes32 internal constant HUNT_FINISHED = keccak256("HuntFinished(uint256,address,bool)");
    bytes32 internal constant CONFIDENTIAL_TRANSFER = keccak256("ConfidentialTransfer(address,address,bytes32)");
    bytes32 internal constant ATTACKER_FINISH = keccak256("Finish(bool,bytes4)");

    /// @dev Alice's paid hunt with one real dig, rolled to the block from which anyone may finish it.
    function _huntPastDeadline() internal returns (uint256 huntId) {
        huntId = _alicePaidHunt();
        _aliceDig(huntId, 0);
        vm.roll(uint256(_startBlock(huntId)) + game.digWindow());
    }

    /// @dev True when the logs hold a cUSDT transfer from the game to `to`.
    function _paidTo(Vm.Log[] memory logs, address to) internal view returns (bool) {
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter != address(cusdt) || logs[i].topics[0] != CONFIDENTIAL_TRANSFER) continue;
            if (address(uint160(uint256(logs[i].topics[1]))) == address(game) && address(uint160(uint256(logs[i].topics[2]))) == to) return true;
        }
        return false;
    }

    function _countTransfersFromGame(Vm.Log[] memory logs) internal view returns (uint256 count) {
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == address(cusdt) && logs[i].topics[0] == CONFIDENTIAL_TRANSFER && address(uint160(uint256(logs[i].topics[1]))) == address(game)) count++;
        }
    }

    /// @dev What an attacker contract's own finish did: (went, refusal selector).
    function _attackerFinish(Vm.Log[] memory logs, address attacker) internal pure returns (bool found, bool went, bytes4 refusal) {
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == attacker && logs[i].topics[0] == ATTACKER_FINISH) {
                (went, refusal) = abi.decode(logs[i].data, (bool, bytes4));
                return (true, went, refusal);
            }
        }
    }
}

contract C3_3_Payout is MoneyBase {
    function test_C3_3_strangerFinishPaysTheStoredPlayerOnce() public {
        uint256 huntId = _alicePaidHunt();
        _aliceDig(huntId, 0);
        vm.roll(uint256(_startBlock(huntId)) + game.digWindow() - 1);
        vm.prank(stranger);
        vm.expectRevert(SoloHunt.NotYetFinishable.selector);
        game.finish(huntId);

        vm.roll(uint256(_startBlock(huntId)) + game.digWindow());
        vm.recordLogs();
        vm.prank(stranger);
        game.finish(huntId);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_paidTo(logs, alice), "the payout did not go to the stored player");
        assertFalse(_paidTo(logs, stranger), "the caller was paid");
        assertEq(_countTransfersFromGame(logs), 1, "the game sent cUSDT more than once");
        assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Finished), "not finished");
        assertFalse(_pending(huntId), "the payout was deferred");
        assertEq(game.liveHuntOf(alice), 0, "alice still has a live hunt");

        address[3] memory callers = [alice, stranger, gameOwner];
        for (uint256 i = 0; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(SoloHunt.NotLive.selector);
            game.finish(huntId);
            vm.prank(callers[i]);
            vm.expectRevert(SoloHunt.NoPayoutPending.selector);
            game.claimPayout(huntId);
        }
    }

    /// @dev A stranger's finish at every gas limit from 30,000 up, in steps of 1,000: it reverts or it pays.
    function test_C3_3_noGasLimitForcesADeferral() public {
        uint256 huntId = _huntPastDeadline();
        uint256 floor = game.PAYOUT_GAS() + game.PAYOUT_GAS() / 63 + 10_000;
        uint256 reverted;
        uint256 outOfGasNamed;
        uint256 paid;
        uint256 deferred;
        uint256 lowestPaid;
        for (uint256 gasLimit = 30_000; gasLimit <= floor + 400_000; gasLimit += 1_000) {
            uint256 snapshot = vm.snapshotState();
            vm.prank(stranger);
            (bool went, bytes memory reason) = address(game).call{ gas: gasLimit }(abi.encodeCall(SoloHunt.finish, (huntId)));
            if (went) {
                if (_pending(huntId)) {
                    deferred++;
                    emit log_named_uint("DEFERRED at gas", gasLimit);
                } else {
                    paid++;
                    if (lowestPaid == 0) lowestPaid = gasLimit;
                }
            } else {
                reverted++;
                if (_selector(reason) == SoloHunt.PayoutOutOfGas.selector) outOfGasNamed++;
                assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Live), "a reverted finish changed the stage");
            }
            vm.revertToState(snapshot);
        }
        emit log_named_uint("gas limits tried", reverted + paid + deferred);
        emit log_named_uint("reverted (hunt left live)", reverted);
        emit log_named_uint("of those, with PayoutOutOfGas", outOfGasNamed);
        emit log_named_uint("finished and paid", paid);
        emit log_named_uint("finished with the payout deferred", deferred);
        emit log_named_uint("lowest gas limit that paid", lowestPaid);
        assertEq(deferred, 0, "some gas limit forced a deferral");
        assertGt(paid, 0, "no gas limit in the sweep paid, so the sweep proves nothing");
        assertGt(outOfGasNamed, 0, "PayoutOutOfGas was never seen");
    }

    /// @dev A stranger burns Zama's per-transaction compute total, then finishes, in one transaction.
    function test_C3_3_burningTheComputeTotalNeverDefers() public {
        uint256 huntId = _huntPastDeadline();
        MeterBurner burner = new MeterBurner();
        uint256 paid;
        uint256 refusedByMeter;
        uint256 burnerOwn;
        uint256 deferred;
        uint256 otherRefusal;
        for (uint256 rounds = 0; rounds <= 40; ++rounds) {
            uint256 snapshot = vm.snapshotState();
            vm.recordLogs();
            try burner.burnThenFinish(game, huntId, rounds) {
                (, bool went, bytes4 refusal) = _attackerFinish(vm.getRecordedLogs(), address(burner));
                if (went) {
                    if (_pending(huntId)) {
                        deferred++;
                        emit log_named_uint("DEFERRED after burn rounds", rounds);
                    } else {
                        paid++;
                    }
                } else if (refusal == SoloHunt.PayoutOutOfCompute.selector) {
                    refusedByMeter++;
                    assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Live), "a refused finish changed the stage");
                } else {
                    otherRefusal++;
                    emit log_named_bytes32("finish refused with", bytes32(refusal));
                }
            } catch {
                burnerOwn++;
            }
            vm.revertToState(snapshot);
        }
        emit log_named_uint("burn sizes tried", 41);
        emit log_named_uint("finish paid", paid);
        emit log_named_uint("finish reverted PayoutOutOfCompute (hunt left live)", refusedByMeter);
        emit log_named_uint("the burner's own burn was refused before finish ran", burnerOwn);
        emit log_named_uint("finish deferred", deferred);
        assertEq(deferred, 0, "a compute burn forced a deferral");
        assertEq(otherRefusal, 0, "finish was refused for an unexpected reason");
        assertGt(refusedByMeter, 0, "no burn size made the meter refuse the payment, so the attack was not exercised");
        assertGt(paid, 0, "no burn size let the payment through, so the control is missing");
    }

    /// @dev A stranger builds one deep chain of operations, sends its result as cUSDT to the bank, to the
    ///      player or to both, which makes those balances deep, then finishes. The payout computes on the deep
    ///      balance, so Zama's DEPTH cap refuses it, a different error from the total. The earlier tests only
    ///      ever reached the total.
    function test_C3_3_deepeningABalanceNeverDefers() public {
        uint256 huntId = _huntPastDeadline();
        DepthAttacker deep = new DepthAttacker(cusdt, outfitter);
        deep.outfit();
        uint256[4] memory counts; // paid, refused by the meter, attacker's own step refused, deferred
        uint256 otherRefusal;
        for (uint256 target = 0; target < 3; ++target) {
            for (uint256 muls = 0; muls <= 8; ++muls) {
                for (uint256 adds = 0; adds <= 24; adds += 3) {
                    uint256 snapshot = vm.snapshotState();
                    vm.recordLogs();
                    try deep.deepenThenFinish(game, huntId, alice, muls, adds, target != 1, target != 0) {
                        (, bool went, bytes4 refusal) = _attackerFinish(vm.getRecordedLogs(), address(deep));
                        if (went) {
                            if (_pending(huntId)) {
                                counts[3]++;
                                emit log_named_uint("DEFERRED with muls", muls);
                                emit log_named_uint("  adds", adds);
                                emit log_named_uint("  target", target);
                            } else {
                                counts[0]++;
                            }
                        } else if (refusal == SoloHunt.PayoutOutOfCompute.selector) {
                            counts[1]++;
                            assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Live), "a refused finish changed the stage");
                        } else {
                            otherRefusal++;
                            emit log_named_bytes32("finish refused with", bytes32(refusal));
                        }
                    } catch {
                        counts[2]++;
                    }
                    vm.revertToState(snapshot);
                }
            }
        }
        emit log_named_uint("chain shapes tried (3 targets x 9 multiply counts x 9 add counts)", 243);
        emit log_named_uint("finish paid", counts[0]);
        emit log_named_uint("finish reverted PayoutOutOfCompute (hunt left live)", counts[1]);
        emit log_named_uint("the attacker's own chain or transfer was refused before finish ran", counts[2]);
        emit log_named_uint("finish deferred", counts[3]);
        assertEq(counts[3], 0, "a deep balance forced a deferral");
        assertEq(otherRefusal, 0, "finish was refused for an unexpected reason");
        assertGt(counts[1], 0, "no chain made the depth cap refuse the payment, so the attack was not exercised");
        assertGt(counts[0], 0, "no chain let the payment through, so the control is missing");
    }

    /// @dev The depth cap is what refused: with the same chain and the depth cap lifted on the fork, it pays.
    function test_C3_3_theDeepRefusalIsTheDepthCap() public {
        uint256 huntId = _huntPastDeadline();
        DepthAttacker deep = new DepthAttacker(cusdt, outfitter);
        deep.outfit();
        // The window between "the attacker's own transfer no longer fits" and "the payment still fits" is
        // narrow, so both step sizes are searched: multiplications for the bulk, additions for the last part.
        uint256 foundMuls = type(uint256).max;
        uint256 foundAdds;
        for (uint256 muls = 0; muls <= 8 && foundMuls == type(uint256).max; ++muls) {
            for (uint256 adds = 0; adds <= 24 && foundMuls == type(uint256).max; ++adds) {
                uint256 snapshot = vm.snapshotState();
                vm.recordLogs();
                try deep.deepenThenFinish(game, huntId, alice, muls, adds, true, false) {
                    (, bool went, bytes4 refusal) = _attackerFinish(vm.getRecordedLogs(), address(deep));
                    if (!went && refusal == SoloHunt.PayoutOutOfCompute.selector) (foundMuls, foundAdds) = (muls, adds);
                } catch { }
                vm.revertToState(snapshot);
            }
        }
        assertTrue(foundMuls != type(uint256).max, "no chain reached the refusal");
        emit log_named_uint("chained multiplications in the first chain whose payment is refused", foundMuls);
        emit log_named_uint("chained additions on top", foundAdds);
        emit log_named_uint("live depth cap", meter.getMaxHCUDepthPerTx());
        emit log_named_uint("live total cap", meter.getMaxHCUPerTx());
        // Read first: a prank is used up by the next call, and reading the cap inline would be that call.
        uint48 totalCap = meter.getMaxHCUPerTx();
        address zamaOwner = acl.owner();
        vm.prank(zamaOwner);
        meter.setMaxHCUDepthPerTx(totalCap);
        vm.recordLogs();
        deep.deepenThenFinish(game, huntId, alice, foundMuls, foundAdds, true, false);
        (, bool wentNow,) = _attackerFinish(vm.getRecordedLogs(), address(deep));
        assertTrue(wentNow && !_pending(huntId), "with the depth cap lifted the same chain should pay");
    }

    /// @dev The one deferral there is: the token itself refuses. The hunt closes, and the claim pays the
    ///      stored player, once.
    function test_C3_3_tokenRefusalDefersAndTheClaimPaysThePlayerOnce() public {
        uint256 huntId = _alicePaidHunt();
        _aliceDig(huntId, 0);
        vm.mockCallRevert(address(cusdt), abi.encodeWithSelector(ICusdt.confidentialTransfer.selector), "token refuses");
        vm.prank(alice);
        game.finish(huntId);
        assertEq(uint256(_stage(huntId)), uint256(SoloHunt.Stage.Finished), "the hunt did not close");
        assertTrue(_pending(huntId), "the payout is not pending");
        assertEq(game.liveHuntOf(alice), 0, "alice is still stuck on a live hunt");

        vm.prank(stranger);
        vm.expectRevert();
        game.claimPayout(huntId);
        assertTrue(_pending(huntId), "a failed claim cleared the pending payout");

        vm.clearMockedCalls();
        vm.recordLogs();
        vm.prank(stranger);
        game.claimPayout(huntId);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_paidTo(logs, alice), "the claim did not pay the stored player");
        assertFalse(_paidTo(logs, stranger), "the claim paid its caller");
        assertEq(_countTransfersFromGame(logs), 1, "the claim sent cUSDT more than once");
        assertFalse(_pending(huntId), "still pending after the claim");

        vm.expectRevert(SoloHunt.NoPayoutPending.selector);
        game.claimPayout(huntId);
        vm.prank(alice);
        vm.expectRevert(SoloHunt.NotLive.selector);
        game.finish(huntId);
    }
}

contract C3_6_Callback is MoneyBase {
    function test_C3_6_anOperatorCannotStartAHuntWithAHoldersMoney() public {
        _outfit(alice);
        vm.prank(alice);
        cusdt.setOperator(stranger, uint48(block.timestamp + 1 days));
        assertTrue(cusdt.isOperator(alice, stranger), "the operator was not set");
        bytes32 fee = amounts.amount(5 * CUSDT_UNIT, stranger);
        vm.prank(stranger);
        vm.expectRevert(SoloHunt.OperatorNotAllowed.selector);
        cusdt.confidentialTransferFromAndCall(alice, address(game), fee, "");
        assertEq(game.liveHuntOf(alice), 0, "a hunt was started for alice");
        assertEq(game.liveHuntOf(stranger), 0, "a hunt was started for the operator");
    }

    function test_C3_6_callbackRefusesEveryForgedShape() public {
        bytes32 any = amounts.amount(5 * CUSDT_UNIT, address(game));
        uint256 before = game.huntCount();

        vm.prank(stranger);
        vm.expectRevert(SoloHunt.NotToken.selector);
        game.onConfidentialTransferReceived(stranger, stranger, euint64.wrap(any), "");
        vm.prank(gameOwner);
        vm.expectRevert(SoloHunt.NotToken.selector);
        game.onConfidentialTransferReceived(gameOwner, gameOwner, euint64.wrap(any), "");
        vm.prank(address(outfitter));
        vm.expectRevert(SoloHunt.NotToken.selector);
        game.onConfidentialTransferReceived(stranger, stranger, euint64.wrap(any), "");

        // Even from the token's own address, the shapes a genuine player start never has are refused.
        vm.startPrank(address(cusdt));
        vm.expectRevert(SoloHunt.OperatorNotAllowed.selector);
        game.onConfidentialTransferReceived(stranger, alice, euint64.wrap(any), "");
        vm.expectRevert(SoloHunt.BadPlayer.selector);
        game.onConfidentialTransferReceived(address(0), address(0), euint64.wrap(any), "");
        vm.expectRevert(SoloHunt.BadPlayer.selector);
        game.onConfidentialTransferReceived(address(game), address(game), euint64.wrap(any), "");
        vm.expectRevert(SoloHunt.DataNotEmpty.selector);
        game.onConfidentialTransferReceived(stranger, stranger, euint64.wrap(any), hex"01");
        vm.stopPrank();
        assertEq(game.huntCount(), before, "a forged callback started a hunt");

        // Through the real token: data, a second live hunt, and a paused game.
        _outfit(alice);
        bytes32 fee = amounts.amount(5 * CUSDT_UNIT, alice);
        vm.prank(alice);
        vm.expectRevert(SoloHunt.DataNotEmpty.selector);
        cusdt.confidentialTransferAndCall(address(game), fee, hex"00");
        vm.prank(alice);
        cusdt.confidentialTransferAndCall(address(game), fee, "");
        assertEq(game.huntCount(), before + 1, "the genuine start did not count");
        bytes32 again = amounts.amount(5 * CUSDT_UNIT, alice);
        vm.prank(alice);
        vm.expectRevert(SoloHunt.HuntAlreadyLive.selector);
        cusdt.confidentialTransferAndCall(address(game), again, "");
    }
}

contract C3_7_Owner is MoneyBase {
    bytes4 internal constant ENFORCED_PAUSE = bytes4(keccak256("EnforcedPause()"));
    bytes4 internal constant NOT_OWNER = bytes4(keccak256("OwnableUnauthorizedAccount(address)"));

    function test_C3_7_pauseStopsOnlyNewStartsAndTheOwnerCannotTouchAHunt() public {
        uint256 huntId = _alicePaidHunt();
        _outfit(stranger);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(NOT_OWNER, stranger));
        game.pause();
        vm.prank(gameOwner);
        game.pause();

        // A new start is refused while paused.
        bytes32 fee = amounts.amount(5 * CUSDT_UNIT, stranger);
        vm.prank(stranger);
        vm.expectRevert(ENFORCED_PAUSE);
        cusdt.confidentialTransferAndCall(address(game), fee, "");

        // The owner has no way into alice's live hunt.
        vm.startPrank(gameOwner);
        vm.expectRevert(SoloHunt.NotYetFinishable.selector);
        game.finish(huntId);
        vm.expectRevert(SoloHunt.NotPlayer.selector);
        game.dig(huntId, _external(aliceSquares[0]), aliceProof);
        vm.expectRevert(SoloHunt.NotPlayer.selector);
        game.publish(huntId);
        vm.expectRevert(SoloHunt.NoPayoutPending.selector);
        game.claimPayout(huntId);
        vm.expectRevert(SoloHunt.CusdtNotRescuable.selector);
        game.rescueERC20(IERC20(address(cusdt)), gameOwner, 1);
        vm.expectRevert(SoloHunt.RenounceDisabled.selector);
        game.renounceOwnership();
        vm.stopPrank();

        // Everything a started hunt needs still works while paused: dig, top-up, finish, reveal, publish.
        _aliceDig(huntId, 0);
        assertEq(_digs(huntId), 1, "dig failed while paused");
        uint256 depositsBefore = game.depositsTotal();
        vm.prank(stranger);
        outfitter.fundBank();
        assertEq(game.depositsTotal() - depositsBefore, outfitter.BANK_AMOUNT(), "top-up failed while paused");
        vm.recordLogs();
        vm.prank(alice);
        game.finish(huntId);
        assertTrue(_paidTo(vm.getRecordedLogs(), alice) && !_pending(huntId), "finish did not pay while paused");
        vm.roll(uint256(_finishBlock(huntId)) + game.revealDelay());
        vm.prank(stranger);
        game.requestReveal(huntId);
        vm.prank(alice);
        game.publish(huntId);
        assertTrue(game.paused(), "the game is no longer paused");

        // A stray plain token can be returned; it moves only that token.
        vm.prank(stranger);
        usdt.mint(address(game), 7 * CUSDT_UNIT);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(NOT_OWNER, stranger));
        game.rescueERC20(IERC20(address(usdt)), stranger, 7 * CUSDT_UNIT);
        bytes32 bankBefore = cusdt.confidentialBalanceOf(address(game));
        vm.prank(gameOwner);
        game.rescueERC20(IERC20(address(usdt)), gameOwner, 7 * CUSDT_UNIT);
        assertEq(usdt.balanceOf(gameOwner), 7 * CUSDT_UNIT, "the stray token did not come back");
        assertEq(cusdt.confidentialBalanceOf(address(game)), bankBefore, "the rescue touched the bank");

        vm.prank(gameOwner);
        game.unpause();
        vm.prank(stranger);
        cusdt.confidentialTransferAndCall(address(game), fee, "");
        assertTrue(game.liveHuntOf(stranger) != 0, "a start failed after unpause");
    }
}

contract C3_8_Reentry is MoneyBase {
    bytes4 internal constant REENTRANT = bytes4(keccak256("ReentrancyGuardReentrantCall()"));
    bytes4 internal constant NOT_OWNER = bytes4(keccak256("OwnableUnauthorizedAccount(address)"));

    uint256 internal aliceHunt;
    uint256 internal otherHunt;
    HostileToken internal hostile;

    /// @dev Two live hunts started through the real token, then the token's code is replaced by a hostile one.
    function _turnTokenHostile() internal {
        aliceHunt = _alicePaidHunt();
        _aliceDig(aliceHunt, 0);
        _outfit(stranger);
        otherHunt = _start(stranger, 5 * CUSDT_UNIT);
        HostileToken code = new HostileToken();
        vm.etch(address(cusdt), address(code).code);
        hostile = HostileToken(address(cusdt));
    }

    function _payloads() internal view returns (bytes[] memory calls, bytes4[] memory wanted, string[] memory names) {
        calls = new bytes[](11);
        wanted = new bytes4[](11);
        names = new string[](11);
        bytes32 any = bytes32(uint256(1));
        (names[0], calls[0], wanted[0]) = ("finish of the same hunt", abi.encodeCall(SoloHunt.finish, (aliceHunt)), REENTRANT);
        (names[1], calls[1], wanted[1]) = ("finish of another live hunt", abi.encodeCall(SoloHunt.finish, (otherHunt)), REENTRANT);
        (names[2], calls[2], wanted[2]) = ("claimPayout of the same hunt", abi.encodeCall(SoloHunt.claimPayout, (aliceHunt)), REENTRANT);
        (names[3], calls[3], wanted[3]) = ("fund", abi.encodeCall(SoloHunt.fund, (1)), REENTRANT);
        (names[4], calls[4], wanted[4]) = (
            "a start for alice through the token callback",
            abi.encodeCall(SoloHunt.onConfidentialTransferReceived, (alice, alice, euint64.wrap(any), "")),
            REENTRANT
        );
        // These four carry no guard. Each is stopped by the state finish has already written.
        (names[5], calls[5], wanted[5]) = ("dig of the other live hunt", abi.encodeCall(SoloHunt.dig, (otherHunt, _external(any), hex"01")), SoloHunt.NotPlayer.selector);
        (names[6], calls[6], wanted[6]) = ("dig of the hunt being finished", abi.encodeCall(SoloHunt.dig, (aliceHunt, _external(any), hex"01")), SoloHunt.NotLive.selector);
        (names[7], calls[7], wanted[7]) = ("requestReveal of the hunt being finished", abi.encodeCall(SoloHunt.requestReveal, (aliceHunt)), SoloHunt.RevealTooEarly.selector);
        (names[8], calls[8], wanted[8]) = ("confirmReveal of the hunt being finished", abi.encodeCall(SoloHunt.confirmReveal, (aliceHunt, 0, "")), SoloHunt.NotRevealRequested.selector);
        (names[9], calls[9], wanted[9]) = ("publish of the hunt being finished", abi.encodeCall(SoloHunt.publish, (aliceHunt)), SoloHunt.NotPlayer.selector);
        (names[10], calls[10], wanted[10]) = ("rescueERC20", abi.encodeCall(SoloHunt.rescueERC20, (IERC20(address(usdt)), stranger, 0)), NOT_OWNER);
    }

    function test_C3_8_hostileTokenCannotReenterDuringFinish() public {
        _turnTokenHostile();
        (bytes[] memory calls, bytes4[] memory wanted, string[] memory names) = _payloads();
        for (uint256 i = 0; i < calls.length; ++i) {
            uint256 snapshot = vm.snapshotState();
            hostile.arm(address(game), calls[i], false);
            vm.recordLogs();
            vm.prank(alice);
            game.finish(aliceHunt);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            assertEq(hostile.reentries(), 1, "the hostile token did not call back");
            assertFalse(hostile.lastWent(), string.concat("re-entered: ", names[i]));
            assertEq(_selector(hostile.lastReturn()), wanted[i], string.concat("unexpected refusal for: ", names[i]));
            emit log_named_string("refused inside finish", names[i]);
            uint256 finished;
            for (uint256 j = 0; j < logs.length; ++j) {
                if (logs[j].emitter == address(game) && logs[j].topics[0] == HUNT_FINISHED) finished++;
            }
            assertEq(finished, 1, "finish did not emit exactly one HuntFinished");
            assertEq(uint256(_stage(aliceHunt)), uint256(SoloHunt.Stage.Finished), "the hunt is not finished");
            assertFalse(_pending(aliceHunt), "a payout is pending");
            assertEq(uint256(_stage(otherHunt)), uint256(SoloHunt.Stage.Live), "the other hunt was touched");
            assertEq(game.liveHuntOf(alice), 0, "alice has a live hunt again");
            vm.revertToState(snapshot);
        }
    }

    function test_C3_8_hostileTokenCannotReenterDuringClaimPayout() public {
        _turnTokenHostile();
        hostile.arm(address(0), "", true);
        vm.prank(alice);
        game.finish(aliceHunt);
        assertTrue(_pending(aliceHunt), "the refusal did not defer the payout");
        (bytes[] memory calls, bytes4[] memory wanted, string[] memory names) = _payloads();
        // The hunt is finished now, so the dig of it and its own finish are refused for that reason first.
        for (uint256 i = 0; i < 5; ++i) {
            uint256 snapshot = vm.snapshotState();
            hostile.arm(address(game), calls[i], false);
            vm.prank(stranger);
            game.claimPayout(aliceHunt);
            assertEq(hostile.reentries(), 1, "the hostile token did not call back");
            assertFalse(hostile.lastWent(), string.concat("re-entered: ", names[i]));
            assertEq(_selector(hostile.lastReturn()), wanted[i], string.concat("unexpected refusal for: ", names[i]));
            emit log_named_string("refused inside claimPayout", names[i]);
            assertFalse(_pending(aliceHunt), "the claim did not clear the pending payout");
            vm.expectRevert(SoloHunt.NoPayoutPending.selector);
            game.claimPayout(aliceHunt);
            vm.revertToState(snapshot);
        }
    }

    function test_C3_8_hostileTokenCannotReenterDuringFund() public {
        _turnTokenHostile();
        uint256 amount = 50 * uint256(CUSDT_UNIT);
        vm.startPrank(stranger);
        usdt.mint(stranger, amount);
        usdt.approve(address(game), amount);
        vm.stopPrank();
        (bytes[] memory calls, bytes4[] memory wanted, string[] memory names) = _payloads();
        for (uint256 i = 0; i < 5; ++i) {
            uint256 snapshot = vm.snapshotState();
            uint256 depositsBefore = game.depositsTotal();
            uint256 huntsBefore = game.huntCount();
            hostile.arm(address(game), calls[i], false);
            vm.prank(stranger);
            game.fund(amount);
            assertEq(hostile.reentries(), 1, "the hostile token did not call back");
            assertFalse(hostile.lastWent(), string.concat("re-entered: ", names[i]));
            assertEq(_selector(hostile.lastReturn()), wanted[i], string.concat("unexpected refusal for: ", names[i]));
            emit log_named_string("refused inside fund", names[i]);
            assertEq(game.depositsTotal() - depositsBefore, amount, "the deposit counter moved by something other than the deposit");
            assertEq(game.huntCount(), huntsBefore, "a hunt started while the deposit was half done");
            vm.revertToState(snapshot);
        }
    }
}
