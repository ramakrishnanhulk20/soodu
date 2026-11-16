// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { IMintableERC20 } from "./interfaces/IMintableERC20.sol";
import { SoloHunt } from "./SoloHunt.sol";

/// @title Outfitter
/// @author Soodu
/// @notice Hands out free test money in one transaction: 100 cUSDT to a player, or 100,000 cUSDT to the
///         game's bank. It mints mock USDT, which has a public mint, and wraps it straight away.
/// @dev Holds no tokens after any call: everything it mints in a call is pulled by cUSDT or the game in
///      the same call, at a wrap rate of 1 that the game checked at deploy.
contract Outfitter is ReentrancyGuard {
    /// @notice cUSDT one outfit call gives the caller: 100 cUSDT in base units.
    uint64 public constant OUTFIT_AMOUNT = 100_000_000;
    /// @notice cUSDT one fundBank call adds to the game's bank: 100,000 cUSDT in base units.
    uint256 public constant BANK_AMOUNT = 100_000_000_000;

    /// @notice Mock USDT, which has a public mint.
    IMintableERC20 public immutable usdt;
    /// @notice The cUSDT wrapper over usdt.
    IERC7984ERC20Wrapper public immutable cusdt;
    /// @notice The game whose bank fundBank tops up.
    SoloHunt public immutable game;

    /// @notice A player received OUTFIT_AMOUNT of fresh cUSDT.
    /// @param player The caller, who received it.
    event Outfitted(address indexed player);
    /// @notice The game's bank received BANK_AMOUNT of fresh cUSDT.
    /// @param funder The caller.
    event BankFunded(address indexed funder);

    error WrongUnderlying();
    error WrongGame();

    /// @notice Fixes the two tokens and the game for the life of the contract.
    /// @dev Reverts with WrongUnderlying unless cUSDT wraps `usdt_`, and WrongGame unless the game is paid
    ///      in `cusdt_`.
    /// @param usdt_ Mock USDT, with a public mint.
    /// @param cusdt_ The cUSDT wrapper over `usdt_`.
    /// @param game_ The game whose bank fundBank tops up.
    constructor(IMintableERC20 usdt_, IERC7984ERC20Wrapper cusdt_, SoloHunt game_) {
        if (cusdt_.underlying() != address(usdt_)) revert WrongUnderlying();
        if (address(game_.cusdt()) != address(cusdt_)) revert WrongGame();
        usdt = usdt_;
        cusdt = cusdt_;
        game = game_;
    }

    /// @notice Gives the caller OUTFIT_AMOUNT (100 cUSDT) of fresh test money.
    /// @dev Reverts with the token's error when the mint or the wrap fails. Emits Outfitted.
    function outfit() external nonReentrant {
        usdt.mint(address(this), OUTFIT_AMOUNT);
        SafeERC20.forceApprove(usdt, address(cusdt), OUTFIT_AMOUNT);
        cusdt.wrap(msg.sender, OUTFIT_AMOUNT);
        emit Outfitted(msg.sender);
    }

    /// @notice Adds BANK_AMOUNT (100,000 cUSDT) of fresh test money to the game's bank.
    /// @dev Reverts with the token's or the game's error when the mint or the deposit fails, for example
    ///      when the wrap would pass cUSDT's 64-bit total supply. Emits BankFunded.
    function fundBank() external nonReentrant {
        usdt.mint(address(this), BANK_AMOUNT);
        SafeERC20.forceApprove(usdt, address(game), BANK_AMOUNT);
        game.fund(BANK_AMOUNT);
        emit BankFunded(msg.sender);
    }
}
