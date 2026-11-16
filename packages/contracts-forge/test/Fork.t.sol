// Does NOT cover: any encrypted amount opened (a fork has no coprocessor, so nothing can be decrypted), digs (each needs an input proof from Zama's relayer), reveal, publish or deferred payouts. Amounts are proven by the unit and invariant suites on the mock token and by the live prove-it script (M4).
// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// SoloHunt and the Outfitter deployed on a Sepolia fork against Zama's real cUSDT, its mock USDT, and Zama's
// real ACL, executor and compute-limit contracts, exactly as they are on the network. Only forge-std is used,
// so no test kit can refuse a protocol version: the fork runs whatever Sepolia runs today. What this proves is
// who may use which handle (read from the real ACL), which events cUSDT emits, what a payout costs in gas,
// that cUSDT refuses a wrap past its supply cap, and that a stranger who uses up Zama's real compute meter
// before finish gets a revert instead of a deferred payout.
// The RPC endpoint is SEPOLIA_RPC_URL from the shell, else from the project-root .env, else the public one in
// foundry.toml.

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { console } from "forge-std/console.sol";
import { FHE, ebool, euint8, euint64 } from "@fhevm/solidity/lib/FHE.sol";
import { CoprocessorConfig } from "@fhevm/solidity/lib/Impl.sol";
import { ZamaConfig, ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { IERC7984 } from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { ERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IERC20Metadata } from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import { IMintableERC20 } from "soodu/interfaces/IMintableERC20.sol";
import { Outfitter } from "soodu/Outfitter.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";
import { TestUSDT } from "soodu/test/TestUSDT.sol";

interface IZamaAcl {
    function isAllowed(bytes32 handle, address account) external view returns (bool);
}

interface IZamaExecutor {
    function getInputVerifierAddress() external view returns (address);
    function getHCULimitAddress() external view returns (address);
}

interface IZamaVersioned {
    function getVersion() external view returns (string memory);
}

/// @dev Zama's HCULimit, the compute meter the executor charges for every operation. The setters are open to
///      the ACL's owner only.
interface IZamaComputeMeter {
    function getMaxHCUPerTx() external view returns (uint48);
    function getMaxHCUDepthPerTx() external view returns (uint48);
    function setMaxHCUPerTx(uint48 maxHCUPerTx) external;
    function setMaxHCUDepthPerTx(uint48 maxHCUDepthPerTx) external;
}

interface IZamaOwned {
    function owner() external view returns (address);
}

/// @dev A Forge cheatcode that forge-std 1.11.0 does not declare yet.
interface IEvmRules {
    function setEvmVersion(string calldata evm) external;
}

/// @notice Makes a cUSDT amount a player may spend without an input proof, which a fork cannot get from the
///         relayer. A plain encryption on Zama's real executor needs no proof.
/// @dev The token is allowed too: cUSDT computes on the amount it is sent, and the real executor refuses a
///      handle its caller is not allowed on. A real input proof gives the token the same right.
contract ForkAmounts is ZamaEthereumConfig {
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

/// @notice A stranger contract that spends Zama's compute meter and then finishes a hunt, inside one call.
///         Forge runs each call from a test as its own transaction, and the meter counts per transaction, so
///         the finish here shares whatever budget the burn left.
/// @dev The rounds are independent, so they add to the transaction's total without deepening any one chain
///      of operations, which has its own smaller cap.
contract ForkComputeBurner is ZamaEthereumConfig {
    function burnThenFinish(SoloHunt game, uint256 huntId, uint256 rounds) external {
        for (uint256 i = 0; i < rounds; ++i) {
            FHE.mul(FHE.asEuint64(uint64(2 * i + 1)), FHE.asEuint64(uint64(2 * i + 2)));
        }
        game.finish(huntId);
    }
}

/// @notice A player contract that starts a hunt as its own player and then, inside that same call, tries to
///         use each of the hunt's four secret handles three ways: allow itself, compute on it, and make it
///         public. Any grant the start lent the player, even one that lasts only for the transaction, would
///         let an attempt through. Each attempt is an external self-call, so a refusal is caught and recorded
///         without undoing the start. The same three attempts on the probe's own fee handle must pass, which
///         shows a refusal comes from the access list and not from a broken attempt.
contract GrantProbe is ZamaEthereumConfig {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint8 internal constant KIND_EUINT8 = 0;
    uint8 internal constant KIND_EBOOL = 1;
    uint8 internal constant KIND_EUINT64 = 2;

    SoloHunt public immutable game;
    IERC7984 public immutable token;
    ForkAmounts public immutable amounts;

    error OnlySelf();

    constructor(SoloHunt game_, IERC7984 token_, ForkAmounts amounts_) {
        game = game_;
        token = token_;
        amounts = amounts_;
    }

    /// @notice Starts the hunt and runs every attempt, all in this one call.
    /// @param huntsSlot The storage slot of the game's hunt mapping.
    /// @param foundOffset The slot of the found flag inside a stored hunt.
    /// @return huntId The hunt the probe started.
    /// @return handles Treasure, paid, winnings and found, in that order.
    /// @return refusals For each handle in that order, allowThis, one operation and makePubliclyDecryptable:
    ///         the whole revert data, so the test can read which handle and caller it names, or empty when
    ///         the attempt went through.
    /// @return control The same three attempts on the probe's own fee handle, true when each went through.
    function run(uint256 huntsSlot, uint256 foundOffset)
        external
        returns (uint256 huntId, bytes32[4] memory handles, bytes[12] memory refusals, bool[3] memory control)
    {
        euint64 fee = amounts.amount(game.ENTRY_FEE(), address(this));
        token.confidentialTransferAndCall(address(game), fee, "");
        huntId = game.liveHuntOf(address(this));

        (handles[0], handles[1], handles[2],,) = game.handlesOf(huntId);
        handles[3] = VM.load(address(game), bytes32(uint256(keccak256(abi.encode(huntId, huntsSlot))) + foundOffset));
        // The library checks a handle's type before every use, so each attempt must use the handle's own type
        // or it would be refused for the wrong reason.
        uint8[4] memory kinds = [KIND_EUINT8, KIND_EBOOL, KIND_EUINT64, KIND_EBOOL];
        for (uint256 i = 0; i < handles.length; ++i) {
            for (uint8 action = 0; action < 3; ++action) {
                (, bytes memory refusal) = _attempt(handles[i], kinds[i], action);
                refusals[3 * i + action] = refusal;
            }
        }
        for (uint8 action = 0; action < 3; ++action) {
            (bool went,) = _attempt(euint64.unwrap(fee), KIND_EUINT64, action);
            control[action] = went;
        }
    }

    /// @dev Self-call only. Action 0 asks the access list to allow this contract on `handle`, 1 runs one
    ///      operation on Zama's executor, 2 asks the access list to make `handle` decryptable by anyone.
    function tryUse(bytes32 handle, uint8 kind, uint8 action) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (kind == KIND_EUINT8) {
            euint8 v = euint8.wrap(handle);
            if (action == 0) FHE.allowThis(v);
            else if (action == 1) FHE.add(v, uint8(1));
            else FHE.makePubliclyDecryptable(v);
        } else if (kind == KIND_EBOOL) {
            ebool v = ebool.wrap(handle);
            if (action == 0) FHE.allowThis(v);
            else if (action == 1) FHE.not(v);
            else FHE.makePubliclyDecryptable(v);
        } else {
            euint64 v = euint64.wrap(handle);
            if (action == 0) FHE.allowThis(v);
            else if (action == 1) FHE.add(v, uint64(1));
            else FHE.makePubliclyDecryptable(v);
        }
    }

    function _attempt(bytes32 handle, uint8 kind, uint8 action) internal returns (bool went, bytes memory refusal) {
        try this.tryUse(handle, kind, action) {
            went = true;
        } catch (bytes memory reason) {
            refusal = reason;
        }
    }
}

contract ForkTest is Test {
    IERC7984ERC20Wrapper internal constant SEPOLIA_CUSDT =
        IERC7984ERC20Wrapper(0x4E7B06D78965594eB5EF5414c357ca21E1554491);
    IMintableERC20 internal constant SEPOLIA_USDT = IMintableERC20(0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0);
    uint256 internal constant SEPOLIA_CHAIN_ID = 11_155_111;
    uint64 internal constant CUSDT = 1_000_000;
    /// @dev The Sepolia deploy values: a dig window of about one hour, three epochs of reveal delay.
    uint64 internal constant SEPOLIA_DIG_WINDOW = 300;
    uint64 internal constant REVEAL_DELAY = 96;

    // `forge inspect SoloHunt storageLayout`: `_hunts` is slot 2. Inside a Hunt, player and the small fields
    // fill the first slot and the two block numbers the second, then one slot per handle in declaration order.
    uint256 internal constant HUNTS_SLOT = 2;
    uint256 internal constant TREASURE_OFFSET = 2;
    uint256 internal constant PAID_OFFSET = 3;
    uint256 internal constant FOUND_OFFSET = 4;
    uint256 internal constant WINNINGS_OFFSET = 5;

    /// @dev The access list's own refusals: SenderNotAllowed(address) from the ACL when asked to allow or to
    ///      publish, which names only the caller, and ACLNotAllowed(bytes32,address) from the executor when
    ///      asked to compute.
    bytes4 internal constant SENDER_NOT_ALLOWED = 0xd0d25976;
    bytes4 internal constant ACL_NOT_ALLOWED = 0x9de3392c;

    uint256 internal constant SEARCH_STEP = 1_000;
    uint256 internal constant SWEEP_START = 30_000;
    uint256 internal constant SWEEP_STEP = 5_000;
    uint256 internal constant SWEEP_PAST_LIMIT = 200_000;

    /// @dev At Zama's listed price for one encrypted 64-bit multiply, about 600,000, this is near twice the
    ///      20 million a transaction may spend. The search asserts the payout fails here.
    uint256 internal constant MAX_BURN_ROUNDS = 64;
    uint256 internal constant SMALL_BURN_ROUNDS = 2;

    string internal constant ENV_FILE = "../../.env";
    string internal constant RPC_KEY = "SEPOLIA_RPC_URL";
    string internal constant RPC_ALIAS = "sepolia";
    string internal constant FORK_BLOCK_KEY = "FORK_BLOCK";
    /// @dev Sepolia's gas rules today. This package compiles for cancun to match the Hardhat build, but Cancun
    ///      prices a new storage slot far below Amsterdam. Checked 15 November 2026: one live cUSDT transfer
    ///      uses 396,670 gas under Cancun rules and 1,114,130 under Amsterdam, and Sepolia's own gas estimate
    ///      agrees with the second.
    string internal constant SEPOLIA_RULES = "amsterdam";

    IZamaAcl internal acl;
    IZamaComputeMeter internal meter;
    SoloHunt internal game;
    Outfitter internal outfitter;
    ForkAmounts internal amounts;
    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        // Tracing stays paused while a configured endpoint is read and used, so its key never reaches a trace.
        vm.pauseTracing();
        string memory url = _configuredRpcUrl();
        if (bytes(url).length == 0) url = RPC_ALIAS;
        // The latest block by default. FORK_BLOCK pins an older block, which needs an archive RPC: the public
        // endpoint keeps only recent state.
        uint256 forkBlock = vm.envOr(FORK_BLOCK_KEY, uint256(0));
        if (forkBlock == 0) vm.createSelectFork(url);
        else vm.createSelectFork(url, forkBlock);
        vm.resumeTracing();
        assertEq(block.chainid, SEPOLIA_CHAIN_ID, "the fork is not Sepolia");
        IEvmRules(address(vm)).setEvmVersion(SEPOLIA_RULES);
        console.log("fork block", block.number);
        console.log("gas rules", SEPOLIA_RULES);

        CoprocessorConfig memory zama = ZamaConfig.getEthereumCoprocessorConfig();
        IZamaExecutor executor = IZamaExecutor(zama.CoprocessorAddress);
        acl = IZamaAcl(zama.ACLAddress);
        meter = IZamaComputeMeter(executor.getHCULimitAddress());
        _logVersion("ACL", zama.ACLAddress);
        _logVersion("FHEVMExecutor", zama.CoprocessorAddress);
        _logVersion("InputVerifier", executor.getInputVerifierAddress());
        _logVersion("KMSVerifier", zama.KMSVerifierAddress);
        _logVersion("HCULimit", executor.getHCULimitAddress());

        game = new SoloHunt(SEPOLIA_CUSDT, SEPOLIA_USDT, SEPOLIA_DIG_WINDOW, REVEAL_DELAY, owner);
        outfitter = new Outfitter(SEPOLIA_USDT, SEPOLIA_CUSDT, game);
        amounts = new ForkAmounts(address(SEPOLIA_CUSDT));
    }

    /// @dev [C3.2] The constructor's checks hold against the real tokens, and refuse a token cUSDT does
    ///      not wrap.
    function test_constructorChecksPassAgainstRealTokens() public {
        assertEq(SEPOLIA_CUSDT.underlying(), address(SEPOLIA_USDT), "cUSDT does not wrap the mock USDT");
        assertEq(IERC20Metadata(address(SEPOLIA_USDT)).decimals(), 6, "mock USDT decimals");
        assertEq(SEPOLIA_CUSDT.decimals(), 6, "cUSDT decimals");
        assertEq(SEPOLIA_CUSDT.rate(), 1, "wrap rate");
        assertEq(address(game.cusdt()), address(SEPOLIA_CUSDT), "game token");
        assertEq(address(game.usdt()), address(SEPOLIA_USDT), "game bank token");
        assertEq(game.digWindow(), SEPOLIA_DIG_WINDOW, "dig window");
        assertEq(game.revealDelay(), REVEAL_DELAY, "reveal delay");
        assertEq(address(outfitter.game()), address(game), "outfitter game");

        IERC20 notWrapped = IERC20(address(new TestUSDT()));
        vm.expectRevert(SoloHunt.WrongUnderlying.selector);
        new SoloHunt(SEPOLIA_CUSDT, notWrapped, SEPOLIA_DIG_WINDOW, REVEAL_DELAY, owner);
    }

    /// @dev [C10.1, C3.2] fundBank wraps exactly 100,000 freshly minted mock USDT into the bank and the
    ///      Outfitter keeps nothing; outfit leaves the player a cUSDT balance the real ACL lets them open.
    function test_outfitAndFundBankWithRealTokens() public {
        uint256 wrappedBefore = SEPOLIA_USDT.balanceOf(address(SEPOLIA_CUSDT));
        bytes32 outfitterBefore = _balanceHandle(address(outfitter));

        outfitter.fundBank();

        assertEq(game.depositsTotal(), 100_000 * uint256(CUSDT), "depositsTotal");
        assertEq(game.capacityLeft(), 1_000, "capacityLeft");
        assertEq(SEPOLIA_USDT.balanceOf(address(outfitter)), 0, "the Outfitter kept mock USDT");
        bytes32 outfitterAfter = _balanceHandle(address(outfitter));
        assertTrue(outfitterAfter == bytes32(0) || outfitterAfter == outfitterBefore, "the Outfitter got cUSDT");
        assertEq(
            SEPOLIA_USDT.balanceOf(address(SEPOLIA_CUSDT)) - wrappedBefore,
            100_000 * uint256(CUSDT),
            "cUSDT did not take exactly the deposit"
        );

        vm.prank(alice);
        outfitter.outfit();
        bytes32 balance = _balanceHandle(alice);
        assertTrue(balance != bytes32(0), "outfit left alice no cUSDT balance");
        assertTrue(acl.isAllowed(balance, alice), "the real ACL does not let alice use her balance");
    }

    /// @dev [C3.3, C3.4, C3.5] A paid start through the real cUSDT callback leaves every hunt secret usable by
    ///      the game alone, and the finish pays the player in one real cUSDT transfer without deferring it.
    function test_paidStartAndFinishOnRealToken() public {
        outfitter.fundBank();
        vm.prank(alice);
        outfitter.outfit();

        uint256 huntId = _paidStart(alice);

        (, SoloHunt.Stage stage,,,,,,) = game.huntOf(huntId);
        assertEq(uint256(stage), uint256(SoloHunt.Stage.Live), "the hunt is not live");
        (bytes32 treasure, bytes32 paid, bytes32 winnings,,) = game.handlesOf(huntId);
        bytes32 found = _foundOf(huntId, treasure, paid, winnings);

        bytes32[4] memory gameHandles = [treasure, paid, found, winnings];
        for (uint256 i = 0; i < gameHandles.length; ++i) {
            assertTrue(acl.isAllowed(gameHandles[i], address(game)), "the game may not use a hunt handle");
        }
        bytes32[3] memory secrets = [treasure, found, winnings];
        for (uint256 i = 0; i < secrets.length; ++i) {
            assertFalse(acl.isAllowed(secrets[i], alice), "the player may use a hunt secret");
            assertFalse(acl.isAllowed(secrets[i], stranger), "a stranger may use a hunt secret");
        }

        vm.recordLogs();
        vm.prank(alice);
        uint256 gasBefore = gasleft();
        game.finish(huntId);
        uint256 finishGas = gasBefore - gasleft();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        console.log("gas: finish with the cUSDT payout", finishGas);

        assertFalse(_finishDeferred(logs, huntId, alice), "HuntFinished says the payout was deferred");
        (,,,,, bool payoutPending,,) = game.huntOf(huntId);
        assertFalse(payoutPending, "the payout was deferred on the real token");
        _assertOnePayout(logs, alice);

        address fresh = makeAddr("fresh recipient");
        assertEq(_balanceHandle(fresh), bytes32(0), "the fresh recipient already holds cUSDT");
        console.log("gas: cUSDT transfer to a fresh address", _transferGas(alice, fresh));

        assertTrue(_balanceHandle(address(game)) != bytes32(0), "the game holds no cUSDT");
        console.log("gas: cUSDT transfer to an existing holder", _transferGas(alice, address(game)));
    }

    /// @dev [C3.3] Below the gas finish needs it refuses with PayoutOutOfGas; at or above it the payout is
    ///      made. No gas limit a caller can choose turns a payable finish into a deferred payout.
    function test_finishGasBoundaryOnRealToken() public {
        outfitter.fundBank();
        vm.prank(alice);
        outfitter.outfit();
        uint256 firstHunt = _paidStart(alice);
        vm.prank(alice);
        game.finish(firstHunt);

        uint256 huntId = _paidStart(alice);
        uint256 snapshot = vm.snapshotState();

        uint256 successLimit = _lowestSuccessLimit(snapshot, huntId);
        console.log("gas: lowest gas limit at which finish succeeds", successLimit);

        (bool belowOk, bytes memory belowReason) = _tryFinish(snapshot, huntId, successLimit - SEARCH_STEP);
        assertFalse(belowOk, "finish succeeded below the success limit");
        assertEq(belowReason, abi.encodeWithSelector(SoloHunt.PayoutOutOfGas.selector), "not PayoutOutOfGas");

        (uint256 paidRuns, uint256 refusedRuns) = _sweepForDeferral(snapshot, huntId, successLimit + SWEEP_PAST_LIMIT);
        console.log("sweep: runs that reverted", refusedRuns);
        console.log("sweep: runs that paid without deferral", paidRuns);
    }

    /// @dev [C3.3] After the dig window anyone may finish, and the payout still goes to the player.
    function test_strangerFinishAfterDeadlineOnRealToken() public {
        outfitter.fundBank();
        vm.prank(alice);
        outfitter.outfit();
        uint256 huntId = _paidStart(alice);
        (,,, uint64 startBlock,,,,) = game.huntOf(huntId);

        vm.roll(uint256(startBlock) + SEPOLIA_DIG_WINDOW + 1);
        vm.recordLogs();
        vm.prank(stranger);
        game.finish(huntId);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertFalse(_finishDeferred(logs, huntId, alice), "HuntFinished says the payout was deferred");
        _assertOnePayout(logs, alice);
    }

    /// @dev [C3.3] On Sepolia's real compute meter, a stranger who uses it up before finish cannot force a
    ///      deferral. The burn is sized by binary search on the live caps to the fewest rounds after which
    ///      finish no longer pays, and the measured compute of one round and of the payout must predict that
    ///      same number. At that size finish reverts with PayoutOutOfCompute, the hunt stays live, and a
    ///      plain finish then pays.
    function test_strangerWhoUsesUpTheComputeMeterCannotForceADeferral() public {
        uint256 huntId = _paidHuntPastDeadline();
        ForkComputeBurner burner = new ForkComputeBurner();
        uint256 snapshot = vm.snapshotState();

        uint256 txCap = meter.getMaxHCUPerTx();
        (uint256 perRound, uint256 payoutCompute) = _meterReadings(snapshot, burner, huntId);
        uint256 rounds = _fewestRoundsThatStopThePayout(snapshot, burner, huntId);
        console.log(
            string.concat(
                "compute meter calibration: rounds ",
                vm.toString(rounds),
                ", compute per round ",
                vm.toString(perRound),
                ", burn total ",
                vm.toString(rounds * perRound),
                " of the ",
                vm.toString(txCap),
                " a transaction may spend, payout needs ",
                vm.toString(payoutCompute),
                ", left after the burn ",
                vm.toString(txCap - rounds * perRound)
            )
        );
        assertLe(rounds * perRound, txCap, "the burn alone passes the meter's cap, so finish never ran");
        assertEq(rounds, (txCap - payoutCompute) / perRound + 1, "the measured compute does not explain where the payout stopped");

        vm.revertToState(snapshot);
        vm.recordLogs();
        vm.prank(stranger);
        try burner.burnThenFinish(game, huntId, rounds) {
            bool deferred = _finishDeferred(vm.getRecordedLogs(), huntId, alice);
            console.log("compute meter: the burn and the finish went through, payout deferred:", deferred);
            fail("a stranger who used up the compute meter finished the hunt");
        } catch (bytes memory reason) {
            console.log("compute meter: finish after the burn reverted with", vm.toString(abi.encodePacked(bytes4(reason))));
            assertEq(reason, abi.encodeWithSelector(SoloHunt.PayoutOutOfCompute.selector), "not PayoutOutOfCompute");
        }
        (, SoloHunt.Stage stage,,,, bool payoutPending,,) = game.huntOf(huntId);
        assertEq(uint256(stage), uint256(SoloHunt.Stage.Live), "the refused finish closed the hunt");
        assertFalse(payoutPending, "the refused finish left a payout pending");

        vm.recordLogs();
        vm.prank(stranger);
        game.finish(huntId);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertFalse(_finishDeferred(logs, huntId, alice), "the plain finish deferred the payout");
        (,,,,, payoutPending,,) = game.huntOf(huntId);
        assertFalse(payoutPending, "the plain finish left a payout pending");
        _assertOnePayout(logs, alice);
    }

    /// @dev [C3.3] Control: a burn far below the meter's cap, then finish in the same call, pays the player
    ///      without deferring, so the refusal above comes from the meter running out and not from the burner.
    function test_smallComputeBurnThenFinishPays() public {
        uint256 huntId = _paidHuntPastDeadline();
        ForkComputeBurner burner = new ForkComputeBurner();

        vm.recordLogs();
        vm.prank(stranger);
        burner.burnThenFinish(game, huntId, SMALL_BURN_ROUNDS);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertFalse(_finishDeferred(logs, huntId, alice), "HuntFinished says the payout was deferred");
        (,,,,, bool payoutPending,,) = game.huntOf(huntId);
        assertFalse(payoutPending, "the payout was deferred after a small burn");
        _assertOnePayout(logs, alice);
    }

    /// @dev [C3.5] Sending the wrong amount still opens a hunt, unpaid, and the game may use its paid flag.
    function test_unpaidStartOnRealToken() public {
        outfitter.fundBank();
        vm.prank(alice);
        outfitter.outfit();

        euint64 wholeBalance = SEPOLIA_CUSDT.confidentialBalanceOf(alice);
        vm.prank(alice);
        SEPOLIA_CUSDT.confidentialTransferAndCall(address(game), wholeBalance, "");

        uint256 huntId = game.liveHuntOf(alice);
        assertGt(huntId, 0, "start opened no hunt");
        (, SoloHunt.Stage stage,,,,,,) = game.huntOf(huntId);
        assertEq(uint256(stage), uint256(SoloHunt.Stage.Live), "the hunt is not live");
        (, bytes32 paid,,,) = game.handlesOf(huntId);
        assertTrue(acl.isAllowed(paid, address(game)), "the game may not use the paid flag");
    }

    /// @dev [C3.2] The live cUSDT refuses a wrap that would take its supply past its cap, which is what keeps
    ///      the bank from overflowing. The mock's public mint is tried first. When it cannot mint that much,
    ///      the reason is logged with the numbers, and the funder's mock USDT is written with forge-std's
    ///      deal instead: the refusal itself is still the live cUSDT's own code.
    function test_wrapPastSupplyCapRevertsOnRealToken() public {
        assertEq(SEPOLIA_CUSDT.rate(), 1, "wrap rate");
        (bool hasMax, uint256 maxSupply) = _readUint(address(SEPOLIA_CUSDT), "maxTotalSupply()");
        (bool hasInferred, uint256 inferred) = _readUint(address(SEPOLIA_CUSDT), "inferredTotalSupply()");
        _logUint("supply cap: cUSDT maxTotalSupply", hasMax, maxSupply);
        _logUint("supply cap: cUSDT inferredTotalSupply", hasInferred, inferred);

        uint256 cap = hasMax ? maxSupply : type(uint64).max;
        uint256 wrapped = hasInferred ? inferred : SEPOLIA_USDT.balanceOf(address(SEPOLIA_CUSDT));
        uint256 amount = cap - wrapped + 1;
        // Within 64 bits, so the wrap gets past its own amount cast and meets the supply check.
        assertLe(amount, type(uint64).max, "the wrap amount does not fit in 64 bits");
        console.log("supply cap: wrap amount that passes the cap, base units", amount);

        address funder = makeAddr("supply cap funder");
        try SEPOLIA_USDT.mint(funder, amount) {
            console.log("supply cap: mock USDT minted the whole amount through its public mint");
        } catch (bytes memory reason) {
            console.log("supply cap: mock USDT mint of that amount reverted with", vm.toString(abi.encodePacked(bytes4(reason))));
            _logWhyMintingIsImpossible(funder, amount, reason);
            deal(address(SEPOLIA_USDT), funder, amount, true);
            console.log("supply cap: funder's mock USDT written with deal instead, base units", amount);
        }
        assertEq(SEPOLIA_USDT.balanceOf(funder), amount, "the funder does not hold the wrap amount");

        bytes4 refusal;
        vm.startPrank(funder);
        SEPOLIA_USDT.approve(address(SEPOLIA_CUSDT), amount);
        try SEPOLIA_CUSDT.wrap(funder, amount) { }
        catch (bytes memory reason) {
            refusal = bytes4(reason);
        }
        vm.stopPrank();
        console.log("supply cap: wrap past the cap reverted with", vm.toString(abi.encodePacked(refusal)));
        assertEq(refusal, ERC7984ERC20Wrapper.ERC7984TotalSupplyOverflow.selector, "the wrap past the cap was not refused by the supply check");
        assertEq(SEPOLIA_USDT.balanceOf(address(SEPOLIA_CUSDT)), wrapped, "cUSDT took mock USDT on a refused wrap");
    }

    /// @dev [C1.2] On the real ACL and executor, the player gets no grant on treasure, paid, winnings or found
    ///      within the start transaction. Forge runs here with isolate on (foundry.toml), so each call from a
    ///      test is its own transaction: the start and all twelve attempts happen inside the probe's single
    ///      call. Each refusal must be the access list's own error naming the probe, and the handle too
    ///      where the error carries one.
    function test_playerGetsNoGrantInsideTheStartTransaction() public {
        outfitter.fundBank();
        GrantProbe probe = new GrantProbe(game, IERC7984(address(SEPOLIA_CUSDT)), amounts);
        vm.prank(address(probe));
        outfitter.outfit();

        (uint256 huntId, bytes32[4] memory handles, bytes[12] memory refusals, bool[3] memory control) =
            probe.run(HUNTS_SLOT, FOUND_OFFSET);

        assertGt(huntId, 0, "the probe's start opened no hunt");
        {
            (address player,,,,,,,) = game.huntOf(huntId);
            assertEq(player, address(probe), "the probe is not the hunt's player");
            (bytes32 treasure, bytes32 paid, bytes32 winnings,,) = game.handlesOf(huntId);
            assertEq(handles[0], treasure, "the probe tried another treasure handle");
            assertEq(handles[1], paid, "the probe tried another paid handle");
            assertEq(handles[2], winnings, "the probe tried another winnings handle");
            assertEq(handles[3], _foundOf(huntId, treasure, paid, winnings), "the probe tried another found handle");
        }

        string[3] memory controlNames = ["allowThis", "operation", "makePubliclyDecryptable"];
        for (uint256 a = 0; a < 3; ++a) {
            console.log("grant probe: own fee handle", controlNames[a], control[a] ? "went through" : "refused");
            assertTrue(control[a], "the probe could not use its own fee handle, so its attempts prove nothing");
        }
        string[4] memory names = ["treasure", "paid", "winnings", "found"];
        for (uint256 i = 0; i < names.length; ++i) {
            assertTrue(handles[i] != bytes32(0), "a hunt handle is empty");
            for (uint256 a = 0; a < 3; ++a) {
                _assertAccessListRefusal(names[i], controlNames[a], a, handles[i], refusals[3 * i + a], address(probe));
            }
        }
    }

    /// @dev Action 1 is the operation, refused by the executor with ACLNotAllowed(handle, probe). Actions 0
    ///      and 2 are refused by the ACL with SenderNotAllowed(probe). Both sides are ABI encodings, so any
    ///      other error, handle or caller fails, and so does an attempt that went through (empty data).
    function _assertAccessListRefusal(
        string memory name,
        string memory actionName,
        uint256 action,
        bytes32 handle,
        bytes memory refusal,
        address probe
    ) internal pure {
        string memory outcome = refusal.length == 0 ? "went through" : string.concat("refused ", vm.toString(refusal));
        console.log("grant probe:", string.concat(name, " ", actionName), outcome);
        assertTrue(refusal.length != 0, string.concat("the player used ", name, " with ", actionName));
        bytes memory expected = action == 1
            ? abi.encodeWithSelector(ACL_NOT_ALLOWED, handle, probe)
            : abi.encodeWithSelector(SENDER_NOT_ALLOWED, probe);
        assertEq(refusal, expected, string.concat(actionName, " on ", name, " was refused for a reason other than the access list"));
    }

    /// @dev Sends exactly ENTRY_FEE with transfer-and-call, the only way a hunt starts.
    function _paidStart(address player) internal returns (uint256 huntId) {
        euint64 fee = amounts.amount(game.ENTRY_FEE(), player);
        vm.prank(player);
        SEPOLIA_CUSDT.confidentialTransferAndCall(address(game), fee, "");
        huntId = game.liveHuntOf(player);
        assertGt(huntId, 0, "start opened no hunt");
    }

    /// @dev Binary search, to the nearest SEARCH_STEP, between a limit that fails and one that succeeds.
    function _lowestSuccessLimit(uint256 snapshot, uint256 huntId) internal returns (uint256) {
        uint256 low = SWEEP_START / SEARCH_STEP;
        uint256 high = 10_000_000 / SEARCH_STEP;
        (bool lowOk,) = _tryFinish(snapshot, huntId, low * SEARCH_STEP);
        (bool highOk,) = _tryFinish(snapshot, huntId, high * SEARCH_STEP);
        assertFalse(lowOk, "finish succeeded at the bottom of the search");
        assertTrue(highOk, "finish failed at the top of the search");
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            (bool ok,) = _tryFinish(snapshot, huntId, mid * SEARCH_STEP);
            if (ok) high = mid;
            else low = mid;
        }
        return high * SEARCH_STEP;
    }

    /// @dev Every SWEEP_STEP from SWEEP_START to `maxLimit` must either revert or pay without deferring.
    function _sweepForDeferral(uint256 snapshot, uint256 huntId, uint256 maxLimit)
        internal
        returns (uint256 paidRuns, uint256 refusedRuns)
    {
        for (uint256 limit = SWEEP_START; limit <= maxLimit; limit += SWEEP_STEP) {
            vm.recordLogs();
            (bool ok,) = _tryFinish(snapshot, huntId, limit);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (!ok) {
                ++refusedRuns;
                continue;
            }
            ++paidRuns;
            assertFalse(_finishDeferred(logs, huntId, alice), "a chosen gas limit deferred the payout");
            (,,,,, bool payoutPending,,) = game.huntOf(huntId);
            assertFalse(payoutPending, "a chosen gas limit left the payout pending");
        }
    }

    /// @dev Runs finish from the snapshot with exactly `gasLimit`, as the player.
    function _tryFinish(uint256 snapshot, uint256 huntId, uint256 gasLimit)
        internal
        returns (bool ok, bytes memory reason)
    {
        vm.revertToState(snapshot);
        vm.prank(alice);
        try game.finish{ gas: gasLimit }(huntId) {
            ok = true;
        } catch (bytes memory r) {
            reason = r;
        }
    }

    /// @dev A paid hunt for alice, with the chain rolled past its dig deadline so a stranger may finish it.
    function _paidHuntPastDeadline() internal returns (uint256 huntId) {
        outfitter.fundBank();
        vm.prank(alice);
        outfitter.outfit();
        huntId = _paidStart(alice);
        (,,, uint64 startBlock,,,,) = game.huntOf(huntId);
        vm.roll(uint256(startBlock) + SEPOLIA_DIG_WINDOW + 1);
    }

    /// @dev The meter keeps its running total in transient storage with no view for it, so this measures
    ///      what one burn round and the payout each spend from the meter's own rule instead: an operation is
    ///      refused only when it would take the total past the cap, so the smallest cap at which a call still
    ///      pays is exactly what that call spent. Measured on throwaway snapshots, with the caps lowered by
    ///      the ACL's owner through the meter's own setters; the proof itself runs on the live caps.
    function _meterReadings(uint256 snapshot, ForkComputeBurner burner, uint256 huntId)
        internal
        returns (uint256 perRound, uint256 payout)
    {
        payout = _computeSpent(snapshot, burner, huntId, 0);
        perRound = _computeSpent(snapshot, burner, huntId, 1) - payout;
        assertGt(perRound, 0, "one burn round spent nothing");
    }

    /// @dev Binary search for the smallest per-transaction cap at which `rounds` of burn and then finish pay.
    function _computeSpent(uint256 snapshot, ForkComputeBurner burner, uint256 huntId, uint256 rounds)
        internal
        returns (uint256)
    {
        // The last run of an earlier search leaves the meter capped low, so the live cap is read from the
        // snapshot.
        vm.revertToState(snapshot);
        uint256 low = 1;
        uint256 high = meter.getMaxHCUPerTx();
        assertFalse(_paysUnderCap(snapshot, burner, huntId, rounds, low), "finish paid under a cap of 1");
        assertTrue(_paysUnderCap(snapshot, burner, huntId, rounds, high), "finish did not pay under the live cap");
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            if (_paysUnderCap(snapshot, burner, huntId, rounds, mid)) high = mid;
            else low = mid;
        }
        return high;
    }

    /// @dev From the snapshot, lowers the per-transaction cap to `cap`, and the depth cap with it when it would
    ///      sit above, since the meter refuses a depth cap above the transaction cap. One chain's depth never
    ///      exceeds the transaction's total, so the transaction cap is the one that binds.
    function _paysUnderCap(uint256 snapshot, ForkComputeBurner burner, uint256 huntId, uint256 rounds, uint256 cap)
        internal
        returns (bool)
    {
        vm.revertToState(snapshot);
        address meterOwner = IZamaOwned(address(acl)).owner();
        bool lowerDepth = cap < meter.getMaxHCUDepthPerTx();
        vm.startPrank(meterOwner);
        if (lowerDepth) meter.setMaxHCUDepthPerTx(uint48(cap));
        meter.setMaxHCUPerTx(uint48(cap));
        vm.stopPrank();
        return _runBurnThenFinish(burner, huntId, rounds);
    }

    /// @dev Binary search between no burn, which must pay, and MAX_BURN_ROUNDS, which must not.
    function _fewestRoundsThatStopThePayout(uint256 snapshot, ForkComputeBurner burner, uint256 huntId)
        internal
        returns (uint256)
    {
        uint256 low = 0;
        uint256 high = MAX_BURN_ROUNDS;
        assertTrue(_burnThenFinishPays(snapshot, burner, huntId, low), "finish did not pay with no burn");
        assertFalse(_burnThenFinishPays(snapshot, burner, huntId, high), "finish still paid after the largest burn");
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            if (_burnThenFinishPays(snapshot, burner, huntId, mid)) low = mid;
            else high = mid;
        }
        return high;
    }

    function _burnThenFinishPays(uint256 snapshot, ForkComputeBurner burner, uint256 huntId, uint256 rounds)
        internal
        returns (bool)
    {
        vm.revertToState(snapshot);
        return _runBurnThenFinish(burner, huntId, rounds);
    }

    /// @dev The burn and the finish, sent by the stranger. True only when both went through and the payout
    ///      was made rather than deferred.
    function _runBurnThenFinish(ForkComputeBurner burner, uint256 huntId, uint256 rounds) internal returns (bool paid) {
        vm.recordLogs();
        vm.prank(stranger);
        try burner.burnThenFinish(game, huntId, rounds) {
            paid = !_finishDeferred(vm.getRecordedLogs(), huntId, alice);
        } catch { }
    }

    /// @dev Gas of one direct cUSDT transfer of `from`'s whole balance handle.
    function _transferGas(address from, address to) internal returns (uint256 used) {
        euint64 balance = SEPOLIA_CUSDT.confidentialBalanceOf(from);
        vm.prank(from);
        uint256 gasBefore = gasleft();
        SEPOLIA_CUSDT.confidentialTransfer(to, balance);
        used = gasBefore - gasleft();
    }

    /// @dev The found flag has no getter. The slots on both sides of it are checked against handlesOf first.
    function _foundOf(uint256 huntId, bytes32 treasure, bytes32 paid, bytes32 winnings)
        internal
        view
        returns (bytes32)
    {
        uint256 base = uint256(keccak256(abi.encode(huntId, HUNTS_SLOT)));
        assertEq(vm.load(address(game), bytes32(base + TREASURE_OFFSET)), treasure, "storage layout: treasure");
        assertEq(vm.load(address(game), bytes32(base + PAID_OFFSET)), paid, "storage layout: paid");
        assertEq(vm.load(address(game), bytes32(base + WINNINGS_OFFSET)), winnings, "storage layout: winnings");
        return vm.load(address(game), bytes32(base + FOUND_OFFSET));
    }

    function _finishDeferred(Vm.Log[] memory logs, uint256 huntId, address player)
        internal
        view
        returns (bool deferred)
    {
        uint256 seen;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter != address(game) || logs[i].topics[0] != SoloHunt.HuntFinished.selector) continue;
            assertEq(uint256(logs[i].topics[1]), huntId, "HuntFinished for another hunt");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), player, "HuntFinished names another player");
            deferred = abi.decode(logs[i].data, (bool));
            ++seen;
        }
        assertEq(seen, 1, "finish did not emit exactly one HuntFinished");
    }

    /// @dev Exactly one ConfidentialTransfer from the game, emitted by cUSDT itself, and it goes to `player`.
    function _assertOnePayout(Vm.Log[] memory logs, address player) internal view {
        uint256 found;
        for (uint256 i = 0; i < logs.length; ++i) {
            Vm.Log memory log = logs[i];
            if (log.emitter != address(SEPOLIA_CUSDT) || log.topics[0] != IERC7984.ConfidentialTransfer.selector) {
                continue;
            }
            if (address(uint160(uint256(log.topics[1]))) != address(game)) continue;
            assertEq(address(uint160(uint256(log.topics[2]))), player, "the payout went to someone else");
            ++found;
        }
        assertEq(found, 1, "finish did not make exactly one cUSDT payment");
    }

    function _balanceHandle(address account) internal view returns (bytes32) {
        return euint64.unwrap(SEPOLIA_CUSDT.confidentialBalanceOf(account));
    }

    /// @dev The mock's own revert names its per-call cap (MintAmountExceedsMax(requested, max)). The cost of
    ///      passing the cap that way is then measured from one real mint at the cap.
    function _logWhyMintingIsImpossible(address funder, uint256 amount, bytes memory reason) internal {
        if (reason.length != 68) {
            console.log("supply cap: the mint refusal does not name a per-call cap");
            return;
        }
        uint256 perCall;
        assembly ("memory-safe") {
            perCall := mload(add(reason, 68))
        }
        console.log("supply cap: mock USDT mint cap per call, base units", perCall);
        SEPOLIA_USDT.mint(funder, perCall);
        uint256 gasBefore = gasleft();
        SEPOLIA_USDT.mint(funder, perCall);
        uint256 mintGas = gasBefore - gasleft();
        uint256 calls = (amount + perCall - 1) / perCall;
        console.log("supply cap: minting past the cap through the public mint cannot run in one test");
        console.log("supply cap: mint calls it needs", calls);
        console.log("supply cap: gas of one mint at the cap", mintGas);
        console.log("supply cap: gas of all those mints", calls * mintGas);
        console.log("supply cap: full Sepolia blocks those mints fill", calls * mintGas / block.gaslimit);
    }

    /// @dev A call that reverts, or returns something other than one word, reads as absent.
    function _readUint(address target, string memory signature) internal view returns (bool ok, uint256 value) {
        bytes memory out;
        (ok, out) = target.staticcall(abi.encodeWithSignature(signature));
        ok = ok && out.length == 32;
        if (ok) value = abi.decode(out, (uint256));
    }

    function _logUint(string memory name, bool present, uint256 value) internal pure {
        if (present) console.log(name, value);
        else console.log(name, "none");
    }

    /// @dev A contract with no code, or whose call fails, has no version to report.
    function _logVersion(string memory name, address target) internal view {
        if (target.code.length == 0) {
            console.log(name, "none");
            return;
        }
        try IZamaVersioned(target).getVersion() returns (string memory version) {
            console.log(name, version);
        } catch {
            console.log(name, "none");
        }
    }

    /// @dev SEPOLIA_RPC_URL from the shell, else the same key in the project-root .env, else empty.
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
