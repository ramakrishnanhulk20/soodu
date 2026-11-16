// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// C5.1, C5.3 and C5.4 on a fork of Sepolia, against the real deployed game.
//
// C5.1 every function's encrypted compute, total and longest chain, is under half of Zama's limits.
// C5.3 a full bank refuses a start with a named error, and anyone's top-up reopens it: capacity cannot be
//      locked. Also measured here: what it costs to use cover up, against what it costs to put it back.
// C5.4 the compute meter is shared by a whole transaction: a dig that comes after someone's heavy work
//      reverts cleanly instead of half happening.

import { SoloHunt } from "soodu/SoloHunt.sol";
import { CoverBurner, PlayerProbe } from "./Attackers.sol";
import { ForkBase } from "./ForkBase.sol";

contract C5_Liveness is ForkBase {
    uint8 internal constant START = 0;
    uint8 internal constant DIG = 1;
    uint8 internal constant FINISH = 2;

    uint256 internal measuredHunt;

    error OnlySelf();

    /// @dev One game action, as its own external call so a refusal by the meter can be caught.
    function act(uint8 which) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (which == START) {
            bytes32 fee = cusdt.confidentialBalanceOf(alice);
            // The player's whole-balance handle is one she already holds; cUSDT needs it lent for the call.
            vm.prank(alice);
            acl.allowTransient(fee, address(cusdt));
            vm.prank(alice);
            cusdt.confidentialTransferAndCall(address(game), fee, "");
        } else if (which == DIG) {
            _aliceDig(measuredHunt, 0);
        } else {
            vm.prank(alice);
            game.finish(measuredHunt);
        }
    }

    /// @dev The smallest cap at which `which` still goes through: what the action uses.
    function _measure(uint8 which, bool depth) internal returns (uint256 used) {
        uint48 liveTotal = meter.getMaxHCUPerTx();
        uint48 liveDepth = meter.getMaxHCUDepthPerTx();
        address zamaOwner = acl.owner();
        uint256 low = 0;
        uint256 high = depth ? liveDepth : liveTotal;
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            uint256 snapshot = vm.snapshotState();
            vm.startPrank(zamaOwner);
            if (depth) {
                meter.setMaxHCUDepthPerTx(uint48(mid));
            } else {
                if (mid < liveDepth) meter.setMaxHCUDepthPerTx(uint48(mid));
                meter.setMaxHCUPerTx(uint48(mid));
            }
            vm.stopPrank();
            try this.act(which) {
                high = mid;
            } catch {
                low = mid;
            }
            vm.revertToState(snapshot);
        }
        return high;
    }

    function test_C5_1_everyActionUsesUnderHalfOfBothComputeLimits() public {
        uint256 liveTotal = meter.getMaxHCUPerTx();
        uint256 liveDepth = meter.getMaxHCUDepthPerTx();
        emit log_named_uint("live limit, total per transaction", liveTotal);
        emit log_named_uint("live limit, depth per transaction", liveDepth);
        _outfit(alice);

        uint256 startTotal = _measure(START, false);
        uint256 startDepth = _measure(START, true);
        this.act(START);
        measuredHunt = game.liveHuntOf(alice);
        require(measuredHunt != 0, "the measured start made no hunt");
        uint256 digTotal = _measure(DIG, false);
        uint256 digDepth = _measure(DIG, true);
        this.act(DIG);
        uint256 finishTotal = _measure(FINISH, false);
        uint256 finishDepth = _measure(FINISH, true);

        emit log_named_uint("start (cUSDT's own work included), total", startTotal);
        emit log_named_uint("start, depth", startDepth);
        emit log_named_uint("dig, total", digTotal);
        emit log_named_uint("dig, depth", digDepth);
        emit log_named_uint("finish (cUSDT's payment included), total", finishTotal);
        emit log_named_uint("finish, depth", finishDepth);
        uint256[3] memory totals = [startTotal, digTotal, finishTotal];
        uint256[3] memory depths = [startDepth, digDepth, finishDepth];
        for (uint256 i = 0; i < 3; ++i) {
            assertGt(totals[i], 0, "a measurement found nothing");
            assertLt(totals[i] * 2, liveTotal, "an action uses half or more of the total limit");
            assertLt(depths[i] * 2, liveDepth, "an action uses half or more of the depth limit");
        }
    }

    function test_C5_3_aFullBankRefusesAStartAndAnyonesTopUpReopensIt() public {
        _outfit(alice);
        uint256 full = game.depositsTotal() / game.MAX_PRIZE();
        vm.store(address(game), bytes32(HUNT_COUNT_SLOT), bytes32(full));
        assertEq(game.huntCount(), full, "the huntCount slot is not where this test thinks");
        assertEq(game.capacityLeft(), 0, "the bank is not full");

        bytes32 fee = amounts.amount(5 * CUSDT_UNIT, alice);
        vm.prank(alice);
        vm.expectRevert(SoloHunt.BankFull.selector);
        cusdt.confidentialTransferAndCall(address(game), fee, "");

        // A gift of cUSDT straight to the game is not counted as cover, and locks nothing.
        bytes32 gift = amounts.amount(50 * CUSDT_UNIT, alice);
        vm.prank(alice);
        cusdt.confidentialTransfer(address(game), gift);
        assertEq(game.capacityLeft(), 0, "a direct transfer changed the capacity");

        // The owner pauses: the top-up still works, by a stranger, with no money of their own.
        vm.prank(gameOwner);
        game.pause();
        vm.prank(stranger);
        outfitter.fundBank();
        assertEq(game.capacityLeft(), 1_000, "one top-up did not add cover for 1,000 hunts");
        vm.prank(gameOwner);
        game.unpause();

        vm.prank(alice);
        cusdt.confidentialTransferAndCall(address(game), fee, "");
        assertEq(game.huntCount(), full + 1, "the start after the top-up failed");
        assertEq(game.capacityLeft(), 999, "capacity after one start");

        // Topping up again and again never hits a ceiling of the game's own.
        for (uint256 i = 0; i < 5; ++i) {
            vm.prank(stranger);
            outfitter.fundBank();
        }
        assertEq(game.capacityLeft(), 5_999, "repeated top-ups stopped adding cover");
    }

    function test_C5_3_whatUsingUpCoverCostsAgainstPuttingItBack() public {
        CoverBurner burner = new CoverBurner();
        uint256 capacityBefore = game.capacityLeft();
        uint256 gasBefore = gasleft();
        burner.burn(game, cusdt, 1);
        uint256 burnGas = gasBefore - gasleft();
        assertEq(capacityBefore - game.capacityLeft(), 1, "the burner did not use up one hunt of cover");
        emit log_named_string("a fresh contract with no cUSDT and no relayer request", "started and finished an unpaid hunt in one transaction");
        emit log_named_uint("gas to use up one hunt of cover (start and finish)", burnGas);

        // How many fit in one transaction before Zama's compute meter stops it.
        uint256 mostInOne;
        for (uint256 hunts = 2; hunts <= 24; ++hunts) {
            uint256 snapshot = vm.snapshotState();
            try burner.burn(game, cusdt, hunts) {
                mostInOne = hunts;
            } catch {
                vm.revertToState(snapshot);
                break;
            }
            vm.revertToState(snapshot);
        }
        emit log_named_uint("most hunts of cover one transaction can use up", mostInOne);

        gasBefore = gasleft();
        vm.prank(stranger);
        outfitter.fundBank();
        uint256 fundGas = gasBefore - gasleft();
        emit log_named_uint("gas for one top-up, which adds cover for 1,000 hunts", fundGas);
        emit log_named_uint("gas an attacker spends to undo one top-up", burnGas * 1_000);
        emit log_named_uint("attacker gas per unit of defender gas", (burnGas * 1_000) / fundGas);
        assertGt(burnGas * 1_000, fundGas * 100, "using cover up is not at least 100 times dearer than replacing it");
    }

    function test_C5_4_aDigAfterSomeonesHeavyWorkRevertsWhole() public {
        address where = vm.envAddress("FORK_PROBE");
        bytes32 square = vm.envBytes32("FORK_PROBE_SQUARES", ",")[0];
        bytes memory proof = vm.envBytes("FORK_PROBE_PROOF");
        deployCodeTo("Attackers.sol:PlayerProbe", abi.encode(game, outfitter, acl), where);
        PlayerProbe probe = PlayerProbe(where);
        probe.outfit();
        uint256 huntId = probe.startOnly(5 * CUSDT_UNIT);

        uint256 went;
        uint256 refused;
        uint256 firstRefused;
        for (uint256 rounds = 0; rounds <= 36; ++rounds) {
            uint256 snapshot = vm.snapshotState();
            try probe.burnThenDig(rounds, huntId, square, proof) {
                assertEq(_digs(huntId), 1, "the dig went through without counting");
                went++;
            } catch {
                // The whole transaction reverted: no shovel used, nothing stored.
                assertEq(_digs(huntId), 0, "a refused dig used a shovel");
                (,,, bytes32[6] memory squares, bytes32[6] memory clues) = game.handlesOf(huntId);
                assertTrue(squares[0] == bytes32(0) && clues[0] == bytes32(0), "a refused dig left a handle behind");
                if (refused == 0) firstRefused = rounds;
                refused++;
            }
            vm.revertToState(snapshot);
        }
        emit log_named_uint("burn sizes after which the dig still went through", went);
        emit log_named_uint("burn sizes after which the dig reverted whole", refused);
        emit log_named_uint("first burn size (64-bit multiplications) that leaves no room for a dig", firstRefused);
        assertGt(went, 0, "the dig never went through, so the control is missing");
        assertGt(refused, 0, "the meter never refused the dig, so the case was not exercised");
        // After the refusals the hunt is untouched and a plain dig still works.
        probe.burnThenDig(0, huntId, square, proof);
        assertEq(_digs(huntId), 1, "the hunt could not be dug after the refused tries");
    }
}
