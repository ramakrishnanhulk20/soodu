// Does NOT cover: any encrypted amount opened (a fork has no coprocessor, so nothing can be decrypted), digs (each needs an input proof from Zama's relayer), the key holders' signature check at settle in any test but test_settleGasBoundaryWithARealProof (the others replace it with a stand-in, so their gas figures leave it out), reveal, publish or deferred payouts.
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// SharedIsland deployed on a Sepolia fork against Zama's real cUSDT, its mock USDT, and Zama's real ACL,
// executor and compute-limit contracts, exactly as they are on the network. Only forge-std is used, so no
// test kit can refuse a protocol version: the fork runs whatever Sepolia runs today. What this proves is who
// may use which handle (read from the real ACL), that a player contract gets nothing lent to it inside its
// own entry transaction, which events cUSDT emits for a counted and an uncounted book, what an entry and a
// settle cost in gas, that no gas limit turns a payable settle into a deferred payout, that a stranger
// who uses up Zama's real compute meter before settle gets a revert instead, and that sponsor works on the
// real token.
// A fork cannot dig, so a win is planted for the settle tests: one dig is written into a book's storage with
// the round's own marker handle, and the key holders' verifier is told to accept. Everything after that
// check (the payout through the real token, the next round's draw on the real executor) is the real thing.
// One test keeps the verifier real: it plants the marker handle of a round won on Sepolia and replays the
// proof that round's settle carried, so its gas figure is the one a live settle has to clear.
// The RPC endpoint is SEPOLIA_RPC_URL from the shell, else from the project-root .env, else the public one in
// foundry.toml.

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { console } from "forge-std/console.sol";
import { FHE, ebool, euint8, euint32, euint64 } from "@fhevm/solidity/lib/FHE.sol";
import { CoprocessorConfig } from "@fhevm/solidity/lib/Impl.sol";
import { ZamaConfig, ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { IERC7984 } from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { IMintableERC20 } from "soodu/interfaces/IMintableERC20.sol";
import { SharedIsland } from "soodu/SharedIsland.sol";

interface IIslandForkAcl {
    function isAllowed(bytes32 handle, address account) external view returns (bool);
    function isAllowedForDecryption(bytes32 handle) external view returns (bool);
}

interface IIslandForkKms {
    function verifyDecryptionEIP712KMSSignatures(bytes32[] memory handles, bytes memory cleartexts, bytes memory proof)
        external
        returns (bool);
}

/// @dev A Forge cheatcode that forge-std 1.11.0 does not declare yet.
interface IIslandForkRules {
    function setEvmVersion(string calldata evm) external;
}

/// @notice Makes a cUSDT amount a player may spend without an input proof, which a fork cannot get from the
///         relayer. A plain encryption on Zama's real executor needs no proof.
/// @dev The token is allowed too: cUSDT computes on the amount it is sent, and the real executor refuses a
///      handle its caller is not allowed on. A real input proof gives the token the same right.
contract IslandForkAmounts is ZamaEthereumConfig {
    address public immutable token;

    constructor(address token_) {
        token = token_;
    }

    function amount(uint64 value, address to) external returns (euint64 h) {
        h = FHE.asEuint64(value);
        FHE.allowThis(h);
        FHE.allow(h, to);
        FHE.allow(h, token);
    }
}

/// @notice A stranger contract that spends Zama's compute meter and then settles, inside one call. Forge
///         runs each call from a test as its own transaction, and the meter counts per transaction, so the
///         settle here shares whatever budget the burn left.
contract IslandForkBurner is ZamaEthereumConfig {
    function burnThenSettle(SharedIsland island, uint256 rounds, uint32 bookId) external {
        for (uint256 i = 0; i < rounds; ++i) {
            FHE.mul(FHE.asEuint64(uint64(2 * i + 1)), FHE.asEuint64(uint64(2 * i + 2)));
        }
        island.settle(bookId, 0, bookId, "");
    }
}

/// @notice A player contract that buys a book as its own player and then, inside that same call, tries to
///         use each island value it can see three ways: allow itself, compute on it, and make it public. Any
///         grant the entry lent the player, even one that lasts only for the transaction, would let an
///         attempt through. Each attempt is an external self-call, so a refusal is caught and recorded
///         without undoing the entry. The same three attempts on the probe's own fee handle must pass,
///         which shows a refusal comes from the access list and not from a broken attempt.
contract IslandForkProbe is ZamaEthereumConfig {
    uint8 internal constant TREASURE = 0;
    uint8 internal constant MARKER = 1;
    uint8 internal constant COUNTED = 4;

    SharedIsland public immutable island;
    IERC7984ERC20Wrapper public immutable cusdt;

    /// @param target 0 treasure, 1 marker, 2 pot, 3 next pot, 4 counted flag, 5 the probe's own fee.
    /// @param action 0 allow itself, 1 compute, 2 make public.
    event Tried(uint8 indexed target, uint8 indexed action, bool went, bytes4 refusal);

    error OnlySelf();

    constructor(SharedIsland island_) {
        island = island_;
        cusdt = island_.cusdt();
    }

    function run(euint64 fee) external returns (uint32 bookId) {
        cusdt.confidentialTransferAndCall(address(island), fee, "");
        bookId = island.bookCount();
        (bytes32 treasure, bytes32 marker, bytes32 pot) = island.roundHandlesOf(island.openRoundId());
        (bytes32 counted,,,) = island.bookHandlesOf(bookId);
        bytes32[6] memory handles = [treasure, marker, pot, island.nextPotHandle(), counted, euint64.unwrap(fee)];
        for (uint8 target = 0; target < 6; ++target) {
            for (uint8 action = 0; action < 3; ++action) {
                try this.attempt(target, action, handles[target]) {
                    emit Tried(target, action, true, bytes4(0));
                } catch (bytes memory reason) {
                    emit Tried(target, action, false, bytes4(reason));
                }
            }
        }
    }

    function attempt(uint8 target, uint8 action, bytes32 handle) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (target == COUNTED) {
            ebool flag = ebool.wrap(handle);
            if (action == 0) FHE.allowThis(flag);
            else if (action == 1) FHE.not(flag);
            else FHE.makePubliclyDecryptable(flag);
        } else if (target == MARKER) {
            euint32 marker = euint32.wrap(handle);
            if (action == 0) FHE.allowThis(marker);
            else if (action == 1) FHE.eq(marker, uint32(0));
            else FHE.makePubliclyDecryptable(marker);
        } else if (target == TREASURE) {
            euint8 square = euint8.wrap(handle);
            if (action == 0) FHE.allowThis(square);
            else if (action == 1) FHE.add(square, uint8(0));
            else FHE.makePubliclyDecryptable(square);
        } else {
            euint64 amount = euint64.wrap(handle);
            if (action == 0) FHE.allowThis(amount);
            else if (action == 1) FHE.add(amount, uint64(0));
            else FHE.makePubliclyDecryptable(amount);
        }
    }
}

contract IslandForkTest is Test {
    uint256 internal constant SEPOLIA_CHAIN_ID = 11_155_111;
    IERC7984ERC20Wrapper internal constant SEPOLIA_CUSDT = IERC7984ERC20Wrapper(0x4E7B06D78965594eB5EF5414c357ca21E1554491);
    IMintableERC20 internal constant SEPOLIA_USDT = IMintableERC20(0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0);
    uint64 internal constant CUSDT = 1_000_000;
    uint64 internal constant REVEAL_DELAY = 96;

    // `forge inspect SharedIsland storageLayout`: `_books` is slot 3. Inside a Book the first slot packs the
    // player (20 bytes), the round (8) and the dig count (1 byte, at byte 28); the markers start 14 slots on.
    uint256 internal constant BOOKS_SLOT = 3;
    uint256 internal constant DIGS_BYTE = 28;
    uint256 internal constant MARKERS_OFFSET = 14;

    uint256 internal constant SEARCH_STEP = 1_000;
    uint256 internal constant SWEEP_START = 30_000;
    uint256 internal constant SWEEP_STEP = 5_000;
    uint256 internal constant SWEEP_PAST_LIMIT = 200_000;
    /// @dev At Zama's listed price for one encrypted 64-bit multiply, about 600,000, this is past the
    ///      20 million a transaction may spend.
    uint256 internal constant MAX_BURN_ROUNDS = 40;

    // Round 1 of the island on Sepolia was won by book 1. Its settle is transaction
    // 0x7115b0c1996d9a1f84cdb3658e731eb2a7c0c4dc24d9ea24613775f90ca058db: settle(1, 2, 1, proof),
    // checked against the marker handle below. Both values are public chain data: the proof is in that
    // transaction's calldata and the handle is marker 2 of bookHandlesOf(1). The key holders sign a handle and
    // its clear value, not the contract that stores it, so the proof passes Zama's real verifier for any
    // island whose book 1 stores this handle.
    bytes32 internal constant LIVE_MARKER = 0x23d913f0f298b1265475996eb5075cb4dfeb4d4043ff0000000000aa36a70400;
    uint32 internal constant LIVE_WINNING_BOOK = 1;
    bytes internal constant LIVE_PROOF =
        hex"07c205fdf62fc81f61c734e2e05a9a49602bc66035790520a37ce8bf3070eaef"
        hex"d36aaccdeb8fb8db819f97b13e32fbc9fe22e41b8e87eb72a705d40bc6f6e985"
        hex"de1c9335b4e2aa9f79f7fc0c89b11bd144cf4939d48b218c0df8639d3e9b4d0d"
        hex"3e9e5b6c4dc48f8ef843907ab3173213b695efa9351eb81274d4f7950cb4acf9"
        hex"111c1c7f53b71b592e836baada934b251a95bbe650dc8f865cc2fd505662e00b"
        hex"c889ab25cdefc1496ffaf93d8fa812cdac748a26062023d7cca8a60058da6ac6"
        hex"baad5b1c89ef92e546828631418a820f1f0acaa2cd1d674f5ecc8401c83b5699"
        hex"13b9127f53e43e6ff334496abc66b82051d5ff845ee3b78bf781e6a8c88a28a0"
        hex"35d364bc1ce150c8a1d8c9e83e440df2fd2d01db3d90795b55a440ead5ed32dd"
        hex"6ecf3f3b7b6a711e2433c805b72064159142510e57c2ae3e31592b5f3397a2de"
        hex"03a5f6d1451c6f27b931d9004804d5efbbf59ec81a5240d1b662e4a5e7beb2a7"
        hex"ebd26b4b9d276370d2f49cbb66e20a9a231d1c40273fc95051d60ca1b490f10b"
        hex"f6a0ed8aa68b1c343d5d46aa8a859d8c98ef62c025f079204edc20540c07b6b3"
        hex"4bdaed0949d4e7146e270a954d58961a19f9f96356a580b0872642d96f70d41b"
        hex"4d3fcf7face6321b010700000000000000000000000000000000000000000000"
        hex"000000000000000001";
    /// @dev The lowest fixed gas limit the island's screen may send a settle with (docs/security/threat-model.md, I2.3).
    uint256 internal constant SENDER_GAS_FLOOR = 5_000_000;

    string internal constant ENV_FILE = "../../.env";
    string internal constant RPC_KEY = "SEPOLIA_RPC_URL";
    string internal constant RPC_ALIAS = "sepolia";
    string internal constant FORK_BLOCK_KEY = "FORK_BLOCK";
    /// @dev Sepolia's gas rules today. This package compiles for cancun to match the Hardhat build, but Cancun
    ///      prices a new storage slot far below Amsterdam (checked 15 November 2026, test/Fork.t.sol).
    string internal constant SEPOLIA_RULES = "amsterdam";

    IIslandForkAcl internal acl;
    address internal kms;
    SharedIsland internal island;
    IslandForkAmounts internal amounts;
    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        // Tracing stays paused while a configured endpoint is read and used, so its key never reaches a trace.
        vm.pauseTracing();
        string memory url = _configuredRpcUrl();
        if (bytes(url).length == 0) url = RPC_ALIAS;
        uint256 forkBlock = vm.envOr(FORK_BLOCK_KEY, uint256(0));
        if (forkBlock == 0) vm.createSelectFork(url);
        else vm.createSelectFork(url, forkBlock);
        vm.resumeTracing();
        assertEq(block.chainid, SEPOLIA_CHAIN_ID, "the fork is not Sepolia");
        IIslandForkRules(address(vm)).setEvmVersion(SEPOLIA_RULES);
        console.log("fork block", block.number);

        CoprocessorConfig memory zama = ZamaConfig.getEthereumCoprocessorConfig();
        acl = IIslandForkAcl(zama.ACLAddress);
        kms = zama.KMSVerifierAddress;

        island = new SharedIsland(SEPOLIA_CUSDT, SEPOLIA_USDT, REVEAL_DELAY, owner);
        amounts = new IslandForkAmounts(address(SEPOLIA_CUSDT));
        uint256 gasBefore = gasleft();
        island.openRound();
        console.log("gas: openRound", gasBefore - gasleft());
    }

    /// @dev [I1.1, I4.3] A round opened on Zama's real executor: the treasure is the island's alone, and the
    ///      marker and the pot are on the real access list as publicly decryptable.
    function test_roundOpensOnTheRealProtocol() public view {
        (SharedIsland.Stage stage,,,,,,,) = island.roundOf(1);
        assertEq(uint256(stage), uint256(SharedIsland.Stage.Open), "round 1 is not open");
        (bytes32 treasure, bytes32 marker, bytes32 pot) = island.roundHandlesOf(1);

        assertTrue(acl.isAllowed(treasure, address(island)), "the island may not use its own treasure");
        address[4] memory others = [alice, stranger, address(SEPOLIA_CUSDT), owner];
        for (uint256 i = 0; i < others.length; ++i) {
            assertFalse(acl.isAllowed(treasure, others[i]), "someone else may use the treasure");
            assertFalse(acl.isAllowed(marker, others[i]), "someone else may compute on the marker");
            assertFalse(acl.isAllowed(pot, others[i]), "someone else may compute on the pot");
        }
        assertFalse(acl.isAllowedForDecryption(treasure), "the treasure is public");
        assertTrue(acl.isAllowedForDecryption(marker), "the marker is not public");
        assertTrue(acl.isAllowedForDecryption(pot), "the pot is not public");
    }

    /// @dev [I3.2, I1.1] An exact fee through Zama's real cUSDT buys a book. The token emits the payment and
    ///      its refund leg, the new pot is public, and the counted flag and the next pot are the island's alone.
    function test_entryOnTheRealToken() public {
        _outfit(alice, 20 * CUSDT);
        euint64 fee = amounts.amount(island.ENTRY_FEE(), alice);

        vm.recordLogs();
        vm.prank(alice);
        uint256 gasBefore = gasleft();
        SEPOLIA_CUSDT.confidentialTransferAndCall(address(island), fee, "");
        console.log("gas: entry through cUSDT", gasBefore - gasleft());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(island.bookCount(), 1, "the entry bought no book");
        (address player, uint256 roundId, uint8 digs,) = island.bookOf(1);
        assertEq(player, alice, "the book is not the payer's");
        assertEq(roundId, 1, "the book is not in the open round");
        assertEq(digs, 0, "a new book has digs");

        (uint256 toIsland, uint256 fromIsland) = _transfers(logs, alice);
        assertEq(toIsland, 1, "cUSDT did not emit exactly one payment to the island");
        assertEq(fromIsland, 1, "cUSDT did not emit exactly one refund leg from the island");
        assertEq(_bookBoughtPot(logs), _pot(1), "BookBought does not carry the stored pot handle");

        (bytes32 counted,,,) = island.bookHandlesOf(1);
        bytes32 nextPot = island.nextPotHandle();
        assertTrue(acl.isAllowed(counted, address(island)), "the island may not use the counted flag");
        assertTrue(acl.isAllowedForDecryption(_pot(1)), "the new pot is not public");
        assertFalse(acl.isAllowedForDecryption(counted), "the counted flag is public");
        assertFalse(acl.isAllowedForDecryption(nextPot), "the next pot is public");
        address[3] memory others = [alice, stranger, address(SEPOLIA_CUSDT)];
        for (uint256 i = 0; i < others.length; ++i) {
            assertFalse(acl.isAllowed(counted, others[i]), "someone else may use the counted flag");
            assertFalse(acl.isAllowed(nextPot, others[i]), "someone else may use the next pot");
            assertFalse(acl.isAllowed(_pot(1), others[i]), "someone else may compute on the pot");
        }
    }

    /// @dev [I1.4] Inside the transaction that buys its book, a player contract cannot keep, compute on or
    ///      publish the treasure, the marker, the pot, the next pot or its own counted flag: Zama's real
    ///      access list and executor refuse all fifteen attempts and name the probe. The same three attempts
    ///      on its own fee handle go through. The marker and the pot are public to read; using them on
    ///      chain still needs the access list.
    function test_playerContractGetsNothingInsideItsEntryTransaction() public {
        IslandForkProbe probe = new IslandForkProbe(island);
        SEPOLIA_USDT.mint(address(this), 20 * CUSDT);
        SEPOLIA_USDT.approve(address(SEPOLIA_CUSDT), 20 * CUSDT);
        SEPOLIA_CUSDT.wrap(address(probe), 20 * CUSDT);
        euint64 fee = amounts.amount(island.ENTRY_FEE(), address(probe));

        vm.recordLogs();
        uint32 bookId = probe.run(fee);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (address player,,,) = island.bookOf(bookId);
        assertEq(player, address(probe), "the probe is not its book's player");

        // SenderNotAllowed(address) from the ACL for allow and publish; ACLNotAllowed(bytes32,address) from
        // the executor for compute.
        bytes4[3] memory wanted = [bytes4(0xd0d25976), bytes4(0x9de3392c), bytes4(0xd0d25976)];
        uint256 tries;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter != address(probe) || logs[i].topics[0] != IslandForkProbe.Tried.selector) continue;
            uint8 target = uint8(uint256(logs[i].topics[1]));
            uint8 action = uint8(uint256(logs[i].topics[2]));
            (bool went, bytes4 refusal) = abi.decode(logs[i].data, (bool, bytes4));
            ++tries;
            if (target == 5) {
                assertTrue(went, "the control failed: the probe could not use its own fee handle");
            } else {
                assertFalse(went, "the probe used an island value inside its own entry transaction");
                assertEq(refusal, wanted[action], "the refusal is not the access list's own");
            }
        }
        assertEq(tries, 18, "the probe did not make all eighteen attempts");
    }

    /// @dev [C6.1] On the real token an exact fee and a wrong fee leave the same trace: the same events from
    ///      the same contracts in the same order. Only handles differ.
    function test_entryTraceIsTheSameForAnExactAndAWrongFee() public {
        _outfit(alice, 20 * CUSDT);
        _outfit(bob, 20 * CUSDT);
        // The first payment to a new holder writes new token storage; both players pay once first so the two
        // compared entries start from the same kind of state.
        _enter(alice, island.ENTRY_FEE());
        _enter(bob, island.ENTRY_FEE());

        bytes32 exact = _entryTrace(alice, island.ENTRY_FEE());
        bytes32 wrong = _entryTrace(bob, 4 * CUSDT);
        assertEq(wrong, exact, "a wrong fee leaves a different trace than an exact one");
        assertEq(island.bookCount(), 4, "an entry bought no book");
    }

    /// @dev [I2.2, I2.3] With a win planted, a stranger's settle pays the finder through Zama's real cUSDT,
    ///      once, and opens the next round on the real executor.
    function test_settlePaysTheFinderOnTheRealToken() public {
        uint32 book = _plantedWin(alice);
        bytes32 pot = _pot(1);

        vm.recordLogs();
        vm.prank(stranger);
        uint256 gasBefore = gasleft();
        island.settle(book, 0, book, "");
        console.log("gas: settle with the cUSDT payout and the next round", gasBefore - gasleft());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        (SharedIsland.Stage stage, address winner, uint32 winningBook,,,, bool payoutPending,) = island.roundOf(1);
        assertEq(uint256(stage), uint256(SharedIsland.Stage.Won), "settle did not close the round");
        assertEq(winner, alice, "the winner is not the book's player");
        assertEq(winningBook, book, "the winning book is wrong");
        assertFalse(payoutPending, "the payout was deferred on the real token");
        assertFalse(_settleDeferred(logs), "RoundWon says the payout was deferred");
        (, uint256 fromIsland) = _transfers(logs, alice);
        assertEq(fromIsland, 1, "settle did not make exactly one cUSDT payment to the finder");
        assertEq(island.openRoundId(), 2, "the next round did not open");
        (bytes32 nextTreasure,, bytes32 nextPot) = island.roundHandlesOf(2);
        assertFalse(acl.isAllowedForDecryption(nextTreasure), "the next treasure is public");
        assertTrue(acl.isAllowedForDecryption(nextPot), "the next pot is not public");
        assertTrue(acl.isAllowedForDecryption(pot), "the paid pot stopped being public");
    }

    /// @dev [I2.3] With Zama's real verifier in the path: the marker of a round won on Sepolia is planted and
    ///      the proof its settle carried is replayed, so this settle pays for the signature check as a live
    ///      one does. Below the gas it needs it refuses with PayoutOutOfGas; at or above it the pot is paid.
    ///      No gas limit a caller can choose turns a payable settle into a deferred payout. The limit logged
    ///      is the gas handed to settle; a transaction adds its base cost and its calldata on top, and the
    ///      floor the island's screen sends with must stay above both.
    function test_settleGasBoundaryWithARealProof() public {
        uint32 book = _plantedRealWin(alice);
        uint256 successLimit = _settleGasBoundary(book, LIVE_PROOF);
        console.log("gas: lowest gas limit at which a settle with a real proof succeeds", successLimit);
        assertLt(successLimit + 100_000, SENDER_GAS_FLOOR, "a settle sent with the screen's gas floor would not land");
    }

    /// @dev [I2.3] The same boundary and sweep with the key holders' verifier replaced by a stand-in, so the
    ///      sweep still runs if Zama's key holders change and the replayed proof stops verifying. Its limit
    ///      leaves the signature check out and is lower than a live settle needs.
    function test_settleGasBoundaryWithTheVerifierLeftOut() public {
        uint32 book = _plantedWin(alice);
        uint256 successLimit = _settleGasBoundary(book, "");
        console.log("gas: lowest gas limit at which settle succeeds, verifier left out", successLimit);
    }

    /// @dev [I3.4] sponsor on Zama's real token: the mock USDT leaves the sponsor and ends in the wrapper,
    ///      none stays on the island and no allowance is left behind, cUSDT mints once to the island, and the
    ///      pot moves to a new handle that is public and the island's alone to compute on. The largest
    ///      amount one call may add goes through and one unit more is refused. The pot it leaves is then
    ///      paid through the real token. The amounts behind the handles cannot be opened on a fork; the
    ///      unit tests on the mock stack open them.
    function test_sponsorOnTheRealToken() public {
        uint256 amount = 25 * CUSDT;
        uint256 cap = island.MAX_SPONSOR_PER_CALL();
        SEPOLIA_USDT.mint(stranger, amount + cap);
        vm.prank(stranger);
        SEPOLIA_USDT.approve(address(island), amount + cap + 1);
        bytes32 potBefore = _pot(1);
        uint256 wrapperBefore = SEPOLIA_USDT.balanceOf(address(SEPOLIA_CUSDT));

        vm.recordLogs();
        vm.prank(stranger);
        uint256 gasBefore = gasleft();
        island.sponsor(amount);
        console.log("gas: sponsor through the real wrap", gasBefore - gasleft());
        _checkSponsored(vm.getRecordedLogs(), potBefore, amount);
        assertEq(SEPOLIA_USDT.balanceOf(stranger), cap, "sponsor took a different amount from the sponsor");
        assertEq(SEPOLIA_USDT.balanceOf(address(SEPOLIA_CUSDT)) - wrapperBefore, amount, "the wrapper did not receive the amount");

        vm.prank(stranger);
        vm.expectRevert(SharedIsland.BadAmount.selector);
        island.sponsor(cap + 1);

        potBefore = _pot(1);
        vm.recordLogs();
        vm.prank(stranger);
        island.sponsor(cap);
        _checkSponsored(vm.getRecordedLogs(), potBefore, cap);
        assertEq(SEPOLIA_USDT.balanceOf(stranger), 0, "the largest sponsor amount was not taken in full");
        assertEq(SEPOLIA_USDT.balanceOf(address(SEPOLIA_CUSDT)) - wrapperBefore, amount + cap, "the wrapper did not receive both amounts");

        uint32 book = _plantedWin(alice);
        vm.recordLogs();
        vm.prank(stranger);
        island.settle(book, 0, book, "");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertFalse(_settleDeferred(logs), "a sponsored pot was deferred on the real token");
        (, uint256 fromIsland) = _transfers(logs, alice);
        assertEq(fromIsland, 1, "settle did not make exactly one cUSDT payment of the sponsored pot");
    }

    /// @dev [I2.3] A stranger who spends Zama's real compute meter first cannot push the pot into a deferred
    ///      payout: with every burn from none to past the meter's limit, the settle either pays in full or
    ///      reverts, and the round stays open after a revert.
    function test_strangerWhoUsesUpTheComputeMeterCannotForceADeferral() public {
        uint32 book = _plantedWin(alice);
        IslandForkBurner burner = new IslandForkBurner();
        uint256 snapshot = vm.snapshotState();

        uint256 paidRuns;
        uint256 outOfCompute;
        uint256 otherReverts;
        for (uint256 rounds = 0; rounds <= MAX_BURN_ROUNDS; ++rounds) {
            vm.revertToState(snapshot);
            vm.recordLogs();
            vm.prank(stranger);
            try burner.burnThenSettle(island, rounds, book) {
                ++paidRuns;
                assertFalse(_settleDeferred(vm.getRecordedLogs()), "a compute burn deferred the payout");
                (,,,,,, bool payoutPending,) = island.roundOf(1);
                assertFalse(payoutPending, "a compute burn left the payout pending");
            } catch (bytes memory reason) {
                if (bytes4(reason) == SharedIsland.PayoutOutOfCompute.selector) ++outOfCompute;
                else ++otherReverts;
                (SharedIsland.Stage stage,,,,,,,) = island.roundOf(1);
                assertEq(uint256(stage), uint256(SharedIsland.Stage.Open), "a refused settle closed the round");
                assertEq(island.openRoundId(), 1, "a refused settle moved the open round");
            }
        }
        console.log("burns after which settle paid in full", paidRuns);
        console.log("burns after which settle reverted PayoutOutOfCompute", outOfCompute);
        console.log("burns that ran the meter out before or outside the payment", otherReverts);
        assertGt(paidRuns, 0, "no burn left room for the payment");
        assertGt(outOfCompute, 0, "the meter never refused the payment itself");
    }

    function _outfit(address player, uint256 amount) internal {
        SEPOLIA_USDT.mint(player, amount);
        vm.prank(player);
        SEPOLIA_USDT.approve(address(SEPOLIA_CUSDT), amount);
        vm.prank(player);
        SEPOLIA_CUSDT.wrap(player, amount);
    }

    function _enter(address player, uint64 value) internal returns (uint32 bookId) {
        euint64 fee = amounts.amount(value, player);
        vm.prank(player);
        SEPOLIA_CUSDT.confidentialTransferAndCall(address(island), fee, "");
        bookId = island.bookCount();
    }

    /// @dev A hash of every event the entry emitted: who emitted it, which event, how many topics and how
    ///      much data. Handles and amounts are left out, since they differ for every call.
    function _entryTrace(address player, uint64 value) internal returns (bytes32 trace) {
        euint64 fee = amounts.amount(value, player);
        vm.recordLogs();
        vm.prank(player);
        SEPOLIA_CUSDT.confidentialTransferAndCall(address(island), fee, "");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertGt(logs.length, 0, "the entry emitted nothing");
        for (uint256 i = 0; i < logs.length; ++i) {
            trace = keccak256(abi.encode(trace, logs[i].emitter, logs[i].topics[0], logs[i].topics.length, logs[i].data.length));
        }
    }

    /// @dev A planted dig whose stored marker is the round's own marker handle, with the key holders'
    ///      verifier told to accept. A fork can neither dig nor fetch a signed decryption; everything the
    ///      settle does after that check is real.
    function _plantedWin(address player) internal returns (uint32 bookId) {
        (, bytes32 marker,) = island.roundHandlesOf(island.openRoundId());
        bookId = _plantedDig(player, marker);
        vm.mockCall(kms, abi.encodeWithSelector(IIslandForkKms.verifyDecryptionEIP712KMSSignatures.selector), abi.encode(true));
    }

    /// @dev A planted dig whose stored marker is the marker of a round won on Sepolia, with the verifier
    ///      left real. The proof names book 1, so the planted book must be the island's first. When Zama's
    ///      key holders have changed since that round the proof no longer verifies, and the test is
    ///      reported as skipped with that reason instead of passing on a stand-in.
    function _plantedRealWin(address player) internal returns (uint32 bookId) {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = LIVE_MARKER;
        bool verifies;
        uint256 gasBefore = gasleft();
        try IIslandForkKms(kms).verifyDecryptionEIP712KMSSignatures(handles, abi.encode(LIVE_WINNING_BOOK), LIVE_PROOF) returns (bool ok) {
            verifies = ok;
        } catch {
            verifies = false;
        }
        console.log("gas: the key holders' signature check on its own", gasBefore - gasleft());
        if (!verifies) vm.skip(true, "Zama's key holders no longer accept the Sepolia proof replayed here");

        bookId = _plantedDig(player, LIVE_MARKER);
        assertEq(bookId, LIVE_WINNING_BOOK, "the planted book is not the one the proof names");
    }

    /// @dev Buys a counted book for `player`, then writes one dig into it with `marker` stored against it.
    function _plantedDig(address player, bytes32 marker) internal returns (uint32 bookId) {
        _outfit(player, 20 * CUSDT);
        bookId = _enter(player, island.ENTRY_FEE());

        uint256 base = uint256(keccak256(abi.encode(uint256(bookId), BOOKS_SLOT)));
        uint256 first = uint256(vm.load(address(island), bytes32(base)));
        vm.store(address(island), bytes32(base), bytes32(first | (uint256(1) << (DIGS_BYTE * 8))));
        vm.store(address(island), bytes32(base + MARKERS_OFFSET), marker);

        (address stored,, uint8 digs,) = island.bookOf(bookId);
        (,,, bytes32[6] memory markers) = island.bookHandlesOf(bookId);
        assertEq(stored, player, "storage layout: the book's player moved");
        assertEq(digs, 1, "storage layout: the dig count is not where it was written");
        assertEq(markers[0], marker, "storage layout: the first marker is not where it was written");

        // On chain a settle is never in the block that opened its round: its proof is signed after the
        // winning dig is mined. Zama's executor salts every handle with the previous block's hash and the
        // timestamp, so inside the opening block the next round's plain zeros would be handles that
        // already exist, with access-list slots that are not new, and the settle would look cheaper than
        // a live one.
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 12);
    }

    /// @dev Finds the lowest gas limit at which the planted win settles, checks that the refusal just below
    ///      it is PayoutOutOfGas, then tries every SWEEP_STEP from SWEEP_START to past that limit. Each run
    ///      must revert or pay in full.
    function _settleGasBoundary(uint32 book, bytes memory proof) internal returns (uint256 successLimit) {
        uint256 snapshot = vm.snapshotState();

        successLimit = _lowestSuccessLimit(snapshot, book, proof);
        (bool belowOk, bytes memory belowReason) = _trySettle(snapshot, book, successLimit - SEARCH_STEP, proof);
        assertFalse(belowOk, "settle succeeded below the success limit");
        assertEq(belowReason, abi.encodeWithSelector(SharedIsland.PayoutOutOfGas.selector), "not PayoutOutOfGas");

        uint256 paidRuns;
        uint256 refusedRuns;
        for (uint256 limit = SWEEP_START; limit <= successLimit + SWEEP_PAST_LIMIT; limit += SWEEP_STEP) {
            vm.recordLogs();
            (bool ok,) = _trySettle(snapshot, book, limit, proof);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (!ok) {
                ++refusedRuns;
                continue;
            }
            ++paidRuns;
            assertFalse(_settleDeferred(logs), "a chosen gas limit deferred the payout");
            (,,,,,, bool payoutPending,) = island.roundOf(1);
            assertFalse(payoutPending, "a chosen gas limit left the payout pending");
        }
        console.log("sweep: runs that reverted", refusedRuns);
        console.log("sweep: runs that paid without deferral", paidRuns);
        assertGt(paidRuns, 0, "no gas limit paid");
        assertGt(refusedRuns, 0, "no gas limit was refused");
    }

    /// @dev Binary search, to the nearest SEARCH_STEP, between a limit that fails and one that succeeds.
    function _lowestSuccessLimit(uint256 snapshot, uint32 book, bytes memory proof) internal returns (uint256) {
        uint256 low = SWEEP_START / SEARCH_STEP;
        uint256 high = 12_000_000 / SEARCH_STEP;
        (bool lowOk,) = _trySettle(snapshot, book, low * SEARCH_STEP, proof);
        (bool highOk,) = _trySettle(snapshot, book, high * SEARCH_STEP, proof);
        assertFalse(lowOk, "settle succeeded at the bottom of the search");
        assertTrue(highOk, "settle failed at the top of the search");
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            (bool ok,) = _trySettle(snapshot, book, mid * SEARCH_STEP, proof);
            if (ok) high = mid;
            else low = mid;
        }
        return high * SEARCH_STEP;
    }

    /// @dev Runs settle from the snapshot with exactly `gasLimit`, as a stranger.
    function _trySettle(uint256 snapshot, uint32 book, uint256 gasLimit, bytes memory proof)
        internal
        returns (bool ok, bytes memory reason)
    {
        vm.revertToState(snapshot);
        vm.prank(stranger);
        try island.settle{ gas: gasLimit }(book, 0, book, proof) {
            ok = true;
        } catch (bytes memory r) {
            reason = r;
        }
    }

    /// @dev What one sponsor call must leave behind: one Sponsored event carrying the stored pot, a new pot
    ///      handle that is public and the island's alone, one cUSDT mint to the island, no mock USDT and no
    ///      allowance left on the island, and a cUSDT balance the island may use.
    function _checkSponsored(Vm.Log[] memory logs, bytes32 potBefore, uint256 amount) internal view {
        bytes32 pot = _pot(1);
        assertNotEq(pot, potBefore, "sponsor did not move the pot handle");

        uint256 sponsored;
        uint256 mints;
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory log = logs[i];
            if (log.emitter == address(island) && log.topics[0] == SharedIsland.Sponsored.selector) {
                (uint256 logged, bytes32 loggedPot) = abi.decode(log.data, (uint256, bytes32));
                assertEq(address(uint160(uint256(log.topics[2]))), stranger, "Sponsored names another sponsor");
                assertEq(logged, amount, "Sponsored carries another amount");
                assertEq(loggedPot, pot, "Sponsored does not carry the stored pot handle");
                ++sponsored;
            }
            if (log.emitter == address(SEPOLIA_CUSDT) && log.topics[0] == IERC7984.ConfidentialTransfer.selector) {
                assertEq(uint256(log.topics[1]), 0, "cUSDT moved money that was not a mint");
                assertEq(address(uint160(uint256(log.topics[2]))), address(island), "cUSDT minted to someone else");
                ++mints;
            }
        }
        assertEq(sponsored, 1, "sponsor did not emit exactly one Sponsored");
        assertEq(mints, 1, "cUSDT did not mint exactly once to the island");

        assertTrue(acl.isAllowedForDecryption(pot), "the sponsored pot is not public");
        assertTrue(acl.isAllowed(pot, address(island)), "the island may not use the sponsored pot");
        assertFalse(acl.isAllowed(pot, stranger), "the sponsor may compute on the pot");
        assertFalse(acl.isAllowed(pot, address(SEPOLIA_CUSDT)), "the token may compute on the pot");
        assertEq(SEPOLIA_USDT.balanceOf(address(island)), 0, "mock USDT stayed on the island");
        assertEq(SEPOLIA_USDT.allowance(address(island), address(SEPOLIA_CUSDT)), 0, "an allowance stayed behind");
        bytes32 balance = euint64.unwrap(SEPOLIA_CUSDT.confidentialBalanceOf(address(island)));
        assertTrue(acl.isAllowed(balance, address(island)), "the island may not use its own cUSDT balance");
    }

    function _pot(uint256 roundId) internal view returns (bytes32 pot) {
        (,, pot) = island.roundHandlesOf(roundId);
    }

    /// @dev cUSDT's own ConfidentialTransfer events between `player` and the island, in each direction.
    function _transfers(Vm.Log[] memory logs, address player) internal view returns (uint256 toIsland, uint256 fromIsland) {
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory log = logs[i];
            if (log.emitter != address(SEPOLIA_CUSDT) || log.topics[0] != IERC7984.ConfidentialTransfer.selector) continue;
            address from = address(uint160(uint256(log.topics[1])));
            address to = address(uint160(uint256(log.topics[2])));
            if (from == player && to == address(island)) ++toIsland;
            if (from == address(island) && to == player) ++fromIsland;
            if (from == address(island) && to != player) revert("the island paid someone else");
        }
    }

    function _bookBoughtPot(Vm.Log[] memory logs) internal view returns (bytes32 pot) {
        uint256 seen;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter != address(island) || logs[i].topics[0] != SharedIsland.BookBought.selector) continue;
            pot = abi.decode(logs[i].data, (bytes32));
            ++seen;
        }
        assertEq(seen, 1, "the entry did not emit exactly one BookBought");
    }

    function _settleDeferred(Vm.Log[] memory logs) internal view returns (bool deferred) {
        uint256 seen;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter != address(island) || logs[i].topics[0] != SharedIsland.RoundWon.selector) continue;
            deferred = abi.decode(logs[i].data, (bool));
            ++seen;
        }
        assertEq(seen, 1, "settle did not emit exactly one RoundWon");
    }

    function _configuredRpcUrl() internal view returns (string memory url) {
        url = vm.envOr(RPC_KEY, string(""));
        if (bytes(url).length != 0 || !vm.exists(ENV_FILE)) return url;
        string[] memory lines = vm.split(vm.readFile(ENV_FILE), "\n");
        string memory prefix = string.concat(RPC_KEY, "=");
        for (uint256 i = 0; i < lines.length; ++i) {
            string memory line = vm.trim(lines[i]);
            if (vm.indexOf(line, prefix) != 0) continue;
            url = vm.trim(vm.replace(vm.replace(line, prefix, ""), "\"", ""));
        }
    }
}
