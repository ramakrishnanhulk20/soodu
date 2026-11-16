// Does NOT cover: every one of the 65,536 pairs (each run draws 256), revert paths, deferred payouts, reveal and publish, or Zama's real cUSDT.
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, euint8 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { SooduClue } from "soodu/lib/Clue.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { SooduFixture } from "./SooduFixture.sol";

/// @notice Makes an encrypted square the game is allowed to use, so a test can put any treasure in a hunt.
contract TreasurePlanter is ZamaEthereumConfig {
    function plant(uint8 square, address game) external returns (bytes32) {
        euint8 treasure = FHE.asEuint8(square);
        FHE.allowThis(treasure);
        FHE.allow(treasure, game);
        return FHE.toBytes32(treasure);
    }
}

contract FuzzTest is SooduFixture {
    TreasurePlanter internal planter;
    address internal alice;
    uint256 internal aliceKey;
    address internal stranger;

    function setUp() public override {
        super.setUp();
        // A forge test is one transaction, so six digs and a finish add up against the per-transaction cap.
        disableHCULimits();
        _deployLocal();
        planter = new TreasurePlanter();
        (alice, aliceKey) = makeAddrAndKey("alice");
        stranger = makeAddr("stranger");
        vm.prank(alice);
        outfitter.outfit();
        outfitter.fundBank();
    }

    /// @dev [C2.1, C2.2, C2.3] The hunt's stored treasure is replaced by the fuzzed square, then the player
    ///      digs the fuzzed square through `dig`: the clue the player opens must equal the plain rule.
    function testFuzz_digClueMatchesPlainRule(uint8 treasure, uint8 square) public {
        uint256 huntId = _start(alice, 5 * CUSDT);
        bytes32 planted = planter.plant(treasure, address(game));
        vm.store(address(game), _treasureSlot(huntId), planted);
        (bytes32 stored,,,,) = game.handlesOf(huntId);
        assertEq(stored, planted, "the planted treasure is not where the game reads it");

        euint8 clue = _dig(alice, huntId, square);

        assertEq(decrypt(clue, address(game), aliceKey), SooduClue.plain(treasure, square), "dig clue != plain rule");
        assertEq(_winningsOf(huntId), treasure == square ? game.prizeForDig(0) : 0, "a dig 1 hit did not set the first prize");
    }

    /// @dev [C3.4, C3.5, C2.1] A random fee, random squares and a random number of digs on a random treasure:
    ///      the token keeps the fee exactly when it is 5 cUSDT; each clue is the plain rule on a paid hunt and
    ///      7 on an unpaid one; finish, by the player or by a stranger after the deadline, pays the prize of
    ///      the first paid hit or nothing.
    function testFuzz_digAndFinish(
        uint64 feeSeed,
        uint8[6] memory squares,
        uint8 digCount,
        uint8 hitAt,
        bool aimHit,
        bool byStranger,
        uint32 blockSeed
    ) public {
        // The treasure's seed includes the block and the time, so each run draws a different treasure.
        vm.roll(_bound(blockSeed, 10, type(uint32).max));
        vm.warp(_bound(uint256(keccak256(abi.encode(blockSeed))), 1, type(uint32).max));

        uint64 fee = _fee(feeSeed);
        bool paid = fee == game.ENTRY_FEE();
        uint64 beforeStart = _openBalance(alice, aliceKey);
        uint256 huntId = _start(alice, fee);
        assertEq(_openBalance(alice, aliceKey), beforeStart - (paid ? fee : 0), "fee kept when unpaid, or refunded when paid");

        uint8 treasure = _treasureOf(huntId);
        uint256 digs = digCount % 7;
        if (aimHit && digs > 0) squares[hitAt % digs] = treasure;

        uint64 expected = _digAll(huntId, treasure, squares, digs, paid);
        _finishAndCheck(huntId, byStranger, expected);
    }

    /// @dev Digs the first `digs` squares, checks each clue, and returns the prize the hunt should pay.
    function _digAll(uint256 huntId, uint8 treasure, uint8[6] memory squares, uint256 digs, bool paid)
        internal
        returns (uint64 expected)
    {
        bool found;
        for (uint256 i = 0; i < digs; ++i) {
            uint8 clue = decrypt(_dig(alice, huntId, squares[i]), address(game), aliceKey);
            assertEq(clue, paid ? SooduClue.plain(treasure, squares[i]) : game.UNPAID_CLUE(), "wrong clue for this dig");
            if (paid && !found && squares[i] == treasure) {
                found = true;
                expected = game.prizeForDig(i);
            }
        }
    }

    function _finishAndCheck(uint256 huntId, bool byStranger, uint64 expected) internal {
        address caller = alice;
        if (byStranger) {
            (,,, uint64 startBlock,,,,) = game.huntOf(huntId);
            vm.roll(startBlock + game.digWindow());
            caller = stranger;
        }
        uint64 beforeFinish = _openBalance(alice, aliceKey);
        vm.prank(caller);
        game.finish(huntId);

        (address player, SoloHunt.Stage stage,,,, bool payoutPending,,) = game.huntOf(huntId);
        assertEq(player, alice, "the hunt changed hands");
        assertEq(uint256(stage), uint256(SoloHunt.Stage.Finished), "finish did not close the hunt");
        assertFalse(payoutPending, "an open token deferred the payout");
        assertEq(_openBalance(alice, aliceKey), beforeFinish + expected, "the payout was not the first paid hit's prize");
        assertEq(_winningsOf(huntId), expected, "stored winnings differ from the payout");
        assertEq(game.liveHuntOf(alice), 0, "the player still has a live hunt");
    }

    /// @dev Four seeds in five pick 0, 4, 5 or 6 cUSDT; the fifth any amount up to 20 cUSDT.
    function _fee(uint64 seed) internal pure returns (uint64) {
        uint64[4] memory common = [uint64(0), 4 * CUSDT, 5 * CUSDT, 6 * CUSDT];
        if (seed % 5 < 4) return common[seed % 5];
        return uint64(_bound(seed, 0, 20 * CUSDT));
    }
}
