// Does NOT cover: more than three players or eighteen digs a round, revert paths, deferred payouts, reveal and publish, sponsor, pause, or Zama's real cUSDT.
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { euint8, euint32 } from "encrypted-types/EncryptedTypes.sol";
import { SooduClue } from "soodu/lib/Clue.sol";
import { SharedIsland } from "soodu/SharedIsland.sol";
import { IslandFixture } from "./IslandFixture.sol";

contract IslandFuzzTest is IslandFixture {
    uint256 internal constant PLAYERS = 3;
    uint256 internal constant MOVES = 18;

    /// @dev What one run knows: the round, its secret treasure, and this test's own record of who should win.
    struct Run {
        uint256 roundId;
        uint8 treasure;
        uint64 potAtOpen;
        uint64 countedBooks;
        uint32[PLAYERS] books;
        bool[PLAYERS] counted;
        uint8[PLAYERS] digs;
        uint32 winner;
        uint32 lastBook;
        uint8 lastIndex;
        euint32 lastMarker;
    }

    address[PLAYERS] internal players;
    uint256[PLAYERS] internal keys;
    address internal stranger;

    function setUp() public override {
        super.setUp();
        // A forge test is one transaction, so a whole round adds up against the per-transaction cap.
        disableHCULimits();
        _deployIsland();
        stranger = makeAddr("stranger");
        for (uint256 i = 0; i < PLAYERS; ++i) {
            (players[i], keys[i]) = makeAddrAndKey(string.concat("player", vm.toString(i)));
            _outfit(players[i], 100 * CUSDT);
        }
    }

    /// @dev [I1.2, I1.3, I2.1, I2.2, I3.2, I3.3] Three players with random fees dig a random interleaving of
    ///      squares, some aimed at the treasure. After every dig the clue is the plain rule for a counted
    ///      book and 7 for any other, and the marker names the first counted book that hit and nothing
    ///      else. A late book, bought after the first hit, is refunded. Then a stranger settles with the
    ///      last marker: the first finder gets exactly the counted fees' nine tenths, and the next round
    ///      opens on their tenth.
    function testFuzz_firstCountedHitWins(
        uint64[PLAYERS] memory feeSeeds,
        uint8[MOVES] memory squares,
        uint8[MOVES] memory who,
        uint32 hitMask,
        uint8 lateAt,
        uint32 blockSeed
    ) public {
        // The treasure's seed includes the block and the time, so each run draws a different treasure.
        vm.roll(_bound(blockSeed, 10, type(uint32).max));
        vm.warp(_bound(uint256(keccak256(abi.encode(blockSeed))), 1, type(uint32).max));
        // Round 1 was opened in setUp; settle it away so this run's round draws its treasure here.
        _burnRoundOne();

        Run memory r;
        r.roundId = island.openRoundId();
        r.treasure = _treasureOf(r.roundId);
        r.potAtOpen = _potOf(r.roundId);
        _enterAll(r, feeSeeds);

        for (uint256 m = 0; m < MOVES; ++m) {
            uint256 p = who[m] % PLAYERS;
            if (r.digs[p] == 6) continue;
            if (r.winner != 0 && m == lateAt % MOVES) _lateEntryIsRefunded(r);
            _move(r, p, (hitMask >> m) & 1 == 1 ? r.treasure : squares[m]);
        }

        if (r.lastBook == 0) return;
        if (r.winner == 0) {
            (uint32 zero, bytes memory zeroProof) = decryptPublicWithSignatures(r.lastMarker);
            assertEq(zero, 0, "a marker is set with no counted hit");
            vm.prank(stranger);
            vm.expectRevert(SharedIsland.NotWon.selector);
            island.settle(r.lastBook, r.lastIndex, zero, zeroProof);
            return;
        }
        _settleAndCheck(r);
    }

    function _enterAll(Run memory r, uint64[PLAYERS] memory feeSeeds) internal {
        for (uint256 i = 0; i < PLAYERS; ++i) {
            uint64 fee = _fee(feeSeeds[i]);
            uint64 beforeEntry = _openBalance(players[i], keys[i]);
            r.books[i] = _enter(players[i], fee);
            r.counted[i] = fee == island.ENTRY_FEE();
            if (r.counted[i]) ++r.countedBooks;
            assertEq(_openBalance(players[i], keys[i]), beforeEntry - (r.counted[i] ? fee : 0), "fee kept or refunded wrongly");
        }
        assertEq(_potOf(r.roundId), _pot(r), "the pot is not nine tenths of the counted fees");
    }

    function _move(Run memory r, uint256 p, uint8 square) internal {
        (euint8 clue, euint32 marker) = _dig(players[p], r.books[p], square);
        if (r.counted[p] && r.winner == 0 && square == r.treasure) r.winner = r.books[p];
        assertEq(
            decrypt(clue, address(island), keys[p]),
            r.counted[p] ? SooduClue.plain(r.treasure, square) : island.UNCOUNTED_CLUE(),
            "wrong clue for this dig"
        );
        assertEq(decryptPublic(marker), r.winner, "the marker is not the first counted book that hit");
        r.lastBook = r.books[p];
        r.lastIndex = r.digs[p]++;
        r.lastMarker = marker;
    }

    function _settleAndCheck(Run memory r) internal {
        (address winnerAddress,,,) = island.bookOf(r.winner);
        uint256 w;
        while (players[w] != winnerAddress) ++w;
        uint64 beforeSettle = _openBalance(players[w], keys[w]);

        (uint32 value, bytes memory proof) = decryptPublicWithSignatures(r.lastMarker);
        assertEq(value, r.winner, "the last marker does not name the winner");
        vm.prank(stranger);
        island.settle(r.lastBook, r.lastIndex, value, proof);

        (SharedIsland.Stage stage, address recorded, uint32 winningBook,,,, bool payoutPending,) = island.roundOf(r.roundId);
        assertEq(uint256(stage), uint256(SharedIsland.Stage.Won), "settle did not close the round");
        assertEq(recorded, winnerAddress, "the recorded winner is not the first finder");
        assertEq(winningBook, r.winner, "the recorded book is not the first finder's");
        assertFalse(payoutPending, "an open token deferred the pot");
        assertEq(_openBalance(players[w], keys[w]), beforeSettle + _pot(r), "the finder was not paid the whole pot");
        assertEq(_heldBy(stranger), 0, "the caller was paid");
        assertEq(island.openRoundId(), r.roundId + 1, "the next round did not open");
        assertEq(_potOf(r.roundId + 1), r.countedBooks * NEXT_SHARE, "the next pot is not a tenth of the counted fees");
        assertEq(_heldBy(address(island)), r.countedBooks * NEXT_SHARE, "the island holds more or less than the next pot");
    }

    /// @dev [I3.3] After the first hit and before any settle, an exact fee comes back and no pot moves.
    function _lateEntryIsRefunded(Run memory r) internal {
        address late = makeAddr("late");
        _outfit(late, 10 * CUSDT);
        uint32 book = _enter(late, island.ENTRY_FEE());
        assertEq(_heldBy(late), 10 * CUSDT, "a fee sent after the winning dig was kept");
        assertEq(_potOf(r.roundId), _pot(r), "a late fee moved the pot");
        assertEq(_nextPot(), r.countedBooks * NEXT_SHARE, "a late fee moved the next pot");
        (euint8 clue,) = _dig(late, book, r.treasure);
        assertEq(plaintextOf(clue), island.UNCOUNTED_CLUE(), "a late book got a real clue");
    }

    function _pot(Run memory r) internal pure returns (uint64) {
        return r.potAtOpen + r.countedBooks * POT_SHARE;
    }

    /// @dev Wins and settles round 1 with a helper player, so the round under test is opened in this run.
    function _burnRoundOne() internal {
        address helper = makeAddr("helper");
        _outfit(helper, 5 * CUSDT);
        uint32 book = _enter(helper, island.ENTRY_FEE());
        (, euint32 marker) = _dig(helper, book, _treasureOf(1));
        (uint32 value, bytes memory proof) = decryptPublicWithSignatures(marker);
        island.settle(book, 0, value, proof);
    }

    /// @dev Six seeds in seven pick 0, 4, 5 or 6 cUSDT, weighted to the exact fee; the seventh any amount up to 20.
    function _fee(uint64 seed) internal pure returns (uint64) {
        uint64[6] memory common = [uint64(0), 4 * CUSDT, 5 * CUSDT, 5 * CUSDT, 5 * CUSDT, 6 * CUSDT];
        if (seed % 7 < 6) return common[seed % 7];
        return uint64(_bound(seed, 0, 20 * CUSDT));
    }
}
