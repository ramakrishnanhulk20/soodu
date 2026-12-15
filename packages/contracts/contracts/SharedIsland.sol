// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, ebool, euint8, euint32, euint64, externalEuint8 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaEthereumConfig } from "@fhevm/solidity/config/ZamaConfig.sol";
import { IERC7984Receiver } from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import { IERC7984ERC20Wrapper } from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IERC20Metadata } from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { SooduClue } from "./lib/Clue.sol";
import { IHCULimitErrors } from "./interfaces/IHCULimitErrors.sol";

/// @title SharedIsland
/// @author Soodu
/// @notice A race for one treasure on a 16 by 16 grid. Each round buries one treasure for everybody, drawn
///         by Zama's encrypted random generator. A player sends 5 cUSDT with transfer-and-call to buy a
///         book of six shovels, digs encrypted squares, and privately opens a clue after each dig. Nine
///         tenths of every counted fee goes into the round's pot and one tenth into the next round's. The
///         first counted dig on the treasure square wins the whole pot, and the next round opens.
/// @dev The contract never learns in the clear whether a dig hit. It keeps an encrypted marker per round:
///      zero while the treasure is unfound, then the number of the book that found it. The marker and the
///      pot are publicly decryptable after every move, so anyone can read them through Zama's relayer and
///      anyone can settle a won round with the key holders' signed marker. There is no bank: the contract
///      pays out only sums of what it received. The owner can pause new books and new rounds and return
///      plain ERC-20 tokens sent by mistake; the owner cannot move a pot.
contract SharedIsland is ZamaEthereumConfig, IERC7984Receiver, Ownable2Step, Pausable, ReentrancyGuard {
    enum Stage {
        None,
        Open,
        Won,
        RevealRequested,
        Revealed
    }

    struct Round {
        Stage stage;
        bool payoutPending;
        uint8 clearTreasure;
        uint32 winningBook;
        uint32 books;
        uint64 openBlock;
        uint64 settleBlock;
        address winner;
        euint8 treasure;
        euint32 marker;
        euint64 pot;
    }

    struct Book {
        address player;
        uint64 round;
        uint8 digs;
        bool published;
        ebool counted;
        euint8[6] squares;
        euint8[6] clues;
        euint32[6] markers;
    }

    /// @notice The price of a book in cUSDT base units (6 decimals): 5 cUSDT.
    uint64 public constant ENTRY_FEE = 5_000_000;
    /// @notice The part of a counted fee that goes into the round's pot: 4.5 cUSDT.
    uint64 public constant POT_SHARE = 4_500_000;
    /// @notice The part of a counted fee set aside for the next round's pot: 0.5 cUSDT.
    uint64 public constant NEXT_SHARE = 500_000;
    /// @notice Digs each book gets.
    uint8 public constant SHOVELS = 6;
    /// @notice The clue every dig of an uncounted book gets. It lies outside 0 to 5 so it can never be read
    ///         as a real clue level.
    uint8 public constant UNCOUNTED_CLUE = 7;
    /// @notice Three epochs. A block that opens its epoch is final 64 slots later, one in slot k = 1 to 31
    ///         after 96 - k, and blocks never outrun slots, so a round's treasure is never public while its
    ///         settle could reorg.
    uint64 public constant MIN_REVEAL_DELAY = 96;
    /// @notice The most one sponsor call may add to a pot: 100,000 cUSDT in base units.
    uint256 public constant MAX_SPONSOR_PER_CALL = 100_000_000_000;
    /// @notice Gas handed to cUSDT for the payout at settle: about 2.7 times the 1.13M one transfer to a
    ///         new holder cost on Sepolia in November 2026, as headroom for a token upgrade or repricing.
    uint256 public constant PAYOUT_GAS = 3_000_000;

    /// @notice The cUSDT wrapper the island is paid and pays in, fixed at deploy.
    IERC7984ERC20Wrapper public immutable cusdt;
    /// @notice The mock USDT that cUSDT wraps, used only to sponsor a pot.
    IERC20 public immutable usdt;
    /// @notice Blocks after a settle before that round's treasure may be made public.
    uint64 public immutable revealDelay;

    mapping(uint256 roundId => Round) private _rounds;
    mapping(uint32 bookId => Book) private _books;
    /// @notice Rounds ever opened. Round ids run from 1 to this number.
    uint256 public roundCount;
    /// @notice The round that is open, or zero when none is.
    uint256 public openRoundId;
    /// @notice Books ever bought. Book ids run from 1 to this number.
    uint32 public bookCount;
    euint64 private _nextPot;

    /// @notice A round opened with a new treasure.
    /// @param roundId The new round.
    /// @param pot The handle of the encrypted pot it starts with, which anyone can decrypt.
    event RoundOpened(uint256 indexed roundId, bytes32 pot);
    /// @notice A player bought a book. It says nothing about whether the fee was counted; the pot does.
    /// @param roundId The round the book digs in.
    /// @param bookId The new book.
    /// @param player The player.
    /// @param pot The handle of the pot after this book, which anyone can decrypt.
    event BookBought(uint256 indexed roundId, uint32 indexed bookId, address indexed player, bytes32 pot);
    /// @notice A player dug a square.
    /// @param roundId The round.
    /// @param bookId The book.
    /// @param digIndex The zero-based index of this dig in its book.
    /// @param clue The handle of the encrypted clue, which only the player can open.
    /// @param marker The handle of the round's marker after this dig, which anyone can decrypt: zero
    ///        while the treasure is unfound, then the number of the book that found it.
    event Dug(uint256 indexed roundId, uint32 indexed bookId, uint8 digIndex, bytes32 clue, bytes32 marker);
    /// @notice A round closed and its pot was sent to the winner, or kept for claimPayout.
    /// @param roundId The round.
    /// @param winningBook The book whose dig found the treasure first.
    /// @param winner The player of that book, who is always the one paid.
    /// @param payoutDeferred True when the payment failed and waits for claimPayout.
    event RoundWon(uint256 indexed roundId, uint32 indexed winningBook, address indexed winner, bool payoutDeferred);
    /// @notice A pot whose payment failed at settle was sent.
    /// @param roundId The round.
    event PayoutClaimed(uint256 indexed roundId);
    /// @notice A round's treasure became decryptable by anyone.
    /// @param roundId The round.
    /// @param treasure The treasure handle to decrypt.
    event RevealRequested(uint256 indexed roundId, bytes32 treasure);
    /// @notice The clear treasure square was recorded against a proof signed by Zama's key holders.
    /// @param roundId The round.
    /// @param square The treasure square, column in the low 4 bits and row in the high 4 bits.
    event TreasureRevealed(uint256 indexed roundId, uint8 square);
    /// @notice A player made a whole book decryptable by anyone.
    /// @param bookId The book.
    event BookPublished(uint32 indexed bookId);
    /// @notice Someone added to the open round's pot.
    /// @param roundId The round.
    /// @param sponsor The account the mock USDT came from.
    /// @param amount The amount added, in base units.
    /// @param pot The handle of the pot after the deposit, which anyone can decrypt.
    event Sponsored(uint256 indexed roundId, address indexed sponsor, uint256 amount, bytes32 pot);
    /// @notice The owner returned a plain ERC-20 token sent to the island by mistake.
    /// @param token The token.
    /// @param to The receiver.
    /// @param amount The amount, in the token's base units.
    event ERC20Rescued(address indexed token, address indexed to, uint256 amount);

    error WrongUnderlying();
    error WrongDecimals();
    error WrongRate();
    error RevealDelayTooShort();
    error RoundAlreadyOpen();
    error NotToken();
    error OperatorNotAllowed();
    error BadPlayer();
    error DataNotEmpty();
    error NoOpenRound();
    error UnknownBook();
    error NotPlayer();
    error RoundNotOpen();
    error NoShovelsLeft();
    error EmptyProof();
    error NoSuchDig();
    error NotWon();
    error NoPayoutPending();
    error NotSettled();
    error RevealTooEarly();
    error NotRevealRequested();
    error NotRevealed();
    error AlreadyPublished();
    error BadAmount();
    error ZeroRecipient();
    error CusdtNotRescuable();
    error UnknownRound();
    error PayoutOutOfGas();
    error PayoutOutOfCompute();
    error RenounceDisabled();

    /// @notice Fixes the tokens and the reveal delay for the life of the contract. It opens no round:
    ///         openRound does, so there is one way to open a round.
    /// @dev Reverts with WrongUnderlying unless cUSDT wraps exactly `usdt_`, WrongDecimals unless both
    ///      tokens have 6 decimals, WrongRate unless one mock USDT unit wraps into one cUSDT unit,
    ///      RevealDelayTooShort below MIN_REVEAL_DELAY, and with Ownable's OwnableInvalidOwner when
    ///      `owner_` is the zero address.
    /// @param cusdt_ The cUSDT wrapper the island is paid and pays in.
    /// @param usdt_ The plain token cUSDT wraps, used only to sponsor a pot.
    /// @param revealDelay_ Blocks after a settle before that round's treasure may be made public.
    /// @param owner_ The account that may pause new books and rounds and return stray ERC-20 tokens.
    constructor(IERC7984ERC20Wrapper cusdt_, IERC20 usdt_, uint64 revealDelay_, address owner_) Ownable(owner_) {
        if (cusdt_.underlying() != address(usdt_)) revert WrongUnderlying();
        if (IERC20Metadata(address(usdt_)).decimals() != 6) revert WrongDecimals();
        if (cusdt_.decimals() != 6) revert WrongDecimals();
        if (cusdt_.rate() != 1) revert WrongRate();
        if (revealDelay_ < MIN_REVEAL_DELAY) revert RevealDelayTooShort();

        cusdt = cusdt_;
        usdt = usdt_;
        revealDelay = revealDelay_;
    }

    /// @notice Opens a round when none is open: a new treasure, an empty marker, and a pot equal to what
    ///         earlier rounds set aside. Anyone may call. A settle opens the next round itself, so this
    ///         is needed only for the first round and after a settle made while paused.
    /// @dev Reverts with EnforcedPause while paused and RoundAlreadyOpen when a round is open. Emits
    ///      RoundOpened.
    function openRound() external whenNotPaused {
        if (openRoundId != 0) revert RoundAlreadyOpen();
        _open();
    }

    /// @notice Buys a book of six shovels for `from` in the open round when cUSDT reports that `from` sent
    ///         this contract cUSDT with transfer-and-call. The book is counted only if the amount moved is
    ///         exactly ENTRY_FEE and the round's treasure is still unfound; the returned encrypted flag
    ///         tells cUSDT to keep the payment (counted) or refund it (not counted). A counted fee adds
    ///         POT_SHARE to the pot and NEXT_SHARE to the next round's pot.
    /// @dev Called only by cUSDT. Spends nothing and calls nothing outside Zama's protocol. Reverts, in
    ///      this order, with NotToken when the caller is not cUSDT, OperatorNotAllowed when the transfer
    ///      was made by an operator, BadPlayer when `from` is zero or this contract, DataNotEmpty when
    ///      `data` is not empty, EnforcedPause while paused, NoOpenRound when no round is open, and with
    ///      a panic after 4,294,967,295 books. Emits BookBought with the new pot handle.
    /// @param operator The account that called cUSDT; must be `from`.
    /// @param from The player.
    /// @param amount The encrypted amount cUSDT actually moved, which may be zero.
    /// @param data Must be empty.
    /// @return The encrypted counted flag, the same handle the book stores.
    function onConfidentialTransferReceived(
        address operator,
        address from,
        euint64 amount,
        bytes calldata data
    ) external nonReentrant returns (ebool) {
        if (msg.sender != address(cusdt)) revert NotToken();
        if (operator != from) revert OperatorNotAllowed();
        if (from == address(0) || from == address(this)) revert BadPlayer();
        if (data.length != 0) revert DataNotEmpty();
        _requireNotPaused();
        uint256 roundId = openRoundId;
        if (roundId == 0) revert NoOpenRound();

        uint32 bookId = ++bookCount;
        Round storage r = _rounds[roundId];

        // A fee that lands after the winning dig and before the settle is not counted, so cUSDT sends
        // it back: nobody pays into a pot that is already won.
        ebool counted = FHE.and(FHE.eq(amount, ENTRY_FEE), FHE.eq(r.marker, uint32(0)));
        euint64 pot = FHE.add(r.pot, FHE.select(counted, FHE.asEuint64(POT_SHARE), FHE.asEuint64(0)));
        euint64 nextPot = FHE.add(_nextPot, FHE.select(counted, FHE.asEuint64(NEXT_SHARE), FHE.asEuint64(0)));
        FHE.allowThis(counted);
        FHE.allowThis(pot);
        FHE.allowThis(nextPot);
        FHE.makePubliclyDecryptable(pot);

        Book storage b = _books[bookId];
        b.player = from;
        b.round = uint64(roundId);
        b.counted = counted;
        r.pot = pot;
        ++r.books;
        _nextPot = nextPot;

        // cUSDT reads the flag to decide the refund, within this transaction only.
        FHE.allowTransient(counted, msg.sender);

        emit BookBought(roundId, bookId, from, FHE.toBytes32(pot));
        return counted;
    }

    /// @notice Digs one encrypted square with a book. The encrypted clue is stored and only the player can
    ///         open it. The first counted dig on the treasure writes the book's number into the round's
    ///         marker; every other dig leaves the marker as it was.
    /// @dev The square must be a fresh input encrypted for this contract and the player. The marker as it
    ///      stands after the dig is stored against the dig and made publicly decryptable, so a later dig
    ///      can never cancel a winner's proof. Reverts, in this order, with UnknownBook for a book never
    ///      bought, NotPlayer unless the caller is the book's player, RoundNotOpen once the book's round
    ///      is settled, NoShovelsLeft after six digs, EmptyProof on an empty proof, and with Zama's input
    ///      check error when the proof is not bound to this contract and the caller. Emits Dug.
    /// @param bookId The book.
    /// @param square The encrypted square, column in the low 4 bits and row in the high 4 bits.
    /// @param proof The input proof for `square`.
    function dig(uint32 bookId, externalEuint8 square, bytes calldata proof) external {
        Book storage b = _books[bookId];
        if (b.player == address(0)) revert UnknownBook();
        if (msg.sender != b.player) revert NotPlayer();
        uint256 roundId = b.round;
        Round storage r = _rounds[roundId];
        if (r.stage != Stage.Open) revert RoundNotOpen();
        uint8 index = b.digs;
        if (index == SHOVELS) revert NoShovelsLeft();
        // An empty proof would let the library accept any existing handle the caller is allowed on.
        if (proof.length == 0) revert EmptyProof();

        euint8 s = FHE.fromExternal(square, proof);
        (euint8 clue, euint32 marker) = _clueAndMarker(r.treasure, r.marker, b.counted, s, bookId);

        FHE.allowThis(s);
        FHE.allowThis(clue);
        FHE.allowThis(marker);
        FHE.allow(clue, msg.sender);
        FHE.makePubliclyDecryptable(marker);

        b.squares[index] = s;
        b.clues[index] = clue;
        b.markers[index] = marker;
        b.digs = index + 1;
        r.marker = marker;

        emit Dug(roundId, bookId, index, FHE.toBytes32(clue), FHE.toBytes32(marker));
    }

    /// @notice Closes a won round and pays its pot to the finder, against Zama's signed public decryption
    ///         of a marker of that round. Anyone may call; the player of the winning book is always the
    ///         one paid. The next round opens in the same transaction unless new rounds are paused.
    /// @dev The handle checked is read from storage: the marker stored against dig `digIndex` of book
    ///      `bookId`. The caller supplies only where to look, the value and the proof. Any marker of the
    ///      round that opens to a value other than zero settles it, not only the newest. A round's marker
    ///      only ever holds zero or the number of a book of that round, so a proven value always names a
    ///      book of this round. The round closes even when the payment reverts (a deny-listed winner or a
    ///      paused token): the pot then stays claimable through claimPayout. Reverts, in this order, with
    ///      UnknownBook for a book never bought, RoundNotOpen unless the book's round is open, NoSuchDig
    ///      for a dig the book has not made, NotWon when `winningBook` is zero, with Zama's signature
    ///      error when `winningBook` or `proof` does not match the stored marker, PayoutOutOfGas when too
    ///      little gas is left to hand cUSDT exactly PAYOUT_GAS for the payment, and PayoutOutOfCompute
    ///      when Zama's compute meter refused the payment. Emits RoundWon, and RoundOpened when the next
    ///      round opens.
    /// @param bookId A book of the open round.
    /// @param digIndex A dig of that book whose stored marker is not zero.
    /// @param winningBook The clear value of that marker: the number of the winning book.
    /// @param proof The public decryption proof for that marker.
    function settle(uint32 bookId, uint8 digIndex, uint32 winningBook, bytes calldata proof) external nonReentrant {
        Book storage b = _books[bookId];
        if (b.player == address(0)) revert UnknownBook();
        uint256 roundId = b.round;
        Round storage r = _rounds[roundId];
        if (r.stage != Stage.Open) revert RoundNotOpen();
        if (digIndex >= b.digs) revert NoSuchDig();
        if (winningBook == 0) revert NotWon();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(b.markers[digIndex]);
        FHE.checkSignatures(handles, abi.encode(winningBook), proof);

        address winner = _books[winningBook].player;
        r.stage = Stage.Won;
        r.winner = winner;
        r.winningBook = winningBook;
        r.settleBlock = uint64(block.number);
        openRoundId = 0;
        if (!paused()) _open();

        euint64 pot = r.pot;
        FHE.allowTransient(pot, address(cusdt));
        bool deferred;
        // Every failure defers the payment except those a caller can cause by using up a shared budget
        // first, which revert the settle instead. Gas: the token always gets exactly PAYOUT_GAS. A
        // check on the gas left after the call cannot tell: an out-of-gas several calls deep hands back
        // each level's 1/64 share. The 1/63 term and the 10,000 cover the 63/64 rule and the call itself.
        if (gasleft() < PAYOUT_GAS + PAYOUT_GAS / 63 + 10_000) revert PayoutOutOfGas();
        try cusdt.confidentialTransfer{ gas: PAYOUT_GAS }(winner, pot) returns (euint64) {
            deferred = false;
        } catch (bytes memory reason) {
            // Compute: Zama's meter is shared by every call in the transaction and, when Zama sets a
            // block cap, every transaction in the block, so its refusals revert like a short gas limit.
            bytes4 selector = bytes4(reason);
            if (
                selector == IHCULimitErrors.HCUTransactionLimitExceeded.selector ||
                selector == IHCULimitErrors.HCUTransactionDepthLimitExceeded.selector ||
                selector == IHCULimitErrors.HCUBlockLimitExceeded.selector
            ) revert PayoutOutOfCompute();
            deferred = true;
            r.payoutPending = true;
        }

        emit RoundWon(roundId, winningBook, winner, deferred);
    }

    /// @notice Pays a round's pot whose payment failed at settle. Anyone may call; the stored winner is
    ///         always the one paid.
    /// @dev Reverts with NoPayoutPending when no payment is waiting, and with cUSDT's own error when the
    ///      payment fails again, which leaves the payment waiting. Emits PayoutClaimed.
    /// @param roundId The round.
    function claimPayout(uint256 roundId) external nonReentrant {
        Round storage r = _rounds[roundId];
        if (!r.payoutPending) revert NoPayoutPending();

        r.payoutPending = false;

        euint64 pot = r.pot;
        FHE.allowTransient(pot, address(cusdt));
        cusdt.confidentialTransfer(r.winner, pot);

        emit PayoutClaimed(roundId);
    }

    /// @notice Makes a settled round's treasure decryptable by anyone, once the reveal delay has passed.
    ///         This cannot be undone.
    /// @dev Reverts with NotSettled unless the round is won and not yet revealing, and RevealTooEarly
    ///      before settle plus revealDelay. Emits RevealRequested with the treasure handle.
    /// @param roundId The round.
    function requestReveal(uint256 roundId) external {
        Round storage r = _rounds[roundId];
        if (r.stage != Stage.Won) revert NotSettled();
        if (block.number < r.settleBlock + revealDelay) revert RevealTooEarly();

        r.stage = Stage.RevealRequested;
        euint8 treasure = r.treasure;
        FHE.makePubliclyDecryptable(treasure);

        emit RevealRequested(roundId, FHE.toBytes32(treasure));
    }

    /// @notice Records a round's treasure square in the clear, once, against a public decryption proof
    ///         signed by Zama's key holders. Anyone may call.
    /// @dev The handle checked is read from storage; the caller supplies only the value and the proof.
    ///      Reverts with NotRevealRequested unless a reveal was requested and not yet confirmed, and with
    ///      Zama's signature error when `square` or `proof` does not match the stored treasure. Emits
    ///      TreasureRevealed with exactly the value it checked.
    /// @param roundId The round.
    /// @param square The clear treasure square.
    /// @param proof The public decryption proof for the treasure handle.
    function confirmReveal(uint256 roundId, uint8 square, bytes calldata proof) external {
        Round storage r = _rounds[roundId];
        if (r.stage != Stage.RevealRequested) revert NotRevealRequested();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(r.treasure);

        r.clearTreasure = square;
        r.stage = Stage.Revealed;

        FHE.checkSignatures(handles, abi.encode(square), proof);

        emit TreasureRevealed(roundId, square);
    }

    /// @notice Makes a player's whole book decryptable by anyone: every dug square and clue and the
    ///         counted flag, so anyone can check the book against the round's revealed treasure.
    /// @dev Reverts with UnknownBook for a book never bought, NotPlayer unless the caller is the book's
    ///      player, NotRevealed until the reveal of the book's round was requested, and AlreadyPublished
    ///      on a second call. Covers at most SHOVELS digs. Emits BookPublished.
    /// @param bookId The book.
    function publish(uint32 bookId) external {
        Book storage b = _books[bookId];
        address player = b.player;
        if (player == address(0)) revert UnknownBook();
        if (msg.sender != player) revert NotPlayer();
        Stage stage = _rounds[b.round].stage;
        if (stage != Stage.RevealRequested && stage != Stage.Revealed) revert NotRevealed();
        if (b.published) revert AlreadyPublished();

        b.published = true;

        uint8 digs = b.digs;
        for (uint8 i = 0; i < digs; ++i) {
            FHE.makePubliclyDecryptable(b.squares[i]);
            FHE.makePubliclyDecryptable(b.clues[i]);
        }
        FHE.makePubliclyDecryptable(b.counted);

        emit BookPublished(bookId);
    }

    /// @notice Adds mock USDT from the caller to the open round's pot, wrapped into cUSDT held by this
    ///         contract. The amount is public. Works while paused.
    /// @dev The caller must have approved this contract for `amount`. Reverts with BadAmount when `amount`
    ///      is zero or above MAX_SPONSOR_PER_CALL, NoOpenRound when no round is open, and with the token's
    ///      error when the pull or the wrap fails (the wrapper refuses a mint past its 64-bit total
    ///      supply, so a pot cannot overflow). Emits Sponsored with the new pot handle.
    /// @param amount The amount in base units (6 decimals).
    function sponsor(uint256 amount) external nonReentrant {
        if (amount == 0 || amount > MAX_SPONSOR_PER_CALL) revert BadAmount();
        uint256 roundId = openRoundId;
        if (roundId == 0) revert NoOpenRound();

        // Credited before the calls; a failed pull or wrap reverts it. The wrap rate is 1 (checked at
        // deploy), so the cUSDT received equals the mock USDT pulled. The cap keeps the cast in range.
        Round storage r = _rounds[roundId];
        euint64 pot = FHE.add(r.pot, uint64(amount));
        FHE.allowThis(pot);
        FHE.makePubliclyDecryptable(pot);
        r.pot = pot;

        SafeERC20.safeTransferFrom(usdt, msg.sender, address(this), amount);
        SafeERC20.forceApprove(usdt, address(cusdt), amount);
        cusdt.wrap(address(this), amount);

        emit Sponsored(roundId, msg.sender, amount, FHE.toBytes32(pot));
    }

    /// @notice Stops new books and new rounds. Digs, settle, payout, reveal, publish and sponsor still work.
    /// @dev Only the owner. Reverts with EnforcedPause when already paused. Emits Paused.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Lets new books and new rounds start again.
    /// @dev Only the owner. Reverts with ExpectedPause when not paused. Emits Unpaused.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Disabled. An owner that renounced while paused would stop new books for good.
    /// @dev Always reverts with RenounceDisabled. Ownership moves only through Ownable2Step.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    /// @notice Returns a plain ERC-20 token sent to this contract by mistake. It refuses cUSDT outright, so
    ///         a pot cannot be moved this way even if an upgrade ever gave cUSDT an ERC-20 transfer.
    /// @dev Only the owner. Reverts with CusdtNotRescuable when `token` is cUSDT, ZeroRecipient when `to`
    ///      is the zero address, and with the token's error when the transfer fails. Emits ERC20Rescued.
    /// @param token The ERC-20 token.
    /// @param to The receiver.
    /// @param amount The amount in the token's base units.
    function rescueERC20(IERC20 token, address to, uint256 amount) external onlyOwner {
        if (address(token) == address(cusdt)) revert CusdtNotRescuable();
        if (to == address(0)) revert ZeroRecipient();
        SafeERC20.safeTransfer(token, to, amount);
        emit ERC20Rescued(address(token), to, amount);
    }

    /// @notice The plain clue rule: the clue a dig on `square` gets when the treasure is on `treasure`.
    /// @dev The same rule the encrypted dig runs, from SooduClue. Never reverts.
    /// @param treasure The treasure square.
    /// @param square The dug square.
    /// @return The clue level, 0 to 5.
    function clueOf(uint8 treasure, uint8 square) external pure returns (uint8) {
        return SooduClue.plain(treasure, square);
    }

    /// @notice The handle of the encrypted amount set aside so far for the next round's pot. It becomes
    ///         publicly decryptable when that round opens.
    /// @return The handle, zero before the first round opens.
    function nextPotHandle() external view returns (bytes32) {
        return FHE.toBytes32(_nextPot);
    }

    /// @notice The public state of a round.
    /// @dev Reverts with UnknownRound for an id never opened.
    /// @param roundId The round.
    /// @return stage The stage.
    /// @return winner The player of the winning book, zero while the round is open.
    /// @return winningBook The winning book, zero while the round is open.
    /// @return books Books bought in this round, counted or not.
    /// @return openBlock The block the round opened in.
    /// @return settleBlock The block the round was settled in, zero while open.
    /// @return payoutPending Whether the payment failed at settle and waits for claimPayout.
    /// @return clearTreasure The proven treasure square, valid only when the stage is Revealed.
    function roundOf(uint256 roundId)
        external
        view
        returns (
            Stage stage,
            address winner,
            uint32 winningBook,
            uint32 books,
            uint64 openBlock,
            uint64 settleBlock,
            bool payoutPending,
            uint8 clearTreasure
        )
    {
        Round storage r = _rounds[roundId];
        if (r.stage == Stage.None) revert UnknownRound();
        return (r.stage, r.winner, r.winningBook, r.books, r.openBlock, r.settleBlock, r.payoutPending, r.clearTreasure);
    }

    /// @notice The encrypted handles of a round.
    /// @dev Reverts with UnknownRound for an id never opened.
    /// @param roundId The round.
    /// @return treasure The treasure handle.
    /// @return marker The marker handle as it stands now, which anyone can decrypt.
    /// @return pot The pot handle as it stands now, which anyone can decrypt.
    function roundHandlesOf(uint256 roundId) external view returns (bytes32 treasure, bytes32 marker, bytes32 pot) {
        Round storage r = _rounds[roundId];
        if (r.stage == Stage.None) revert UnknownRound();
        return (FHE.toBytes32(r.treasure), FHE.toBytes32(r.marker), FHE.toBytes32(r.pot));
    }

    /// @notice The public state of a book.
    /// @dev Reverts with UnknownBook for an id never bought.
    /// @param bookId The book.
    /// @return player The player.
    /// @return roundId The round the book digs in.
    /// @return digs Digs made, 0 to 6.
    /// @return published Whether the player published the book.
    function bookOf(uint32 bookId) external view returns (address player, uint256 roundId, uint8 digs, bool published) {
        Book storage b = _books[bookId];
        if (b.player == address(0)) revert UnknownBook();
        return (b.player, b.round, b.digs, b.published);
    }

    /// @notice The encrypted handles of a book. Squares, clues and markers past the dig count are zero.
    /// @dev Reverts with UnknownBook for an id never bought.
    /// @param bookId The book.
    /// @return counted The counted flag handle.
    /// @return squares The dug square handles, by dig index.
    /// @return clues The clue handles, by dig index.
    /// @return markers The round's marker as it stood after each dig, by dig index.
    function bookHandlesOf(uint32 bookId)
        external
        view
        returns (bytes32 counted, bytes32[6] memory squares, bytes32[6] memory clues, bytes32[6] memory markers)
    {
        Book storage b = _books[bookId];
        if (b.player == address(0)) revert UnknownBook();
        for (uint256 i = 0; i < SHOVELS; ++i) {
            squares[i] = FHE.toBytes32(b.squares[i]);
            clues[i] = FHE.toBytes32(b.clues[i]);
            markers[i] = FHE.toBytes32(b.markers[i]);
        }
        return (FHE.toBytes32(b.counted), squares, clues, markers);
    }

    /// @dev The clue for one dig and the round's marker after it. Every input runs the same operations.
    function _clueAndMarker(
        euint8 treasure,
        euint32 marker,
        ebool counted,
        euint8 square,
        uint32 bookId
    ) private returns (euint8 clue, euint32 next) {
        (euint8 level, ebool hit) = SooduClue.encrypted(treasure, square);
        clue = FHE.select(counted, level, FHE.asEuint8(UNCOUNTED_CLUE));
        ebool win = FHE.and(FHE.and(hit, counted), FHE.eq(marker, uint32(0)));
        next = FHE.select(win, FHE.asEuint32(bookId), marker);
    }

    function _open() private {
        uint256 roundId = ++roundCount;

        euint8 treasure = FHE.randEuint8();
        euint32 marker = FHE.asEuint32(0);
        // Nothing has been set aside before the first round.
        euint64 pot = _nextPot;
        if (!FHE.isInitialized(pot)) pot = FHE.asEuint64(0);
        euint64 nextPot = FHE.asEuint64(0);
        FHE.allowThis(treasure);
        FHE.allowThis(marker);
        FHE.allowThis(pot);
        FHE.allowThis(nextPot);
        FHE.makePubliclyDecryptable(marker);
        FHE.makePubliclyDecryptable(pot);

        Round storage r = _rounds[roundId];
        r.stage = Stage.Open;
        r.openBlock = uint64(block.number);
        r.treasure = treasure;
        r.marker = marker;
        r.pot = pot;
        _nextPot = nextPot;
        openRoundId = roundId;

        emit RoundOpened(roundId, FHE.toBytes32(pot));
    }
}
