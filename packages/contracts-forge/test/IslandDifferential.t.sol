// Does NOT cover: gas (see below), the calls the island makes, storage it only reads, the shape of refused calls, or the settle, reveal and publish, which act on values that are public by then.
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// The differential leak test for C6.1 on the island. The same eight calls (a book for alice, four digs, a
// book for bob, two digs) run from one shared starting state under five different secret settings. For every
// call the test requires the same outcome, the same events once handles are masked, the same storage slots
// written by the island, and the same encrypted compute from lastHCU() (total and deepest chain).
// Gas is NOT compared. On this test stack the cleartext executor computes on the values themselves, so its gas
// moves with them; on the real network the executor works on handles only and its gas does not see a value.
// The treasure is the same in every setting: each setting resets Forge's random generator to one seed. What
// changes is every other secret: the fees, the dug squares, the clues, the counted flags, and whether and
// when the marker is set. The marker and the pot are public on the island by design; their handles are
// masked here like any other, so this test shows that nothing else about a call depends on them either.

import { Vm } from "forge-std/Vm.sol";
import { fhevm, FhevmHCUMeter } from "@fhevm/forge/FhevmVm.sol";
import { ebool, euint8, euint32, euint64, externalEuint8, externalEuint64 } from "encrypted-types/EncryptedTypes.sol";
import { SharedIsland } from "soodu/SharedIsland.sol";
import { IslandFixture } from "./IslandFixture.sol";

contract IslandDifferentialTest is IslandFixture {
    struct Setting {
        string name;
        uint64 aliceFee;
        /// @dev Alice's dig i digs `treasure ^ aliceMasks[i]`, so a zero mask is a hit.
        uint8[4] aliceMasks;
        uint64 bobFee;
        uint8[2] bobMasks;
        bool aliceCounted;
        bool bobCounted;
        /// @dev 0 for nobody, 1 for alice's book, 2 for bob's.
        uint8 winner;
    }

    struct Shape {
        bool ok;
        bytes logs;
        bytes32[] writes;
        uint256 hcuTotal;
        uint256 hcuDepth;
    }

    uint256 internal constant STEPS = 8;
    uint256 internal constant START_BLOCK = 1_000;
    uint256 internal constant START_TIME = 1_700_000_000;
    uint256 internal constant RANDOM_SEED = 0x50d0;
    bytes32 internal constant VERIFY_INPUT = keccak256("VerifyInput(address,bytes32,address,bytes,uint8,bytes32)");
    bytes32 internal constant MASKED = keccak256("masked handle");

    address internal alice;
    address internal bob;
    uint8 internal handleVersion;

    function setUp() public override {
        super.setUp();
        // A forge test is one transaction: five part rounds add up against the per-transaction cap.
        disableHCULimits();
        _deployIsland();
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        _outfit(alice, 100 * CUSDT);
        _outfit(bob, 100 * CUSDT);
        handleVersion = uint8(uint256(euint64.unwrap(cusdt.confidentialBalanceOf(alice))));
    }

    function test_publicShapeIsTheSameForEverySecret() public {
        Setting[] memory settings = _settings();
        Shape[][] memory shapes = new Shape[][](settings.length);
        string[STEPS] memory stepNames =
            ["alice enters", "alice dig 1", "alice dig 2", "alice dig 3", "alice dig 4", "bob enters", "bob dig 1", "bob dig 2"];

        uint8 firstTreasure;
        uint256 base = fhevm.snapshotState();
        for (uint256 k = 0; k < settings.length; ++k) {
            if (k > 0) {
                assertTrue(fhevm.revertToState(base), "could not return to the shared starting state");
                // fhevm marks a snapshot as its own after taking it, so the revert wipes the mark: take the
                // next one from the same, restored state.
                base = fhevm.snapshotState();
            }
            uint8 treasure;
            (shapes[k], treasure) = _play(settings[k]);
            if (k == 0) firstTreasure = treasure;
            assertEq(treasure, firstTreasure, "the treasure changed between settings");
        }

        for (uint256 j = 0; j < STEPS; ++j) {
            assertTrue(shapes[0][j].ok, string.concat(stepNames[j], " failed in the first setting"));
            assertGt(bytes(shapes[0][j].logs).length, 0, string.concat(stepNames[j], " emitted nothing"));
            assertGt(shapes[0][j].writes.length, 0, string.concat(stepNames[j], " wrote nothing"));
            assertGt(shapes[0][j].hcuTotal, 0, string.concat(stepNames[j], " was not metered"));
        }

        for (uint256 k = 1; k < settings.length; ++k) {
            for (uint256 j = 0; j < STEPS; ++j) {
                string memory at = string.concat(settings[k].name, " vs ", settings[0].name, ", ", stepNames[j]);
                Shape memory a = shapes[0][j];
                Shape memory b = shapes[k][j];
                assertEq(b.ok, a.ok, string.concat(at, ": success differs"));
                assertEq(b.logs, a.logs, string.concat(at, ": events differ"));
                assertEq(b.writes, a.writes, string.concat(at, ": written storage slots differ"));
                assertEq(b.hcuTotal, a.hcuTotal, string.concat(at, ": total compute differs"));
                assertEq(b.hcuDepth, a.hcuDepth, string.concat(at, ": deepest compute chain differs"));
            }
        }
    }

    function _settings() internal pure returns (Setting[] memory s) {
        s = new Setting[](5);
        s[0] = Setting("alice hits on dig 1, bob pays too late", 5 * CUSDT, [0, 0x01, 0x10, 0x11], 5 * CUSDT, [0x22, 0], true, false, 1);
        s[1] = Setting("alice misses, bob hits on dig 2", 5 * CUSDT, [0x03, 0x30, 0x0f, 0xf0], 5 * CUSDT, [0x55, 0], true, true, 2);
        s[2] = Setting("nobody hits", 5 * CUSDT, [0x01, 0x02, 0x04, 0x08], 5 * CUSDT, [0x10, 0x20], true, true, 0);
        s[3] = Setting("alice unpaid and on the treasure, bob wins", 4 * CUSDT, [0, 0x81, 0, 0x42], 5 * CUSDT, [0, 0x99], false, true, 2);
        s[4] = Setting("alice hits on digs 3 and 4, bob unpaid", 5 * CUSDT, [0x07, 0x70, 0, 0], 6 * CUSDT, [0, 0xc3], true, false, 1);
    }

    /// @dev Plays the eight calls and returns their shapes; then checks the secrets really were what the
    ///      setting says, from the values the test stack can read.
    function _play(Setting memory setting) internal returns (Shape[] memory shapes, uint8 treasure) {
        shapes = new Shape[](STEPS);
        vm.roll(START_BLOCK);
        vm.warp(START_TIME);
        vm.setSeed(RANDOM_SEED);
        // Round 1 was opened in setUp, before the seed was set. Settle it away so the round under test
        // draws its treasure from the seed.
        _burnRoundOne();
        uint256 roundId = island.openRoundId();
        treasure = _treasureOf(roundId);

        shapes[0] = _enterStep(alice, setting.aliceFee);
        uint32 aliceBook = island.bookCount();
        for (uint256 i = 0; i < 4; ++i) {
            shapes[1 + i] = _digStep(alice, aliceBook, treasure ^ setting.aliceMasks[i]);
        }
        shapes[5] = _enterStep(bob, setting.bobFee);
        uint32 bobBook = island.bookCount();
        for (uint256 i = 0; i < 2; ++i) {
            shapes[6 + i] = _digStep(bob, bobBook, treasure ^ setting.bobMasks[i]);
        }

        (bytes32 aliceCounted,,,) = island.bookHandlesOf(aliceBook);
        (bytes32 bobCounted,,,) = island.bookHandlesOf(bobBook);
        assertEq(plaintextOf(ebool.wrap(aliceCounted)), setting.aliceCounted, string.concat(setting.name, ": alice counted"));
        assertEq(plaintextOf(ebool.wrap(bobCounted)), setting.bobCounted, string.concat(setting.name, ": bob counted"));
        uint32 expected = setting.winner == 0 ? 0 : (setting.winner == 1 ? aliceBook : bobBook);
        assertEq(_markerOf(roundId), expected, string.concat(setting.name, ": marker"));
    }

    function _enterStep(address player, uint64 fee) internal returns (Shape memory) {
        (externalEuint64 amount, bytes memory proof) = encryptUint64(fee, address(cusdt), player);
        return _step(
            player,
            address(cusdt),
            abi.encodeWithSignature("confidentialTransferAndCall(address,bytes32,bytes,bytes)", address(island), amount, proof, "")
        );
    }

    function _digStep(address player, uint32 bookId, uint8 square) internal returns (Shape memory) {
        (externalEuint8 encrypted, bytes memory proof) = encryptUint8(square, address(island), player);
        return _step(player, address(island), abi.encodeCall(SharedIsland.dig, (bookId, encrypted, proof)));
    }

    function _burnRoundOne() internal {
        address helper = makeAddr("helper");
        _outfit(helper, 5 * CUSDT);
        uint32 book = _enter(helper, island.ENTRY_FEE());
        (, euint32 marker) = _dig(helper, book, _treasureOf(1));
        (uint32 value, bytes memory proof) = decryptPublicWithSignatures(marker);
        island.settle(book, 0, value, proof);
    }

    function _step(address caller, address target, bytes memory data) internal returns (Shape memory shape) {
        resetHCU();
        vm.recordLogs();
        vm.record();
        vm.prank(caller);
        (shape.ok,) = target.call(data);
        (, bytes32[] memory writes) = vm.accesses(address(island));
        vm.stopRecord();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        FhevmHCUMeter memory hcu = lastHCU();
        shape.hcuTotal = hcu.transaction;
        shape.hcuDepth = hcu.maxHandle;
        shape.writes = _sortedUnique(writes);
        shape.logs = _canonical(logs);
    }

    /// @dev Every log from every contract (the island, cUSDT, Zama's executor and access list), in order,
    ///      with each handle replaced by one marker. Clear fields stay as they are.
    function _canonical(Vm.Log[] memory logs) internal view returns (bytes memory out) {
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory log = logs[i];
            bytes32[] memory topics = new bytes32[](log.topics.length);
            for (uint256 t = 0; t < topics.length; ++t) {
                topics[t] = t == 0 ? log.topics[0] : _mask(log.topics[t]);
            }
            bool isInput = log.topics.length > 0 && log.topics[0] == VERIFY_INPUT;
            bytes memory data = isInput ? _maskVerifyInput(log.data) : _maskWords(log.data);
            out = bytes.concat(out, abi.encode(log.emitter, topics, data));
        }
    }

    /// @dev A handle carries this chain's id in bytes 22 to 29 and the format version in byte 31; a clear
    ///      value matching both by chance is out of reach.
    function _mask(bytes32 word) internal view returns (bytes32) {
        bool isHandle = word != bytes32(0) && uint64(uint256(word) >> 16) == uint64(block.chainid)
            && uint8(uint256(word)) == handleVersion;
        return isHandle ? MASKED : word;
    }

    function _maskWords(bytes memory data) internal view returns (bytes memory masked) {
        masked = bytes.concat(data);
        for (uint256 offset = 0; offset + 32 <= data.length; offset += 32) {
            bytes32 word;
            assembly ("memory-safe") {
                word := mload(add(add(data, 32), offset))
            }
            word = _mask(word);
            assembly ("memory-safe") {
                mstore(add(add(masked, 32), offset), word)
            }
        }
    }

    /// @dev The input proof is the encrypted input and the signatures over its handle: ciphertext, public on
    ///      the real network too, and different for every encryption. Only its length is compared.
    function _maskVerifyInput(bytes memory data) internal view returns (bytes memory) {
        (bytes32 input, address user, bytes memory proof, uint8 fheType, bytes32 result) =
            abi.decode(data, (bytes32, address, bytes, uint8, bytes32));
        return abi.encode(_mask(input), user, proof.length, fheType, _mask(result));
    }

    function _sortedUnique(bytes32[] memory slots) internal pure returns (bytes32[] memory out) {
        for (uint256 i = 1; i < slots.length; ++i) {
            bytes32 key = slots[i];
            uint256 j = i;
            while (j > 0 && slots[j - 1] > key) {
                slots[j] = slots[j - 1];
                --j;
            }
            slots[j] = key;
        }
        uint256 n;
        for (uint256 i = 0; i < slots.length; ++i) {
            if (i == 0 || slots[i] != slots[i - 1]) slots[n++] = slots[i];
        }
        out = new bytes32[](n);
        for (uint256 i = 0; i < n; ++i) {
            out[i] = slots[i];
        }
    }
}
