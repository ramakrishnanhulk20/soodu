// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, ebool, euint8 } from "@fhevm/solidity/lib/FHE.sol";

/// @title SooduClue
/// @author Soodu
/// @notice The one clue rule of the hunt, in plain and in encrypted form.
/// @dev A square is one byte: column in the low 4 bits, row in the high 4 bits, so all 256 values are
///      valid squares on a 16 by 16 grid. The clue is set by the Manhattan distance d between the
///      treasure and the dug square: d 0 gives HIT (5), d 1 gives 4, up to 3 gives 3, up to 6 gives 2,
///      up to 10 gives 1, anything further gives 0.
library SooduClue {
    uint8 internal constant HIT = 5;

    /// @notice The clue a dig on `square` gets when the treasure is on `treasure`.
    /// @dev Never reverts.
    /// @param treasure The treasure square.
    /// @param square The dug square.
    /// @return clue The clue level, 0 to 5.
    function plain(uint8 treasure, uint8 square) internal pure returns (uint8 clue) {
        uint8 d = _plainGap(treasure & 0x0F, square & 0x0F) + _plainGap(treasure >> 4, square >> 4);
        if (d == 0) return HIT;
        if (d <= 1) return 4;
        if (d <= 3) return 3;
        if (d <= 6) return 2;
        if (d <= 10) return 1;
        return 0;
    }

    /// @notice The encrypted twin of `plain`, plus whether the dig hit the treasure.
    /// @dev Every input runs the same operations, so the transaction's shape says nothing about the
    ///      squares. The returned handles are allowed only transiently to the calling contract.
    /// @param treasure The encrypted treasure square.
    /// @param square The encrypted dug square.
    /// @return clue The encrypted clue level, 0 to 5.
    /// @return hit Encrypted true when the distance is 0.
    function encrypted(euint8 treasure, euint8 square) internal returns (euint8 clue, ebool hit) {
        euint8 d = FHE.add(
            _encryptedGap(FHE.and(treasure, 0x0F), FHE.and(square, 0x0F)),
            _encryptedGap(FHE.shr(treasure, 4), FHE.shr(square, 4))
        );

        euint8 sum = FHE.asEuint8(FHE.le(d, 1));
        sum = FHE.add(sum, FHE.asEuint8(FHE.le(d, 3)));
        sum = FHE.add(sum, FHE.asEuint8(FHE.le(d, 6)));
        sum = FHE.add(sum, FHE.asEuint8(FHE.le(d, 10)));

        hit = FHE.eq(d, 0);
        clue = FHE.select(hit, FHE.asEuint8(HIT), sum);
    }

    /// @dev Larger minus smaller on one axis. Both differences are computed so the shape stays fixed; the
    ///      one that would wrap is always the one select throws away.
    function _encryptedGap(euint8 a, euint8 b) private returns (euint8) {
        return FHE.select(FHE.ge(a, b), FHE.sub(a, b), FHE.sub(b, a));
    }

    function _plainGap(uint8 a, uint8 b) private pure returns (uint8) {
        return a >= b ? a - b : b - a;
    }
}
