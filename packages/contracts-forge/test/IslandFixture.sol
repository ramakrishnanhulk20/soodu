// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { TestFhevm } from "@fhevm/forge/TestFhevm.sol";
import { euint8, euint32, euint64, externalEuint8, externalEuint64 } from "encrypted-types/EncryptedTypes.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { IMintableERC20 } from "soodu/interfaces/IMintableERC20.sol";
import { SharedIsland } from "soodu/SharedIsland.sol";
import { TestCusdtBlocking } from "soodu/test/TestCusdtBlocking.sol";
import { TestUSDT } from "soodu/test/TestUSDT.sol";

/// @notice What the island's invariant, fuzz and leak suites share: the island wired to local test tokens on
///         the in-memory cleartext stack with round 1 open, and the player moves. The fork suite does not
///         use it.
abstract contract IslandFixture is TestFhevm {
    uint64 internal constant CUSDT = 1_000_000;
    uint64 internal constant REVEAL_DELAY = 96;
    uint64 internal constant POT_SHARE = 4_500_000;
    uint64 internal constant NEXT_SHARE = 500_000;

    IMintableERC20 internal usdt;
    IERC7984ERC20Wrapper internal cusdt;
    SharedIsland internal island;
    address internal owner = makeAddr("owner");

    /// @dev The local cUSDT is the blocking variant: with nothing blocked it behaves exactly like TestCusdt.
    function _deployIsland() internal returns (TestCusdtBlocking token) {
        TestUSDT plain = new TestUSDT();
        token = new TestCusdtBlocking(plain);
        usdt = IMintableERC20(address(plain));
        cusdt = IERC7984ERC20Wrapper(address(token));
        island = new SharedIsland(cusdt, usdt, REVEAL_DELAY, owner);
        island.openRound();
    }

    /// @dev Gives `player` cUSDT the way a wallet gets it: mint the plain token, then wrap it.
    function _outfit(address player, uint256 amount) internal {
        usdt.mint(player, amount);
        vm.prank(player);
        usdt.approve(address(cusdt), amount);
        vm.prank(player);
        cusdt.wrap(player, amount);
    }

    /// @dev Sends `fee` base units with transfer-and-call, the only way a book is bought.
    function _enter(address player, uint64 fee) internal returns (uint32 bookId) {
        (externalEuint64 amount, bytes memory proof) = encryptUint64(fee, address(cusdt), player);
        uint32 before = island.bookCount();
        vm.prank(player);
        cusdt.confidentialTransferAndCall(address(island), amount, proof, "");
        bookId = island.bookCount();
        assertEq(bookId, before + 1, "the entry bought no book");
    }

    function _dig(address player, uint32 bookId, uint8 square) internal returns (euint8 clue, euint32 marker) {
        (externalEuint8 encrypted, bytes memory proof) = encryptUint8(square, address(island), player);
        vm.prank(player);
        island.dig(bookId, encrypted, proof);
        (,, uint8 digs,) = island.bookOf(bookId);
        (, , bytes32[6] memory clues, bytes32[6] memory markers) = island.bookHandlesOf(bookId);
        clue = euint8.wrap(clues[digs - 1]);
        marker = euint32.wrap(markers[digs - 1]);
    }

    function _treasureOf(uint256 roundId) internal returns (uint8) {
        (bytes32 treasure,,) = island.roundHandlesOf(roundId);
        return plaintextOf(euint8.wrap(treasure));
    }

    function _potOf(uint256 roundId) internal returns (uint64) {
        (,, bytes32 pot) = island.roundHandlesOf(roundId);
        return plaintextOf(euint64.wrap(pot));
    }

    function _markerOf(uint256 roundId) internal returns (uint32) {
        (, bytes32 marker,) = island.roundHandlesOf(roundId);
        return plaintextOf(euint32.wrap(marker));
    }

    function _nextPot() internal returns (uint64) {
        bytes32 handle = island.nextPotHandle();
        return handle == bytes32(0) ? 0 : plaintextOf(euint64.wrap(handle));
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
}
