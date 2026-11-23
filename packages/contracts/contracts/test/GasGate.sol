// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

/// @title GasGate
/// @notice A test helper for the Privy gas probe only. The probe's script needs a Privy app secret, so it is
///         kept outside this repository.
///         It answers one question on Sepolia: how much gas does a Privy sponsored send hand to the
///         player's call. It holds no money and guards nothing, so anyone may call it. Never part of the
///         game.
contract GasGate {
    /// @dev The next storage key `burn` writes. Every call starts where the last one stopped, so each
    ///      write lands on a slot that has never been set and costs the full price of a new slot.
    uint256 private _nextSlot;

    mapping(uint256 slot => uint256 value) private _filled;

    /// @notice The call got through. `minGas` is 0 when the call was a `burn`.
    event Passed(uint256 gasLeft, uint256 minGas);

    /// @notice Fewer than `minGas` units of gas were left when the call arrived.
    error TooLittleGas(uint256 gasLeft, uint256 minGas);

    /// @notice Checks that the call arrived with at least `minGas` gas left, the way SoloHunt.finish
    ///         checks before it pays.
    /// @dev Reverts with TooLittleGas(gasLeft, minGas) when gasleft() is below `minGas`. Emits Passed
    ///      with the gas left on arrival otherwise.
    /// @param minGas The gas the call must still have.
    function need(uint256 minGas) external {
        uint256 left = gasleft();
        if (left < minGas) revert TooLittleGas(left, minGas);
        emit Passed(left, minGas);
    }

    /// @notice Writes `slots` storage slots that have never been written, one write each, so the call
    ///         really spends gas (about 22,100 per slot).
    /// @dev The loop is bounded by the caller's own gas: a count too large simply runs out of gas and
    ///      reverts, and no one else's call is affected. Emits Passed(gasleft(), 0) at the end.
    /// @param slots How many fresh slots to write.
    function burn(uint256 slots) external {
        uint256 first = _nextSlot;
        uint256 end = first + slots;
        for (uint256 slot = first; slot < end; ++slot) {
            _filled[slot] = 1;
        }
        _nextSlot = end;
        emit Passed(gasleft(), 0);
    }
}
