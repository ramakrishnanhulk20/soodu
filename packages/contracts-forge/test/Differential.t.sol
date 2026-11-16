// Does NOT cover: gas (see below), the calls the game makes, storage it only reads, the shape of refused calls, or hunts that stop before six digs (the site pads those, C6.2).
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// The differential leak test for C6.1. The same eleven calls (start, six digs, finish, requestReveal,
// confirmReveal, publish) run from one shared starting state under five different secret settings. For every
// call the test requires the same outcome, the same events once handles are masked, the same storage slots
// written by the game, and the same encrypted compute from lastHCU() (total and deepest chain).
// Gas is NOT compared. On this test stack the cleartext executor computes on the values themselves, so its gas
// moves with them; on the real network the executor works on handles only and its gas does not see a value.
// The treasure is the same in every setting, because confirmReveal publishes it by design. This test stack
// draws encrypted random values from Forge's own generator, which a state revert does not rewind, so each
// setting resets that generator to one seed. What changes is every other secret: the dug squares, the clues,
// the paid flag, the found flag and the winnings.

import { Vm } from "forge-std/Vm.sol";
import { fhevm, FhevmHCUMeter } from "@fhevm/forge/FhevmVm.sol";
import { ebool, euint8, euint64, externalEuint8, externalEuint64 } from "encrypted-types/EncryptedTypes.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { SooduFixture } from "./SooduFixture.sol";

contract DifferentialTest is SooduFixture {
    struct Setting {
        string name;
        uint64 fee;
        /// @dev Dig i digs `treasure ^ masks[i]`, so a zero mask is a hit and any other mask a miss.
        uint8[6] masks;
        bool paid;
        uint64 winnings;
    }

    struct Shape {
        bool ok;
        bytes logs;
        bytes32[] writes;
        uint256 hcuTotal;
        uint256 hcuDepth;
    }

    uint256 internal constant STEPS = 11;
    uint256 internal constant START_BLOCK = 1_000;
    uint256 internal constant START_TIME = 1_700_000_000;
    uint256 internal constant RANDOM_SEED = 0x50d0;
    bytes32 internal constant VERIFY_INPUT = keccak256("VerifyInput(address,bytes32,address,bytes,uint8,bytes32)");
    bytes32 internal constant MASKED = keccak256("masked handle");

    address internal alice;
    address internal stranger;
    uint8 internal handleVersion;

    function setUp() public override {
        super.setUp();
        // A forge test is one transaction: five full hunts add up against the per-transaction cap.
        disableHCULimits();
        _deployLocal();
        alice = makeAddr("alice");
        stranger = makeAddr("stranger");
        vm.prank(alice);
        outfitter.outfit();
        outfitter.fundBank();
        handleVersion = uint8(uint256(euint64.unwrap(cusdt.confidentialBalanceOf(alice))));
    }

    function test_publicShapeIsTheSameForEverySecret() public {
        Setting[] memory settings = _settings();
        Shape[][] memory shapes = new Shape[][](settings.length);
        string[STEPS] memory stepNames = [
            "start",
            "dig 1",
            "dig 2",
            "dig 3",
            "dig 4",
            "dig 5",
            "dig 6",
            "finish",
            "requestReveal",
            "confirmReveal",
            "publish"
        ];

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
        }
        for (uint256 j = 0; j <= 7; ++j) {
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
        s[0] = Setting("hit on dig 1", 5 * CUSDT, [0, 0x01, 0x10, 0x11, 0x22, 0xff], true, 100 * CUSDT);
        s[1] = Setting("hit on dig 6", 5 * CUSDT, [0x03, 0x30, 0x0f, 0xf0, 0x55, 0], true, 1 * CUSDT);
        s[2] = Setting("all misses", 5 * CUSDT, [0x01, 0x02, 0x04, 0x08, 0x10, 0x20], true, 0);
        s[3] = Setting("unpaid, hit on dig 1", 4 * CUSDT, [0, 0x81, 0x18, 0x42, 0x24, 0x99], false, 0);
        s[4] = Setting("hit on dig 3 and again on dig 4", 5 * CUSDT, [0x07, 0x70, 0, 0, 0xc3, 0x3c], true, 10 * CUSDT);
    }

    /// @dev Plays the eleven calls and returns their shapes; then checks the secrets really were what the
    ///      setting says, from the values `publish` made public.
    function _play(Setting memory setting) internal returns (Shape[] memory shapes, uint8 treasure) {
        shapes = new Shape[](STEPS);
        vm.roll(START_BLOCK);
        vm.warp(START_TIME);
        vm.setSeed(RANDOM_SEED);

        (externalEuint64 amount, bytes memory amountProof) = encryptUint64(setting.fee, address(cusdt), alice);
        shapes[0] = _step(
            alice,
            address(cusdt),
            abi.encodeWithSignature(
                "confidentialTransferAndCall(address,bytes32,bytes,bytes)", address(game), amount, amountProof, ""
            )
        );
        uint256 huntId = game.liveHuntOf(alice);
        treasure = _treasureOf(huntId);

        for (uint256 i = 0; i < 6; ++i) {
            (externalEuint8 square, bytes memory proof) = encryptUint8(treasure ^ setting.masks[i], address(game), alice);
            shapes[1 + i] = _step(alice, address(game), abi.encodeCall(SoloHunt.dig, (huntId, square, proof)));
        }
        shapes[7] = _step(alice, address(game), abi.encodeCall(SoloHunt.finish, (huntId)));

        vm.roll(START_BLOCK + REVEAL_DELAY);
        shapes[8] = _step(stranger, address(game), abi.encodeCall(SoloHunt.requestReveal, (huntId)));
        (bytes32 treasureHandle,,,,) = game.handlesOf(huntId);
        (uint8 clear, bytes memory revealProof) = decryptPublicWithSignatures(euint8.wrap(treasureHandle));
        shapes[9] = _step(stranger, address(game), abi.encodeCall(SoloHunt.confirmReveal, (huntId, clear, revealProof)));
        shapes[10] = _step(alice, address(game), abi.encodeCall(SoloHunt.publish, (huntId)));

        (, bytes32 paid, bytes32 winnings,, bytes32[6] memory clues) = game.handlesOf(huntId);
        assertEq(decryptPublic(ebool.wrap(paid)), setting.paid, string.concat(setting.name, ": paid flag"));
        assertEq(decryptPublic(euint64.wrap(winnings)), setting.winnings, string.concat(setting.name, ": winnings"));
        uint8 firstClue = setting.paid ? game.clueOf(treasure, treasure ^ setting.masks[0]) : game.UNPAID_CLUE();
        assertEq(decryptPublic(euint8.wrap(clues[0])), firstClue, string.concat(setting.name, ": first clue"));
    }

    function _step(address caller, address target, bytes memory data) internal returns (Shape memory shape) {
        resetHCU();
        vm.recordLogs();
        vm.record();
        vm.prank(caller);
        (shape.ok,) = target.call(data);
        (, bytes32[] memory writes) = vm.accesses(address(game));
        vm.stopRecord();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        FhevmHCUMeter memory hcu = lastHCU();
        shape.hcuTotal = hcu.transaction;
        shape.hcuDepth = hcu.maxHandle;
        shape.writes = _sortedUnique(writes);
        shape.logs = _canonical(logs);
    }

    /// @dev Every log from every contract (the game, cUSDT, Zama's executor and access list), in order, with
    ///      each handle replaced by one marker. Clear fields stay as they are.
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
