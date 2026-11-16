// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { TestFhevm } from "@fhevm/forge/TestFhevm.sol";
import { euint8, euint64, externalEuint8, externalEuint64 } from "encrypted-types/EncryptedTypes.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { IMintableERC20 } from "soodu/interfaces/IMintableERC20.sol";
import { Outfitter } from "soodu/Outfitter.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { TestCusdtBlocking } from "soodu/test/TestCusdtBlocking.sol";
import { TestUSDT } from "soodu/test/TestUSDT.sol";

/// @notice What the invariant, fuzz and leak suites share: the game and the Outfitter wired to local test
///         tokens on the in-memory cleartext stack, and the player moves. The fork suite does not use it.
abstract contract SooduFixture is TestFhevm {
    uint64 internal constant CUSDT = 1_000_000;
    uint64 internal constant DIG_WINDOW = 50;
    uint64 internal constant REVEAL_DELAY = 96;

    // `forge inspect SoloHunt storageLayout`: `_hunts` is slot 2, and inside a Hunt the treasure handle is
    // the third slot (player and the small fields fill the first, the two block numbers the second).
    uint256 internal constant HUNTS_SLOT = 2;
    uint256 internal constant TREASURE_OFFSET = 2;

    IMintableERC20 internal usdt;
    IERC7984ERC20Wrapper internal cusdt;
    SoloHunt internal game;
    Outfitter internal outfitter;
    address internal owner = makeAddr("owner");

    /// @dev The local cUSDT is the blocking variant: with nothing blocked it behaves exactly like TestCusdt.
    function _deployLocal() internal returns (TestCusdtBlocking token) {
        TestUSDT plain = new TestUSDT();
        token = new TestCusdtBlocking(plain);
        _wire(IMintableERC20(address(plain)), IERC7984ERC20Wrapper(address(token)), DIG_WINDOW);
    }

    function _wire(IMintableERC20 usdt_, IERC7984ERC20Wrapper cusdt_, uint64 digWindow) internal {
        usdt = usdt_;
        cusdt = cusdt_;
        game = new SoloHunt(cusdt_, usdt_, digWindow, REVEAL_DELAY, owner);
        outfitter = new Outfitter(usdt_, cusdt_, game);
    }

    /// @dev Sends `fee` base units with transfer-and-call, the only way a hunt starts.
    function _start(address player, uint64 fee) internal returns (uint256 huntId) {
        (externalEuint64 amount, bytes memory proof) = encryptUint64(fee, address(cusdt), player);
        vm.prank(player);
        cusdt.confidentialTransferAndCall(address(game), amount, proof, "");
        huntId = game.liveHuntOf(player);
        assertGt(huntId, 0, "start opened no hunt");
    }

    function _dig(address player, uint256 huntId, uint8 square) internal returns (euint8 clue) {
        (externalEuint8 encrypted, bytes memory proof) = encryptUint8(square, address(game), player);
        vm.prank(player);
        game.dig(huntId, encrypted, proof);
        (,, uint8 digs,,,,,) = game.huntOf(huntId);
        (,,,, bytes32[6] memory clues) = game.handlesOf(huntId);
        clue = euint8.wrap(clues[digs - 1]);
    }

    function _treasureOf(uint256 huntId) internal returns (uint8) {
        (bytes32 treasure,,,,) = game.handlesOf(huntId);
        return plaintextOf(euint8.wrap(treasure));
    }

    function _winningsOf(uint256 huntId) internal returns (uint64) {
        (,, bytes32 winnings,,) = game.handlesOf(huntId);
        return plaintextOf(euint64.wrap(winnings));
    }

    /// @dev Any account's cUSDT, read without permissions. An account that never held cUSDT has no handle.
    function _heldBy(address account) internal returns (uint64) {
        euint64 balance = cusdt.confidentialBalanceOf(account);
        if (euint64.unwrap(balance) == bytes32(0)) return 0;
        return plaintextOf(balance);
    }

    /// @dev A player's cUSDT, opened the way the player opens it: a signed user decryption, so the token's
    ///      access list must allow the player.
    function _openBalance(address player, uint256 playerKey) internal returns (uint64) {
        euint64 balance = cusdt.confidentialBalanceOf(player);
        if (euint64.unwrap(balance) == bytes32(0)) return 0;
        return decrypt(balance, address(cusdt), playerKey);
    }

    function _treasureSlot(uint256 huntId) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode(huntId, HUNTS_SLOT))) + TREASURE_OFFSET);
    }
}
