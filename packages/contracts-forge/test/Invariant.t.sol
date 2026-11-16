// Does NOT cover: Zama's real cUSDT or Sepolia, pause and rescue, operator or contract-wallet players, compute limits (lifted here), who may open which handle, or the Outfitter's bank top-up (its 1,000 hunts of cover would keep a run far from BankFull).
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { CommonBase } from "forge-std/Base.sol";
import { console } from "forge-std/console.sol";
import { StdUtils } from "forge-std/StdUtils.sol";
import { Vm } from "forge-std/Vm.sol";
import { StdFhevmCheatsSafe } from "@fhevm/forge/StdFhevmCheats.sol";
import { StdFhevmDecryptPublic } from "@fhevm/forge/StdFhevmDecryptPublic.sol";
import { StdFhevmEncrypt } from "@fhevm/forge/StdFhevmEncrypt.sol";
import { euint8, euint64, externalEuint8, externalEuint64 } from "encrypted-types/EncryptedTypes.sol";
import { IERC7984 } from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import { Outfitter } from "soodu/Outfitter.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { TestCusdtBlocking } from "soodu/test/TestCusdtBlocking.sol";
import { TestUSDT } from "soodu/test/TestUSDT.sol";
import { SooduFixture } from "./SooduFixture.sol";

/// @notice Drives the game the way many players would, in random order, and keeps its own record of what
///         should have happened: every deposit, every payout seen on the token, every stage change with who
///         caused it and when. It never decides an outcome from the game's own state.
contract HuntHandler is CommonBase, StdUtils, StdFhevmEncrypt, StdFhevmCheatsSafe, StdFhevmDecryptPublic {
    enum Action {
        Other,
        Start,
        Dig,
        Finish,
        Claim,
        RequestReveal,
        ConfirmReveal,
        Publish
    }

    uint64 internal constant CUSDT = 1_000_000;

    SoloHunt public immutable game;
    TestCusdtBlocking public immutable cusdt;
    TestUSDT public immutable usdt;
    Outfitter public immutable outfitter;
    address public immutable tokenOwner;
    address public immutable stranger;
    address public immutable funder;
    address[] internal _players;

    uint256 public currentBlock;
    uint256 public ghostDeposits;
    uint256 public ghostHuntsPaidOut;
    uint256 public strayPayouts;
    uint256 public badTransitions;
    string public firstBadTransition;
    mapping(uint256 huntId => uint256) public ghostPayouts;
    mapping(uint256 huntId => uint64) public ghostPayoutAmount;
    mapping(uint256 huntId => bool) public ghostPaid;
    mapping(uint256 huntId => uint8) public ghostTreasure;
    /// @dev Dig index plus one of the hunt's first paid hit, zero while there is none.
    mapping(uint256 huntId => uint8) public ghostFirstHit;
    mapping(uint256 huntId => SoloHunt.Stage) public lastStage;
    /// @dev Calls the game accepted, by action, so a run that never reached a stage is visible.
    mapping(Action action => uint256) public accepted;
    uint256 public deferredFinishes;
    /// @dev Finishes the game accepted for the hunt that moved no cUSDT out of the game, as the token saw it.
    mapping(uint256 huntId => uint256) public ghostDeferrals;
    uint256 public paidHits;
    uint256 public firstDigHits;
    mapping(uint256 huntId => uint8) public ghostDigs;
    /// @dev Starts the game refused with BankFull.
    uint256 public bankFullStarts;
    /// @dev Starts the game accepted while the deposits could not cover one more largest prize.
    uint256 public bankViolations;

    Action internal _action;
    uint256 internal _target;
    address internal _caller;
    bool internal _lie;

    constructor(
        SoloHunt game_,
        TestCusdtBlocking cusdt_,
        TestUSDT usdt_,
        Outfitter outfitter_,
        address tokenOwner_,
        address[] memory players_,
        address stranger_,
        address funder_
    ) {
        game = game_;
        cusdt = cusdt_;
        usdt = usdt_;
        outfitter = outfitter_;
        tokenOwner = tokenOwner_;
        _players = players_;
        stranger = stranger_;
        funder = funder_;
        currentBlock = block.number;
        ghostDeposits = game_.depositsTotal();
    }

    function outfit(uint256 playerSeed) external {
        address player = _player(playerSeed);
        _begin(Action.Other, 0, player);
        vm.prank(player);
        try outfitter.outfit() { } catch { }
        _end();
    }

    /// @dev Amounts run from zero, which is refused, to two largest prizes, so the bank's cover stays within
    ///      a few hunts and starts often meet BankFull.
    function fund(uint256 amountSeed) external {
        uint256 amount = _bound(amountSeed, 0, 2 * uint256(game.MAX_PRIZE()));
        usdt.mint(funder, amount);
        vm.prank(funder);
        usdt.approve(address(game), amount);
        _begin(Action.Other, 0, funder);
        vm.prank(funder);
        try game.fund(amount) {
            ghostDeposits += amount;
        } catch { }
        _end();
    }

    /// @dev The fee is one of 0, 4, 5 and 6 cUSDT. A hunt is paid only when exactly 5 cUSDT moved, which
    ///      needs a 5 cUSDT fee and a balance that covers it. The cover check uses the handler's own count of
    ///      accepted starts and its own deposit record, not the game's counters.
    function start(uint256 playerSeed, uint256 feeSeed) external {
        address player = _player(playerSeed);
        uint64[4] memory fees = [uint64(0), 4 * CUSDT, 5 * CUSDT, 6 * CUSDT];
        uint64 fee = fees[feeSeed % 4];
        uint64 balanceBefore = _heldBy(player);
        bool covered = (accepted[Action.Start] + 1) * game.MAX_PRIZE() <= ghostDeposits;
        (externalEuint64 amount, bytes memory proof) = encryptUint64(fee, address(cusdt), player);
        _begin(Action.Start, 0, player);
        vm.prank(player);
        try cusdt.confidentialTransferAndCall(address(game), amount, proof, "") {
            ++accepted[Action.Start];
            if (!covered) ++bankViolations;
            uint256 huntId = game.huntCount();
            _target = huntId;
            ghostPaid[huntId] = fee == game.ENTRY_FEE() && balanceBefore >= fee;
            (bytes32 treasure,,,,) = game.handlesOf(huntId);
            ghostTreasure[huntId] = plaintextOf(euint8.wrap(treasure));
        } catch (bytes memory reason) {
            if (bytes4(reason) == SoloHunt.BankFull.selector) ++bankFullStarts;
        }
        _end();
    }

    /// @dev Digs for the first player, from the seed on, who has a live hunt. One dig in three aims at the
    ///      treasure and goes to a hunt with no digs yet when there is one, so a hit on dig index 0, which
    ///      pays the largest prize, is common. With no such hunt the aimed dig hits a later index.
    function dig(uint256 playerSeed, uint8 square, uint256 aimSeed) external {
        bool aim = aimSeed % 3 == 0;
        address player;
        uint256 huntId;
        uint256 first = playerSeed % _players.length;
        for (uint256 i = 0; i < _players.length; ++i) {
            address candidate = _player(first + i);
            uint256 candidateHunt = game.liveHuntOf(candidate);
            if (candidateHunt == 0) continue;
            if (huntId == 0 || ghostDigs[candidateHunt] == 0) {
                player = candidate;
                huntId = candidateHunt;
            }
            if (!aim || ghostDigs[huntId] == 0) break;
        }
        if (huntId == 0) return;
        if (aim) square = ghostTreasure[huntId];
        uint8 digsBefore = ghostDigs[huntId];
        (externalEuint8 encrypted, bytes memory proof) = encryptUint8(square, address(game), player);
        _begin(Action.Dig, huntId, player);
        vm.prank(player);
        try game.dig(huntId, encrypted, proof) {
            ++accepted[Action.Dig];
            ghostDigs[huntId] = digsBefore + 1;
            if (ghostPaid[huntId] && ghostFirstHit[huntId] == 0 && square == ghostTreasure[huntId]) {
                ghostFirstHit[huntId] = digsBefore + 1;
                ++paidHits;
                if (digsBefore == 0) ++firstDigHits;
            }
        } catch { }
        _end();
    }

    /// @dev A stranger may try at any time; the game must refuse until the dig deadline.
    function finish(uint256 huntSeed, bool byStranger) external {
        uint256 huntId = _aim(huntSeed, SoloHunt.Stage.Live, false);
        if (huntId == 0) return;
        (address player,,,,,,,) = game.huntOf(huntId);
        address caller = byStranger ? stranger : player;
        _begin(Action.Finish, huntId, caller);
        bool finished;
        vm.prank(caller);
        try game.finish(huntId) {
            finished = true;
            ++accepted[Action.Finish];
            (,,,,, bool payoutPending,,) = game.huntOf(huntId);
            if (payoutPending) ++deferredFinishes;
        } catch { }
        uint256 payoutsBefore = ghostPayouts[huntId];
        _end();
        if (finished && ghostPayouts[huntId] == payoutsBefore) ++ghostDeferrals[huntId];
    }

    function claimPayout(uint256 huntSeed) external {
        uint256 huntId = _aim(huntSeed, SoloHunt.Stage.None, true);
        if (huntId == 0) return;
        _begin(Action.Claim, huntId, stranger);
        vm.prank(stranger);
        try game.claimPayout(huntId) {
            ++accepted[Action.Claim];
        } catch { }
        _end();
    }

    function requestReveal(uint256 huntSeed) external {
        uint256 huntId = _aim(huntSeed, SoloHunt.Stage.Finished, false);
        if (huntId == 0) return;
        _begin(Action.RequestReveal, huntId, stranger);
        vm.prank(stranger);
        try game.requestReveal(huntId) {
            ++accepted[Action.RequestReveal];
        } catch { }
        _end();
    }

    /// @dev With `lie` set the caller swaps the proven square for another one, which must be refused.
    function confirmReveal(uint256 huntSeed, bool lie) external {
        uint256 huntId = _aim(huntSeed, SoloHunt.Stage.RevealRequested, false);
        if (huntId == 0) return;
        (, SoloHunt.Stage stage,,,,,,) = game.huntOf(huntId);
        uint8 square;
        bytes memory proof;
        if (stage == SoloHunt.Stage.RevealRequested || stage == SoloHunt.Stage.Revealed) {
            (bytes32 treasure,,,,) = game.handlesOf(huntId);
            (square, proof) = decryptPublicWithSignatures(euint8.wrap(treasure));
            if (lie) square ^= 1;
        }
        _begin(Action.ConfirmReveal, huntId, stranger);
        _lie = lie;
        vm.prank(stranger);
        try game.confirmReveal(huntId, square, proof) {
            ++accepted[Action.ConfirmReveal];
        } catch { }
        _end();
    }

    function publish(uint256 huntSeed, bool byStranger) external {
        uint256 huntId = _aim(huntSeed, SoloHunt.Stage.Revealed, false);
        if (huntId == 0) return;
        (address player,,,,,,,) = game.huntOf(huntId);
        address caller = byStranger ? stranger : player;
        _begin(Action.Publish, huntId, caller);
        vm.prank(caller);
        try game.publish(huntId) {
            ++accepted[Action.Publish];
        } catch { }
        _end();
    }

    /// @notice What the game accepted in this run, in the order `InvariantTest.afterInvariant` names them.
    function counts() external view returns (uint256[12] memory) {
        return [
            accepted[Action.Start],
            bankFullStarts,
            accepted[Action.Dig],
            paidHits,
            firstDigHits,
            accepted[Action.Finish],
            deferredFinishes,
            accepted[Action.Claim],
            ghostHuntsPaidOut,
            accepted[Action.RequestReveal],
            accepted[Action.ConfirmReveal],
            accepted[Action.Publish]
        ];
    }

    /// @dev Up to 120 blocks, so the 50-block dig window and the 96-block reveal delay both pass often.
    function roll(uint256 blocksSeed) external {
        currentBlock += _bound(blocksSeed, 1, 120);
        vm.roll(currentBlock);
    }

    /// @dev Blocking a player makes cUSDT refuse every transfer to them, which is what defers a payout.
    ///      Unblocking clears every player, so a deferred payout soon becomes claimable.
    function setBlocked(uint256 playerSeed, bool isBlocked) external {
        if (isBlocked) {
            vm.prank(tokenOwner);
            cusdt.setBlocked(_player(playerSeed), true);
            return;
        }
        for (uint256 i = 0; i < _players.length; ++i) {
            vm.prank(tokenOwner);
            cusdt.setBlocked(_players[i], false);
        }
    }

    /// @notice The payout a hunt should get: the prize for the dig index of its first paid hit, else zero.
    function expectedWinnings(uint256 huntId) external view returns (uint64) {
        uint8 firstHit = ghostFirstHit[huntId];
        if (!ghostPaid[huntId] || firstHit == 0) return 0;
        return game.prizeForDig(firstHit - 1);
    }

    function _begin(Action action, uint256 huntId, address caller) internal {
        vm.roll(currentBlock);
        _action = action;
        _target = huntId;
        _caller = caller;
        _lie = false;
        vm.recordLogs();
    }

    function _end() internal {
        _countPayouts(vm.getRecordedLogs());
        _auditStages();
    }

    /// @dev A payout is what the token actually did: a ConfidentialTransfer out of the game. The only other
    ///      transfer out of the game is the refund inside a start, at most one per start.
    function _countPayouts(Vm.Log[] memory logs) internal {
        uint256 outgoing;
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory log = logs[i];
            if (log.emitter != address(cusdt) || log.topics.length != 4) continue;
            if (log.topics[0] != IERC7984.ConfidentialTransfer.selector) continue;
            if (address(uint160(uint256(log.topics[1]))) != address(game)) continue;
            ++outgoing;
            if (_action == Action.Start) continue;
            if (_action != Action.Finish && _action != Action.Claim) {
                ++strayPayouts;
                continue;
            }
            (address player,,,,,,,) = game.huntOf(_target);
            if (address(uint160(uint256(log.topics[2]))) != player) ++strayPayouts;
            if (++ghostPayouts[_target] == 1) ++ghostHuntsPaidOut;
            ghostPayoutAmount[_target] = plaintextOf(euint64.wrap(log.topics[3]));
        }
        if (_action == Action.Start && outgoing > 1) ++strayPayouts;
    }

    /// @dev Looks at every hunt, not only the target, so a call that moves another hunt's stage is caught.
    function _auditStages() internal {
        uint256 count = game.huntCount();
        for (uint256 huntId = 1; huntId <= count; ++huntId) {
            (address player, SoloHunt.Stage stage,, uint64 startBlock, uint64 finishBlock,,,) = game.huntOf(huntId);
            SoloHunt.Stage before = lastStage[huntId];
            if (stage == before) continue;
            if (!_allowed(huntId, before, stage, player, startBlock, finishBlock)) {
                if (badTransitions == 0) {
                    firstBadTransition = string.concat(
                        "hunt ",
                        vm.toString(huntId),
                        ": stage ",
                        vm.toString(uint256(before)),
                        " to ",
                        vm.toString(uint256(stage)),
                        " on action ",
                        vm.toString(uint256(_action)),
                        " at block ",
                        vm.toString(block.number)
                    );
                }
                ++badTransitions;
            }
            lastStage[huntId] = stage;
        }
    }

    /// @dev The transition table of C4.2, plus the creation of a hunt by start.
    function _allowed(
        uint256 huntId,
        SoloHunt.Stage before,
        SoloHunt.Stage stage,
        address player,
        uint64 startBlock,
        uint64 finishBlock
    ) internal view returns (bool) {
        if (huntId != _target) return false;
        if (before == SoloHunt.Stage.None && stage == SoloHunt.Stage.Live) return _action == Action.Start;
        if (before == SoloHunt.Stage.Live && stage == SoloHunt.Stage.Finished) {
            return _action == Action.Finish && (_caller == player || block.number >= startBlock + game.digWindow());
        }
        if (before == SoloHunt.Stage.Finished && stage == SoloHunt.Stage.RevealRequested) {
            return _action == Action.RequestReveal && block.number >= finishBlock + game.revealDelay();
        }
        if (before == SoloHunt.Stage.RevealRequested && stage == SoloHunt.Stage.Revealed) {
            return _action == Action.ConfirmReveal && !_lie;
        }
        return false;
    }

    function _player(uint256 seed) internal view returns (address) {
        return _players[seed % _players.length];
    }

    /// @dev Half the time any hunt; half the time the first hunt, from a seeded start, in the `wanted` stage
    ///      (or with a payout waiting, when `wantPending`). Calls that should succeed are then common, and
    ///      calls that must be refused still happen.
    function _aim(uint256 seed, SoloHunt.Stage wanted, bool wantPending) internal view returns (uint256) {
        uint256 count = game.huntCount();
        if (count == 0) return 0;
        uint256 any = _bound(seed >> 1, 1, count);
        if (seed % 2 == 0) return any;
        for (uint256 i = 0; i < count; ++i) {
            uint256 huntId = (any - 1 + i) % count + 1;
            (, SoloHunt.Stage stage,,,, bool payoutPending,,) = game.huntOf(huntId);
            if (wantPending ? payoutPending : stage == wanted) return huntId;
        }
        return any;
    }

    function _heldBy(address account) internal returns (uint64) {
        euint64 balance = cusdt.confidentialBalanceOf(account);
        if (euint64.unwrap(balance) == bytes32(0)) return 0;
        return plaintextOf(balance);
    }
}

/// @notice Random play over many players [C3.1, C3.3, C3.4, C4.2, C3.2], checked after every call.
contract InvariantTest is SooduFixture {
    HuntHandler internal handler;

    function setUp() public override {
        super.setUp();
        // Fifty calls in one block can pass the per-block compute cap; the caps are tested elsewhere.
        disableHCULimits();
        TestCusdtBlocking token = _deployLocal();

        address funder = makeAddr("funder");
        address[] memory players = new address[](4);
        for (uint256 i = 0; i < players.length; ++i) {
            players[i] = makeAddr(string.concat("player", vm.toString(i)));
            vm.prank(players[i]);
            outfitter.outfit();
        }
        // Cover for exactly three hunts, so a run reaches the edge of the bank instead of never nearing it.
        uint256 cover = 3 * uint256(game.MAX_PRIZE());
        usdt.mint(funder, cover);
        vm.prank(funder);
        usdt.approve(address(game), cover);
        vm.prank(funder);
        game.fund(cover);

        handler = new HuntHandler(
            game, token, TestUSDT(address(usdt)), outfitter, address(this), players, makeAddr("stranger"), funder
        );

        bytes4[] memory selectors = new bytes4[](11);
        selectors[0] = HuntHandler.outfit.selector;
        selectors[1] = HuntHandler.fund.selector;
        selectors[2] = HuntHandler.start.selector;
        selectors[3] = HuntHandler.dig.selector;
        selectors[4] = HuntHandler.finish.selector;
        selectors[5] = HuntHandler.claimPayout.selector;
        selectors[6] = HuntHandler.requestReveal.selector;
        selectors[7] = HuntHandler.confirmReveal.selector;
        selectors[8] = HuntHandler.publish.selector;
        selectors[9] = HuntHandler.roll.selector;
        selectors[10] = HuntHandler.setBlocked.selector;
        targetSelector(FuzzSelector({ addr: address(handler), selectors: selectors }));
        targetContract(address(handler));
    }

    /// @dev One invariant function holds all four checks, so every call of every run is checked against all
    ///      of them in a single campaign.
    function invariant_bankPaymentsStagesDeposits() public {
        uint256 hunts = game.huntCount();

        uint256 held = uint256(_heldBy(address(game)));
        uint256 unpaidHunts = hunts - handler.ghostHuntsPaidOut();
        assertGe(held, unpaidHunts * game.MAX_PRIZE(), "I1: the bank holds less than the largest prize for every hunt not yet paid out");
        assertEq(handler.bankViolations(), 0, "I1: a hunt started while the deposits could not cover one more largest prize");

        assertEq(handler.strayPayouts(), 0, "I2: cUSDT left the game outside a finish or a claim, or to a stranger");
        for (uint256 huntId = 1; huntId <= hunts; ++huntId) {
            uint256 payouts = handler.ghostPayouts(huntId);
            assertLe(payouts, 1, "I2: a hunt was paid more than once");
            if (payouts == 1) {
                assertEq(
                    handler.ghostPayoutAmount(huntId),
                    handler.expectedWinnings(huntId),
                    "I2: a payout was not the prize for the first paid hit, or zero without one"
                );
            }
            (, SoloHunt.Stage stage,,,, bool payoutPending,,) = game.huntOf(huntId);
            if (payoutPending) {
                assertGe(uint256(stage), uint256(SoloHunt.Stage.Finished), "I2: a payout is pending on a hunt that never finished");
                assertEq(handler.ghostDeferrals(huntId), 1, "I2: a payout is pending on a hunt the token did not see deferred exactly once");
            }
            uint256 owed = uint256(stage) >= uint256(SoloHunt.Stage.Finished) ? 1 : 0;
            assertEq(payouts + (payoutPending ? 1 : 0), owed, "I2: a finished hunt was neither paid nor left pending, or a live one was paid");
        }

        assertEq(handler.badTransitions(), 0, handler.firstBadTransition());

        assertEq(game.depositsTotal(), handler.ghostDeposits(), "I4: depositsTotal is not the sum of the deposits");
    }

    /// @dev Adds this run's accepted calls to totals kept in the process environment, which outlives the
    ///      state reset between runs, and prints the totals so far. Forge prints the last run's line from
    ///      `-vv` up, which is then the total for the whole campaign.
    function afterInvariant() public {
        string[12] memory names = [
            "starts",
            "bank-full starts",
            "digs",
            "paid hits",
            "first-dig hits",
            "finishes",
            "deferred finishes",
            "claims",
            "hunts paid out",
            "reveal requests",
            "reveals",
            "publishes"
        ];
        uint256[12] memory counts = handler.counts();
        uint256 runs = vm.envOr("SOODU_INVARIANT_RUNS", uint256(0)) + 1;
        vm.setEnv("SOODU_INVARIANT_RUNS", vm.toString(runs));
        string memory line = string.concat("campaign totals after ", vm.toString(runs), " runs:");
        for (uint256 i = 0; i < names.length; ++i) {
            string memory key = string.concat("SOODU_INVARIANT_", vm.toString(i));
            uint256 total = vm.envOr(key, uint256(0)) + counts[i];
            vm.setEnv(key, vm.toString(total));
            line = string.concat(line, " ", names[i], " ", vm.toString(total), i + 1 < names.length ? "," : "");
        }
        console.log(line);
    }

    /// @dev Proves each handler action really moves the game, so a passing campaign is not an empty one: a
    ///      paid hit on dig 1, a stranger refused before the deadline, a payout deferred by a block and then
    ///      claimed once, a lying reveal refused, a stranger refused at publish, a fourth hunt refused with
    ///      BankFull until a deposit makes room, and every check still holding.
    function test_handlerActionsReachEveryStage() public {
        handler.start(0, 2);
        assertEq(game.huntCount(), 1, "the paid start opened no hunt");
        handler.dig(0, 0, 0);
        assertEq(handler.paidHits(), 1, "the aimed dig did not hit");

        handler.finish(1, true);
        (, SoloHunt.Stage stage,,,,,,) = game.huntOf(1);
        assertEq(uint256(stage), uint256(SoloHunt.Stage.Live), "a stranger finished before the deadline");

        handler.setBlocked(0, true);
        handler.finish(1, false);
        assertEq(handler.deferredFinishes(), 1, "a blocked player's payout was not deferred");
        assertEq(handler.ghostPayouts(1), 0, "a deferred payout moved money");
        handler.setBlocked(0, false);
        handler.claimPayout(1);
        handler.claimPayout(1);
        assertEq(handler.ghostPayouts(1), 1, "the claim did not pay exactly once");
        assertEq(handler.ghostPayoutAmount(1), game.prizeForDig(0), "the claim did not pay the dig 1 prize");

        handler.roll(120);
        handler.requestReveal(1);
        handler.confirmReveal(1, true);
        (, stage,,,,,,) = game.huntOf(1);
        assertEq(uint256(stage), uint256(SoloHunt.Stage.RevealRequested), "a lying reveal was accepted");
        handler.confirmReveal(1, false);
        (, stage,,,,,,) = game.huntOf(1);
        assertEq(uint256(stage), uint256(SoloHunt.Stage.Revealed), "the honest reveal was refused");

        handler.publish(1, true);
        handler.publish(1, false);
        (,,,,,, bool published,) = game.huntOf(1);
        assertTrue(published, "the player could not publish");
        assertEq(handler.accepted(HuntHandler.Action.Publish), 1, "the stranger's publish was accepted");

        handler.start(1, 2);
        handler.start(2, 2);
        handler.start(3, 2);
        assertEq(game.huntCount(), 3, "the bank's three hunts of cover did not all start");
        assertEq(handler.bankFullStarts(), 1, "a fourth hunt was not refused with BankFull");
        handler.fund(2 * uint256(game.MAX_PRIZE()));
        handler.start(3, 2);
        assertEq(game.huntCount(), 4, "a new deposit did not make room for another hunt");
        invariant_bankPaymentsStagesDeposits();
    }
}
