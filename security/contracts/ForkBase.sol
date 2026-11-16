// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// The base of every fork test in this folder. Each test runs in a local EVM that reads Sepolia's state: the
// real, deployed SoloHunt and Outfitter at their live addresses, Zama's real cUSDT, mock USDT, access list,
// executor and compute meter. Nothing is broadcast and nothing on Sepolia changes. A fork has no coprocessor
// and no key holders, so no encrypted value can be opened here: what a fork proves is who may use which
// handle, which calls revert, what is emitted and what it costs.

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { FHE, euint64, externalEuint8 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { IMintableERC20 } from "soodu/interfaces/IMintableERC20.sol";
import { Outfitter } from "soodu/Outfitter.sol";
import { SoloHunt } from "soodu/SoloHunt.sol";

interface IZamaAcl {
    function isAllowed(bytes32 handle, address account) external view returns (bool);
    function persistAllowed(bytes32 handle, address account) external view returns (bool);
    function isAllowedForDecryption(bytes32 handle) external view returns (bool);
    function allow(bytes32 handle, address account) external;
    function allowTransient(bytes32 handle, address account) external;
    function allowForDecryption(bytes32[] calldata handlesList) external;
    function cleanTransientStorage() external;
    function owner() external view returns (address);
}

interface IZamaExecutor {
    function getInputVerifierAddress() external view returns (address);
    function getHCULimitAddress() external view returns (address);
}

interface IZamaMeter {
    function getMaxHCUPerTx() external view returns (uint48);
    function getMaxHCUDepthPerTx() external view returns (uint48);
    function setMaxHCUPerTx(uint48 maxHCUPerTx) external;
    function setMaxHCUDepthPerTx(uint48 maxHCUDepthPerTx) external;
}

/// @dev The live cUSDT, as far as these tests call it. Handles are passed as bytes32.
interface ICusdt {
    function confidentialBalanceOf(address account) external view returns (bytes32);
    function confidentialTransfer(address to, bytes32 amount) external returns (bytes32);
    function confidentialTransferAndCall(address to, bytes32 amount, bytes calldata data) external returns (bytes32);
    function confidentialTransferFromAndCall(address from, address to, bytes32 amount, bytes calldata data) external returns (bytes32);
    function setOperator(address operator, uint48 until) external;
    function isOperator(address holder, address spender) external view returns (bool);
    function wrap(address to, uint256 amount) external returns (bytes32);
    function underlying() external view returns (address);
    function owner() external view returns (address);
    function paused() external view returns (bool);
}

/// @dev A Forge cheatcode that forge-std 1.11.0 does not declare yet.
interface IEvmRules {
    function setEvmVersion(string calldata evm) external;
}

/// @notice Makes a cUSDT amount a fork player may spend without an input proof: a plain encryption on Zama's
///         real executor, allowed to the player and to the token, the two rights a real input proof gives.
contract AmountMaker is ZamaEthereumConfig {
    address public immutable token;

    constructor(address token_) {
        token = token_;
    }

    function amount(uint64 value, address to) external returns (bytes32) {
        euint64 h = FHE.asEuint64(value);
        FHE.allowThis(h);
        FHE.allow(h, to);
        FHE.allow(h, token);
        return euint64.unwrap(h);
    }
}

abstract contract ForkBase is Test {
    uint256 internal constant SEPOLIA_CHAIN_ID = 11_155_111;
    /// @dev Impl.sol COPROCESSOR_CONFIG_LOCATION in @fhevm/solidity 0.13.4.
    uint256 internal constant CONFIG_SLOT = 0x9e7b61f58c47dc699ac88507c4f5bb9f121c03808c5676a8078fe583e4649700;
    // `forge inspect SoloHunt storageLayout`: owner 0, pending owner and paused 1, _hunts 2, liveHuntOf 3,
    // huntCount 4, depositsTotal 5. Inside a Hunt: packed fields 0, block numbers 1, then one slot per handle.
    uint256 internal constant HUNTS_SLOT = 2;
    uint256 internal constant HUNT_COUNT_SLOT = 4;
    uint256 internal constant DEPOSITS_SLOT = 5;
    uint256 internal constant TREASURE_OFFSET = 2;
    uint256 internal constant FOUND_OFFSET = 4;
    uint64 internal constant CUSDT_UNIT = 1_000_000;

    SoloHunt internal game;
    Outfitter internal outfitter;
    ICusdt internal cusdt;
    IMintableERC20 internal usdt;
    IZamaAcl internal acl;
    IZamaMeter internal meter;
    address internal executor;
    address internal gameOwner;
    AmountMaker internal amounts;

    address internal alice;
    bytes32[] internal aliceSquares;
    bytes internal aliceProof;
    address internal stranger = makeAddr("soodu-security-stranger");

    function setUp() public virtual {
        // Tracing stays paused while the endpoint is read and used, so it never reaches a trace.
        vm.pauseTracing();
        vm.createSelectFork(vm.envString("SEPOLIA_RPC_URL"));
        vm.resumeTracing();
        require(block.chainid == SEPOLIA_CHAIN_ID, "not Sepolia: this audit runs nowhere else");
        // Sepolia prices new storage far above the cancun rules this folder compiles for.
        IEvmRules(address(vm)).setEvmVersion("amsterdam");

        game = SoloHunt(vm.envAddress("SOODU_GAME"));
        outfitter = Outfitter(vm.envAddress("SOODU_OUTFITTER"));
        cusdt = ICusdt(vm.envAddress("SOODU_CUSDT"));
        usdt = IMintableERC20(vm.envAddress("SOODU_USDT"));
        require(address(game).code.length > 0 && address(outfitter).code.length > 0, "targets have no code on the fork");
        require(address(game.cusdt()) == address(cusdt) && address(game.usdt()) == address(usdt), "the game is not wired to these tokens");
        require(address(outfitter.game()) == address(game), "the Outfitter is not wired to this game");
        gameOwner = game.owner();

        acl = IZamaAcl(address(uint160(uint256(vm.load(address(game), bytes32(CONFIG_SLOT))))));
        executor = address(uint160(uint256(vm.load(address(game), bytes32(CONFIG_SLOT + 1)))));
        meter = IZamaMeter(IZamaExecutor(executor).getHCULimitAddress());
        amounts = new AmountMaker(address(cusdt));

        alice = vm.envOr("FORK_ALICE", address(0));
        if (alice != address(0)) {
            aliceSquares = vm.envBytes32("FORK_ALICE_SQUARES", ",");
            aliceProof = vm.envBytes("FORK_ALICE_PROOF");
        }
        emit log_named_uint("fork block", block.number);
    }

    function _stage(uint256 huntId) internal view returns (SoloHunt.Stage stage) {
        (, stage,,,,,,) = game.huntOf(huntId);
    }

    function _pending(uint256 huntId) internal view returns (bool pending) {
        (,,,,, pending,,) = game.huntOf(huntId);
    }

    function _digs(uint256 huntId) internal view returns (uint8 digs) {
        (,, digs,,,,,) = game.huntOf(huntId);
    }

    function _startBlock(uint256 huntId) internal view returns (uint64 startBlock) {
        (,,, startBlock,,,,) = game.huntOf(huntId);
    }

    function _finishBlock(uint256 huntId) internal view returns (uint64 finishBlock) {
        (,,,, finishBlock,,,) = game.huntOf(huntId);
    }

    function _huntSlot(uint256 huntId, uint256 offset) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode(huntId, HUNTS_SLOT))) + offset);
    }

    function _foundOf(uint256 huntId) internal view returns (bytes32) {
        (bytes32 treasure,,,,) = game.handlesOf(huntId);
        require(vm.load(address(game), _huntSlot(huntId, TREASURE_OFFSET)) == treasure, "hunt storage layout moved");
        return vm.load(address(game), _huntSlot(huntId, FOUND_OFFSET));
    }

    function _outfit(address player) internal {
        vm.prank(player);
        outfitter.outfit();
    }

    /// @dev Starts a hunt for `player` through the real cUSDT callback with a plain-encrypted fee.
    function _start(address player, uint64 fee) internal returns (uint256 huntId) {
        bytes32 handle = amounts.amount(fee, player);
        vm.prank(player);
        cusdt.confidentialTransferAndCall(address(game), handle, "");
        huntId = game.liveHuntOf(player);
        require(huntId != 0, "the start made no live hunt");
    }

    /// @dev Outfits alice and starts a paid hunt for her. Alice is the address the relayer signed inputs for.
    function _alicePaidHunt() internal returns (uint256 huntId) {
        require(alice != address(0), "FORK_ALICE inputs are missing");
        _outfit(alice);
        huntId = _start(alice, 5 * CUSDT_UNIT);
    }

    function _aliceDig(uint256 huntId, uint256 which) internal {
        vm.prank(alice);
        game.dig(huntId, _external(aliceSquares[which]), aliceProof);
    }

    function _external(bytes32 handle) internal pure returns (externalEuint8) {
        return externalEuint8.wrap(handle);
    }

    function _selector(bytes memory reason) internal pure returns (bytes4 selector) {
        if (reason.length >= 4) selector = bytes4(reason);
    }
}
