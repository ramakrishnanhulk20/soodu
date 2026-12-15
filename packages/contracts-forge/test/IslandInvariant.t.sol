// Does NOT cover: Zama's real cUSDT or Sepolia, rescue, operator or contract-wallet players, compute limits (lifted here), who may open which handle, more than one transaction per block, or the gas and compute budgets of the settle.
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { CommonBase } from "forge-std/Base.sol";
import { console } from "forge-std/console.sol";
import { StdUtils } from "forge-std/StdUtils.sol";
import { Vm } from "forge-std/Vm.sol";
import { StdFhevmCheatsSafe } from "@fhevm/forge/StdFhevmCheats.sol";
import { StdFhevmDecryptPublic } from "@fhevm/forge/StdFhevmDecryptPublic.sol";
import { StdFhevmEncrypt } from "@fhevm/forge/StdFhevmEncrypt.sol";
import { euint8, euint32, euint64, externalEuint8, externalEuint64 } from "encrypted-types/EncryptedTypes.sol";
import { IERC7984 } from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import { SooduClue } from "soodu/lib/Clue.sol";
import { SharedIsland } from "soodu/SharedIsland.sol";
import { TestCusdtBlocking } from "soodu/test/TestCusdtBlocking.sol";
import { TestUSDT } from "soodu/test/TestUSDT.sol";
import { IslandFixture } from "./IslandFixture.sol";

/// @notice Drives the island the way many players would, in random order, and keeps its own record of what
///         should have happened: every counted fee, every pot, the first counted hit of every round, every
///         payout seen on the token, every stage. It reads a round's treasure once, when the round opens,
///         to know which digs hit. It never decides an outcome from the island's own bookkeeping.
contract IslandHandler is CommonBase, StdUtils, StdFhevmEncrypt, StdFhevmCheatsSafe, StdFhevmDecryptPublic {
    uint64 internal constant CUSDT = 1_000_000;
    uint64 internal constant ENTRY_FEE = 5_000_000;
    uint64 internal constant POT_SHARE = 4_500_000;
    uint64 internal constant NEXT_SHARE = 500_000;
    uint8 internal constant UNCOUNTED_CLUE = 7;
    uint64 internal constant REVEAL_DELAY = 96;

    SharedIsland public immutable island;
    TestCusdtBlocking public immutable cusdt;
    TestUSDT public immutable usdt;
    address public immutable tokenOwner;
    address public immutable islandOwner;
    address public immutable stranger;
    address public immutable funder;
    address[] internal _players;

    uint256 public currentBlock;
    uint256 public ghostRounds;
    uint256 public ghostOpenRound;
    uint32 public ghostBooks;
    bool public ghostPaused;
    uint256 public ghostNextPot;
    mapping(uint256 roundId => uint8) public ghostTreasure;
    mapping(uint256 roundId => uint256) public ghostPot;
    /// @dev The first counted book whose dig hit, zero while there is none.
    mapping(uint256 roundId => uint32) public ghostWinner;
    mapping(uint256 roundId => SharedIsland.Stage) public ghostStage;
    mapping(uint256 roundId => uint256) public ghostSettleBlock;
    mapping(uint256 roundId => bool) public ghostPending;
    mapping(uint256 roundId => uint256) public ghostPayouts;
    mapping(uint256 roundId => uint32) public ghostLastDigBook;
    mapping(uint32 bookId => address) public ghostPlayer;
    mapping(uint32 bookId => uint256) public ghostBookRound;
    mapping(uint32 bookId => bool) public ghostCounted;
    mapping(uint32 bookId => uint8) public ghostDigs;
    mapping(uint32 bookId => bool) public ghostPublished;
    /// @dev What the marker should read after each dig of a book: the round's winner at that moment.
    mapping(uint32 bookId => uint32[6]) internal _ghostMarkerAt;
    mapping(address player => uint32) public ghostLatestBook;
    mapping(address player => bool) public ghostBlocked;

    uint256 public violations;
    string public firstViolation;
    uint256 public countedBooks;
    uint256 public lateRefunds;
    uint256 public digsMade;
    uint256 public wins;
    uint256 public settles;
    uint256 public deferredSettles;
    uint256 public claims;
    uint256 public sponsors;
    uint256 public revealRequests;
    uint256 public reveals;
    uint256 public publishes;

    constructor(
        SharedIsland island_,
        TestCusdtBlocking cusdt_,
        TestUSDT usdt_,
        address tokenOwner_,
        address islandOwner_,
        address[] memory players_,
        address stranger_,
        address funder_
    ) {
        island = island_;
        cusdt = cusdt_;
        usdt = usdt_;
        tokenOwner = tokenOwner_;
        islandOwner = islandOwner_;
        _players = players_;
        stranger = stranger_;
        funder = funder_;
        currentBlock = block.number;
        _ghostOpen();
    }

    function enter(uint256 playerSeed, uint64 feeSeed) external {
        address player = _player(playerSeed);
        uint64 fee = _fee(feeSeed);
        (externalEuint64 amount, bytes memory proof) = encryptUint64(fee, address(cusdt), player);
        // The token's refund leg goes to the player, so a blocked player cannot enter at all.
        bool expectOk = ghostOpenRound != 0 && !ghostPaused && !ghostBlocked[player];

        _begin();
        vm.prank(player);
        bool ok;
        try cusdt.confidentialTransferAndCall(address(island), amount, proof, "") {
            ok = true;
        } catch { }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (ok != expectOk) _flag("an entry was accepted or refused against the rules");
        if (!ok) return;

        uint32 bookId = ++ghostBooks;
        bool counted = fee == ENTRY_FEE && ghostWinner[ghostOpenRound] == 0;
        if (fee == ENTRY_FEE && !counted) ++lateRefunds;
        ghostPlayer[bookId] = player;
        ghostBookRound[bookId] = ghostOpenRound;
        ghostCounted[bookId] = counted;
        ghostLatestBook[player] = bookId;
        if (counted) {
            ++countedBooks;
            ghostPot[ghostOpenRound] += POT_SHARE;
            ghostNextPot += NEXT_SHARE;
        }
        // The only cUSDT that leaves the island in an entry is the refund: nothing for a counted book, the
        // whole amount for any other.
        (uint256 outgoing, address to, uint64 moved) = _outgoing(logs);
        if (outgoing != 1 || to != player || moved != (counted ? 0 : fee)) _flag("an entry's refund was wrong");
    }

    function dig(uint256 playerSeed, uint256 bookSeed, uint8 square, uint8 aim) external {
        address player = _player(playerSeed);
        uint32 bookId = _aimBook(bookSeed, player);
        uint256 roundId = ghostBookRound[bookId];
        if (aim % 3 == 0 && roundId != 0) square = ghostTreasure[roundId];
        (externalEuint8 encrypted, bytes memory proof) = encryptUint8(square, address(island), player);
        bool expectOk = bookId != 0 && ghostPlayer[bookId] == player && ghostStage[roundId] == SharedIsland.Stage.Open
            && ghostDigs[bookId] < 6;

        _begin();
        vm.prank(player);
        bool ok;
        try island.dig(bookId, encrypted, proof) {
            ok = true;
        } catch { }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (ok != expectOk) _flag("a dig was accepted or refused against the rules");
        if (!ok) return;
        _afterDig(logs, bookId, roundId, square);
    }

    function settle(uint256 bookSeed, uint8 digSeed, bool lie) external {
        uint32 bookId = bookSeed % 2 == 0 ? ghostLastDigBook[ghostOpenRound] : uint32(_bound(bookSeed >> 1, 0, uint256(ghostBooks) + 1));
        uint8 digs = ghostDigs[bookId];
        uint8 index = bookSeed % 2 == 0 && digs > 0 ? digs - 1 : digSeed % 7;
        uint256 roundId = ghostBookRound[bookId];
        uint32 value;
        bytes memory proof;
        if (index < digs) {
            (,,, bytes32[6] memory markers) = island.bookHandlesOf(bookId);
            (value, proof) = decryptPublicWithSignatures(euint32.wrap(markers[index]));
            if (value != _ghostMarkerAt[bookId][index]) _flag("a stored marker does not read the first counted hit");
        }
        if (lie) ++value;
        bool expectOk = bookId != 0 && ghostPlayer[bookId] != address(0) && ghostStage[roundId] == SharedIsland.Stage.Open
            && index < digs && value != 0 && !lie;

        _begin();
        vm.prank(stranger);
        bool ok;
        try island.settle(bookId, index, value, proof) {
            ok = true;
        } catch { }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (ok != expectOk) _flag("a settle was accepted or refused against the rules");
        if (!ok) return;
        _afterSettle(logs, roundId, value);
    }

    function claimPayout(uint256 roundSeed, bool unblockFirst) external {
        uint256 roundId = _aimRound(roundSeed, true, SharedIsland.Stage.None);
        address winner = ghostPlayer[ghostWinner[roundId]];
        // Half the claims come right after the token lets the winner be paid again, which is what a waiting
        // pot is for. Left to chance, the unblock and the claim met about once in 25,000 calls.
        if (unblockFirst && ghostPending[roundId] && ghostBlocked[winner]) {
            vm.prank(tokenOwner);
            cusdt.setBlocked(winner, false);
            ghostBlocked[winner] = false;
        }
        bool expectOk = ghostPending[roundId] && !ghostBlocked[winner];

        _begin();
        vm.prank(stranger);
        bool ok;
        try island.claimPayout(roundId) {
            ok = true;
        } catch { }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (ok != expectOk) _flag("a claim was accepted or refused against the rules");
        if (!ok) return;
        ++claims;
        ghostPending[roundId] = false;
        (uint256 outgoing, address to, uint64 moved) = _outgoing(logs);
        if (outgoing != 1 || to != winner || moved != ghostPot[roundId]) _flag("a claim paid the wrong account or amount");
        ++ghostPayouts[roundId];
    }

    function openRound() external {
        bool expectOk = ghostOpenRound == 0 && !ghostPaused;
        _begin();
        vm.prank(stranger);
        bool ok;
        try island.openRound() {
            ok = true;
        } catch { }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (ok != expectOk) _flag("openRound was accepted or refused against the rules");
        if (!ok) return;
        _ghostOpen();
        (uint256 outgoing,,) = _outgoing(logs);
        if (outgoing != 0) _flag("opening a round moved cUSDT out of the island");
    }

    function sponsor(uint256 amountSeed) external {
        uint256 amount = _bound(amountSeed, 0, 30 * uint256(CUSDT));
        usdt.mint(funder, amount);
        vm.prank(funder);
        usdt.approve(address(island), amount);
        bool expectOk = amount > 0 && ghostOpenRound != 0;

        _begin();
        vm.prank(funder);
        bool ok;
        try island.sponsor(amount) {
            ok = true;
        } catch { }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (ok != expectOk) _flag("a sponsor deposit was accepted or refused against the rules");
        if (!ok) return;
        ++sponsors;
        ghostPot[ghostOpenRound] += amount;
        (uint256 outgoing,,) = _outgoing(logs);
        if (outgoing != 0) _flag("a sponsor deposit moved cUSDT out of the island");
    }

    function requestReveal(uint256 roundSeed) external {
        uint256 roundId = _aimRound(roundSeed, false, SharedIsland.Stage.Won);
        bool expectOk = ghostStage[roundId] == SharedIsland.Stage.Won && currentBlock >= ghostSettleBlock[roundId] + REVEAL_DELAY;
        _begin();
        vm.prank(stranger);
        bool ok;
        try island.requestReveal(roundId) {
            ok = true;
        } catch { }
        vm.getRecordedLogs();
        if (ok != expectOk) _flag("a reveal request was accepted or refused against the rules");
        if (!ok) return;
        ++revealRequests;
        ghostStage[roundId] = SharedIsland.Stage.RevealRequested;
    }

    function confirmReveal(uint256 roundSeed, bool lie) external {
        uint256 roundId = _aimRound(roundSeed, false, SharedIsland.Stage.RevealRequested);
        uint8 square;
        bytes memory proof;
        SharedIsland.Stage stage = ghostStage[roundId];
        if (stage == SharedIsland.Stage.RevealRequested || stage == SharedIsland.Stage.Revealed) {
            (bytes32 treasure,,) = island.roundHandlesOf(roundId);
            (square, proof) = decryptPublicWithSignatures(euint8.wrap(treasure));
            if (square != ghostTreasure[roundId]) _flag("the revealed treasure is not the one drawn at open");
        }
        if (lie) square = square ^ 0x01;
        bool expectOk = stage == SharedIsland.Stage.RevealRequested && !lie;

        _begin();
        vm.prank(stranger);
        bool ok;
        try island.confirmReveal(roundId, square, proof) {
            ok = true;
        } catch { }
        vm.getRecordedLogs();
        if (ok != expectOk) _flag("a reveal was accepted or refused against the rules");
        if (!ok) return;
        ++reveals;
        ghostStage[roundId] = SharedIsland.Stage.Revealed;
    }

    function publish(uint256 playerSeed, uint256 bookSeed) external {
        address player = _player(playerSeed);
        uint32 bookId = bookSeed % 2 == 0 ? _oldBookOf(player, bookSeed >> 1) : uint32(_bound(bookSeed >> 1, 0, uint256(ghostBooks) + 1));
        SharedIsland.Stage stage = ghostStage[ghostBookRound[bookId]];
        bool expectOk = bookId != 0 && ghostPlayer[bookId] == player
            && (stage == SharedIsland.Stage.RevealRequested || stage == SharedIsland.Stage.Revealed) && !ghostPublished[bookId];

        _begin();
        vm.prank(player);
        bool ok;
        try island.publish(bookId) {
            ok = true;
        } catch { }
        vm.getRecordedLogs();
        if (ok != expectOk) _flag("a publish was accepted or refused against the rules");
        if (!ok) return;
        ++publishes;
        ghostPublished[bookId] = true;
    }

    function roll(uint256 blocks) external {
        currentBlock += _bound(blocks, 1, 120);
        vm.roll(currentBlock);
    }

    function setBlocked(uint256 playerSeed, bool blocked) external {
        address player = _player(playerSeed);
        vm.prank(tokenOwner);
        cusdt.setBlocked(player, blocked);
        ghostBlocked[player] = blocked;
    }

    function setPaused(bool paused) external {
        if (paused == ghostPaused) return;
        vm.prank(islandOwner);
        if (paused) island.pause();
        else island.unpause();
        ghostPaused = paused;
    }

    /// @notice What the island accepted in this run, in the order `IslandInvariantTest.afterInvariant` names them.
    function counts() external view returns (uint256[12] memory) {
        return [
            ghostRounds,
            uint256(ghostBooks),
            countedBooks,
            lateRefunds,
            digsMade,
            wins,
            settles,
            deferredSettles,
            claims,
            sponsors,
            reveals,
            publishes
        ];
    }

    function markerAt(uint32 bookId, uint8 index) external view returns (uint32) {
        return _ghostMarkerAt[bookId][index];
    }

    function _afterDig(Vm.Log[] memory logs, uint32 bookId, uint256 roundId, uint8 square) internal {
        ++digsMade;
        uint8 index = ghostDigs[bookId]++;
        ghostLastDigBook[roundId] = bookId;
        uint8 treasure = ghostTreasure[roundId];
        if (ghostCounted[bookId] && ghostWinner[roundId] == 0 && square == treasure) {
            ghostWinner[roundId] = bookId;
            ++wins;
        }
        _ghostMarkerAt[bookId][index] = ghostWinner[roundId];

        (bool found, uint8 loggedIndex, bytes32 clue, bytes32 marker) = _dug(logs, roundId, bookId);
        if (!found || loggedIndex != index) {
            _flag("a dig emitted no Dug event for its book and index");
            return;
        }
        uint8 expectedClue = ghostCounted[bookId] ? SooduClue.plain(treasure, square) : UNCOUNTED_CLUE;
        if (plaintextOf(euint8.wrap(clue)) != expectedClue) _flag("a dig's clue is not the rule for its book");
        if (decryptPublic(euint32.wrap(marker)) != ghostWinner[roundId]) _flag("the marker is not the first counted hit");
        (, bytes32 current,) = island.roundHandlesOf(roundId);
        if (current != marker) _flag("the round's marker is not the one this dig stored");
        (uint256 outgoing,,) = _outgoing(logs);
        if (outgoing != 0) _flag("a dig moved cUSDT out of the island");
    }

    function _afterSettle(Vm.Log[] memory logs, uint256 roundId, uint32 value) internal {
        ++settles;
        if (value != ghostWinner[roundId]) _flag("a settle went through for a book that did not win");
        address winner = ghostPlayer[ghostWinner[roundId]];
        ghostStage[roundId] = SharedIsland.Stage.Won;
        ghostSettleBlock[roundId] = currentBlock;
        ghostOpenRound = 0;

        (uint256 outgoing, address to, uint64 moved) = _outgoing(logs);
        if (ghostBlocked[winner]) {
            ++deferredSettles;
            ghostPending[roundId] = true;
            if (outgoing != 0) _flag("a settle for a blocked winner still moved cUSDT");
        } else {
            if (outgoing != 1 || to != winner || moved != ghostPot[roundId]) _flag("a settle paid the wrong account or amount");
            ++ghostPayouts[roundId];
        }
        if (!ghostPaused) _ghostOpen();
    }

    function _ghostOpen() internal {
        uint256 roundId = ++ghostRounds;
        ghostOpenRound = roundId;
        ghostStage[roundId] = SharedIsland.Stage.Open;
        ghostPot[roundId] = ghostNextPot;
        ghostNextPot = 0;
        (bytes32 treasure,,) = island.roundHandlesOf(roundId);
        ghostTreasure[roundId] = plaintextOf(euint8.wrap(treasure));
    }

    function _begin() internal {
        vm.roll(currentBlock);
        vm.recordLogs();
    }

    function _flag(string memory what) internal {
        if (++violations == 1) firstViolation = what;
    }

    /// @dev What the token actually did: every ConfidentialTransfer out of the island in these logs, with
    ///      the receiver and the clear amount of the last one.
    function _outgoing(Vm.Log[] memory logs) internal returns (uint256 count, address to, uint64 moved) {
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory log = logs[i];
            if (log.emitter != address(cusdt) || log.topics.length != 4) continue;
            if (log.topics[0] != IERC7984.ConfidentialTransfer.selector) continue;
            if (address(uint160(uint256(log.topics[1]))) != address(island)) continue;
            ++count;
            to = address(uint160(uint256(log.topics[2])));
            moved = plaintextOf(euint64.wrap(log.topics[3]));
        }
    }

    function _dug(Vm.Log[] memory logs, uint256 roundId, uint32 bookId)
        internal
        view
        returns (bool found, uint8 index, bytes32 clue, bytes32 marker)
    {
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory log = logs[i];
            if (log.emitter != address(island) || log.topics.length != 3) continue;
            if (log.topics[0] != SharedIsland.Dug.selector) continue;
            if (uint256(log.topics[1]) != roundId || uint256(log.topics[2]) != bookId) continue;
            (index, clue, marker) = abi.decode(log.data, (uint8, bytes32, bytes32));
            return (true, index, clue, marker);
        }
    }

    function _player(uint256 seed) internal view returns (address) {
        return _players[seed % _players.length];
    }

    /// @dev Half the time the player's newest book, so digs that should succeed are common; otherwise any
    ///      id, the next unused one included, so digs that must be refused still happen.
    function _aimBook(uint256 seed, address player) internal view returns (uint32) {
        if (seed % 2 == 0 && ghostLatestBook[player] != 0) return ghostLatestBook[player];
        return uint32(_bound(seed >> 1, 0, uint256(ghostBooks) + 1));
    }

    /// @dev One of the player's books of a round that is no longer open, when there is one.
    function _oldBookOf(address player, uint256 seed) internal view returns (uint32) {
        uint32 count = ghostBooks;
        if (count == 0) return 0;
        uint32 start = uint32(_bound(seed, 1, count));
        for (uint32 i = 0; i < count; ++i) {
            uint32 bookId = (start - 1 + i) % count + 1;
            if (ghostPlayer[bookId] == player && ghostStage[ghostBookRound[bookId]] != SharedIsland.Stage.Open) return bookId;
        }
        return start;
    }

    /// @dev Half the time any round; half the time the first round, from a seeded start, in the `wanted`
    ///      stage (or with a pot waiting, when `wantPending`).
    function _aimRound(uint256 seed, bool wantPending, SharedIsland.Stage wanted) internal view returns (uint256) {
        uint256 count = ghostRounds;
        uint256 any = _bound(seed >> 1, 0, count + 1);
        if (seed % 2 == 0 || count == 0) return any;
        for (uint256 i = 0; i < count; ++i) {
            uint256 roundId = (any + i) % count + 1;
            if (wantPending ? ghostPending[roundId] : ghostStage[roundId] == wanted) return roundId;
        }
        return any;
    }

    /// @dev Six seeds in seven pick 0, 4, 5 or 6 cUSDT, weighted to the exact fee; the seventh any amount up to 20.
    function _fee(uint64 seed) internal pure returns (uint64) {
        uint64[6] memory common = [uint64(0), 4 * CUSDT, 5 * CUSDT, 5 * CUSDT, 5 * CUSDT, 6 * CUSDT];
        if (seed % 7 < 6) return common[seed % 7];
        return uint64(_bound(seed, 0, 20 * CUSDT));
    }
}

/// @notice Random play over many players and many rounds [I1.2, I1.3, I2.1 to I2.3, I3.1 to I3.4, I4.1, I4.2],
///         checked after every call.
contract IslandInvariantTest is IslandFixture {
    IslandHandler internal handler;

    function setUp() public override {
        super.setUp();
        // A hundred calls in one block can pass the per-block compute cap; the caps are tested elsewhere.
        disableHCULimits();
        TestCusdtBlocking token = _deployIsland();

        address[] memory players = new address[](4);
        for (uint256 i = 0; i < players.length; ++i) {
            players[i] = makeAddr(string.concat("player", vm.toString(i)));
            _outfit(players[i], 100_000 * uint256(CUSDT));
        }
        handler = new IslandHandler(
            island, token, TestUSDT(address(usdt)), address(this), owner, players, makeAddr("stranger"), makeAddr("funder")
        );

        bytes4[] memory selectors = new bytes4[](18);
        selectors[0] = IslandHandler.enter.selector;
        selectors[1] = IslandHandler.enter.selector;
        selectors[2] = IslandHandler.dig.selector;
        selectors[3] = IslandHandler.dig.selector;
        selectors[4] = IslandHandler.dig.selector;
        selectors[5] = IslandHandler.dig.selector;
        selectors[6] = IslandHandler.settle.selector;
        selectors[7] = IslandHandler.settle.selector;
        selectors[8] = IslandHandler.claimPayout.selector;
        selectors[9] = IslandHandler.openRound.selector;
        selectors[10] = IslandHandler.sponsor.selector;
        selectors[11] = IslandHandler.requestReveal.selector;
        selectors[12] = IslandHandler.confirmReveal.selector;
        selectors[13] = IslandHandler.publish.selector;
        selectors[14] = IslandHandler.roll.selector;
        selectors[15] = IslandHandler.setBlocked.selector;
        selectors[16] = IslandHandler.setPaused.selector;
        selectors[17] = IslandHandler.claimPayout.selector;
        targetSelector(FuzzSelector({ addr: address(handler), selectors: selectors }));
        targetContract(address(handler));
    }

    /// @dev One invariant function holds every check, so every call of every run is checked against all of
    ///      them in a single campaign.
    function invariant_potsWinnersStagesConservation() public {
        assertEq(handler.violations(), 0, handler.firstViolation());

        uint256 rounds = island.roundCount();
        uint256 open = island.openRoundId();
        assertEq(rounds, handler.ghostRounds(), "rounds opened differ from the record");
        assertEq(open, handler.ghostOpenRound(), "the open round differs from the record");
        assertEq(island.bookCount(), handler.ghostBooks(), "books bought differ from the record");

        uint256 owed = _nextPot();
        assertEq(owed, handler.ghostNextPot(), "the amount set aside differs from a tenth of the counted fees");
        for (uint256 roundId = 1; roundId <= rounds; ++roundId) {
            owed += _checkRound(roundId, open);
        }
        // [I3.1] The island holds exactly the open pot, the next pot and every pot won and not yet paid.
        assertEq(uint256(_heldBy(address(island))), owed, "the island's cUSDT is not the sum of its pots");
    }

    /// @dev Checks one round against the record and returns what the island still owes for it.
    function _checkRound(uint256 roundId, uint256 open) internal returns (uint256 owed) {
        (SharedIsland.Stage stage, address winner, uint32 winningBook,,,, bool payoutPending,) = island.roundOf(roundId);
        assertEq(uint256(stage), uint256(handler.ghostStage(roundId)), "a round's stage differs from the record");
        assertEq(payoutPending, handler.ghostPending(roundId), "a round's waiting payout differs from the record");
        uint64 pot = _potOf(roundId);
        assertEq(uint256(pot), handler.ghostPot(roundId), "a pot differs from the counted fees and deposits");
        assertLe(handler.ghostPayouts(roundId), 1, "a round was paid twice");

        if (stage == SharedIsland.Stage.Open) {
            // [I4.2] One open round, and its marker reads the first counted hit or zero.
            assertEq(roundId, open, "a round other than the open one is open");
            assertEq(_markerOf(roundId), handler.ghostWinner(roundId), "the open round's marker is wrong");
            assertEq(handler.ghostPayouts(roundId), 0, "an open round was paid");
            return pot;
        }
        // [I2.2] A closed round's winner is the player of the first counted book that hit.
        uint32 ghostWinner = handler.ghostWinner(roundId);
        assertEq(winningBook, ghostWinner, "a round's winning book is not the first counted hit");
        assertEq(winner, handler.ghostPlayer(ghostWinner), "a round's winner is not that book's player");
        assertTrue(ghostWinner != 0, "a round closed with no counted hit");
        // [I2.3] Paid exactly once, or still waiting.
        assertEq(handler.ghostPayouts(roundId), payoutPending ? 0 : 1, "a closed round is neither paid once nor waiting");
        return payoutPending ? pot : 0;
    }

    /// @dev Adds this run's accepted calls to totals kept in the process environment, which outlives the
    ///      state reset between runs, and prints the totals so far. Forge prints the last run's line from
    ///      `-vv` up, which is then the total for the whole campaign.
    function afterInvariant() public {
        string[12] memory names = [
            "rounds opened",
            "books",
            "counted books",
            "late fees refunded",
            "digs",
            "first counted hits",
            "settles",
            "deferred settles",
            "claims",
            "sponsor deposits",
            "reveals",
            "publishes"
        ];
        uint256[12] memory counts = handler.counts();
        uint256 runs = vm.envOr("ISLAND_INVARIANT_RUNS", uint256(0)) + 1;
        vm.setEnv("ISLAND_INVARIANT_RUNS", vm.toString(runs));
        string memory line = string.concat("campaign so far, runs ", vm.toString(runs), ":");
        for (uint256 i = 0; i < names.length; ++i) {
            string memory key = string.concat("ISLAND_INVARIANT_", vm.toString(i));
            uint256 total = vm.envOr(key, uint256(0)) + counts[i];
            vm.setEnv(key, vm.toString(total));
            line = string.concat(line, " ", names[i], " ", vm.toString(total), ";");
        }
        console.log(line);
    }
}
