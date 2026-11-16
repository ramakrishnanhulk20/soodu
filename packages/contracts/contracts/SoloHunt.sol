// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import { FHE, ebool, euint8, euint64, externalEuint8 } from "@fhevm/solidity/lib/FHE.sol";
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

/// @title SoloHunt
/// @author Soodu
/// @notice A treasure hunt on a 16 by 16 grid. A player pays a 5 cUSDT entry fee by sending cUSDT to this
///         contract with transfer-and-call, which starts a hunt with a treasure square drawn by Zama's
///         encrypted random generator. The player then digs up to six encrypted squares and privately
///         opens a clue after each one. Finding the treasure pays a prize that shrinks with each dig, sent
///         as encrypted cUSDT so nobody else can see it. After a fixed delay anyone can publish the treasure
///         with a proof signed by Zama's key holders, and the player can publish the whole hunt.
/// @dev The bank is cUSDT the contract holds. A hunt may start only while every hunt ever started could be
///      paid the largest prize from the total ever deposited, so the bank stays solvent without reading an
///      encrypted balance. The owner can pause new hunts and return plain ERC-20 tokens sent by mistake;
///      the owner cannot touch a started hunt and there is no withdrawal of the bank.
contract SoloHunt is ZamaEthereumConfig, IERC7984Receiver, Ownable2Step, Pausable, ReentrancyGuard {
    enum Stage {
        None,
        Live,
        Finished,
        RevealRequested,
        Revealed
    }

    struct Hunt {
        address player;
        Stage stage;
        uint8 digs;
        bool payoutPending;
        bool published;
        uint8 clearTreasure;
        uint64 startBlock;
        uint64 finishBlock;
        euint8 treasure;
        ebool paid;
        ebool found;
        euint64 winnings;
        euint8[6] squares;
        euint8[6] clues;
    }

    /// @notice The entry fee in cUSDT base units (6 decimals): 5 cUSDT.
    uint64 public constant ENTRY_FEE = 5_000_000;
    /// @notice The largest prize, for a hit on the first dig: 100 cUSDT in base units.
    uint64 public constant MAX_PRIZE = 100_000_000;
    /// @notice Digs each hunt gets.
    uint8 public constant SHOVELS = 6;
    /// @notice The clue every dig of an unpaid hunt gets. It lies outside 0 to 5 so it can never be read as
    ///         a real clue level.
    uint8 public constant UNPAID_CLUE = 7;
    /// @notice Three epochs. A block that opens its epoch is final 64 slots later, one in slot k = 1 to 31
    ///         after 96 - k, and blocks never outrun slots, so the treasure is never public while the
    ///         finish could reorg.
    uint64 public constant MIN_REVEAL_DELAY = 96;
    /// @notice The shortest dig window, in blocks, the constructor accepts.
    uint64 public constant MIN_DIG_WINDOW = 50;
    /// @notice The longest dig window, in blocks, the constructor accepts: about a day on Sepolia.
    uint64 public constant MAX_DIG_WINDOW = 7_200;
    /// @notice The most one fund call may deposit: 100,000 cUSDT in base units.
    uint256 public constant MAX_FUND_PER_CALL = 100_000_000_000;
    /// @notice Gas handed to cUSDT for the payout at finish: about 2.7 times the 1.13M one transfer to a
    ///         new holder cost on Sepolia in November 2026, as headroom for a token upgrade or repricing.
    uint256 public constant PAYOUT_GAS = 3_000_000;

    /// @notice The cUSDT wrapper the game is paid and pays in, fixed at deploy.
    IERC7984ERC20Wrapper public immutable cusdt;
    /// @notice The mock USDT that cUSDT wraps, used only to fund the bank.
    IERC20 public immutable usdt;
    /// @notice Blocks after the start during which the player may dig. From then on anyone may finish.
    uint64 public immutable digWindow;
    /// @notice Blocks after the finish before the treasure may be made public.
    uint64 public immutable revealDelay;

    mapping(uint256 huntId => Hunt) private _hunts;
    /// @notice The player's live hunt, or zero when they have none.
    mapping(address player => uint256 huntId) public liveHuntOf;
    /// @notice Hunts ever started. Hunt ids run from 1 to this number.
    uint256 public huntCount;
    /// @notice cUSDT ever deposited through fund, in base units. It never goes down.
    uint256 public depositsTotal;

    /// @notice A hunt started. It says nothing about whether the entry fee was paid.
    /// @param huntId The new hunt.
    /// @param player The player.
    event HuntStarted(uint256 indexed huntId, address indexed player);
    /// @notice The player dug a square.
    /// @param huntId The hunt.
    /// @param digIndex The zero-based index of this dig.
    /// @param clue The handle of the encrypted clue, which only the player can open.
    event Dug(uint256 indexed huntId, uint8 digIndex, bytes32 clue);
    /// @notice A hunt closed and its winnings were sent to the player, or kept for claimPayout.
    /// @param huntId The hunt.
    /// @param player The stored player, who is always the one paid.
    /// @param payoutDeferred True when the payment failed and waits for claimPayout.
    event HuntFinished(uint256 indexed huntId, address indexed player, bool payoutDeferred);
    /// @notice A payment that failed at finish was sent.
    /// @param huntId The hunt.
    event PayoutClaimed(uint256 indexed huntId);
    /// @notice A hunt's treasure became decryptable by anyone.
    /// @param huntId The hunt.
    /// @param treasure The treasure handle to decrypt.
    event RevealRequested(uint256 indexed huntId, bytes32 treasure);
    /// @notice The clear treasure square was recorded against a proof signed by Zama's key holders.
    /// @param huntId The hunt.
    /// @param square The treasure square, column in the low 4 bits and row in the high 4 bits.
    event TreasureRevealed(uint256 indexed huntId, uint8 square);
    /// @notice The player made the whole hunt decryptable by anyone.
    /// @param huntId The hunt.
    event HuntPublished(uint256 indexed huntId);
    /// @notice The bank received a deposit.
    /// @param funder The account the mock USDT came from.
    /// @param amount The amount added, in base units.
    event Funded(address indexed funder, uint256 amount);
    /// @notice The owner returned a plain ERC-20 token sent to the game by mistake.
    /// @param token The token.
    /// @param to The receiver.
    /// @param amount The amount, in the token's base units.
    event ERC20Rescued(address indexed token, address indexed to, uint256 amount);

    error WrongUnderlying();
    error WrongDecimals();
    error WrongRate();
    error BadDigWindow();
    error RevealDelayTooShort();
    error NotToken();
    error OperatorNotAllowed();
    error BadPlayer();
    error DataNotEmpty();
    error HuntAlreadyLive();
    error BankFull();
    error NotLive();
    error NotPlayer();
    error DigWindowClosed();
    error NoShovelsLeft();
    error EmptyProof();
    error NotYetFinishable();
    error NoPayoutPending();
    error NotFinished();
    error RevealTooEarly();
    error NotRevealRequested();
    error NotRevealed();
    error AlreadyPublished();
    error BadAmount();
    error ZeroRecipient();
    error CusdtNotRescuable();
    error UnknownHunt();
    error PayoutOutOfGas();
    error PayoutOutOfCompute();
    error RenounceDisabled();

    /// @notice Fixes the tokens, the dig window and the reveal delay for the life of the contract.
    /// @dev Reverts with WrongUnderlying unless cUSDT wraps exactly `usdt_`, WrongDecimals unless both
    ///      tokens have 6 decimals, WrongRate unless one mock USDT unit wraps into one cUSDT unit,
    ///      BadDigWindow outside MIN_DIG_WINDOW to MAX_DIG_WINDOW, RevealDelayTooShort below
    ///      MIN_REVEAL_DELAY, and with Ownable's OwnableInvalidOwner when `owner_` is the zero address.
    /// @param cusdt_ The cUSDT wrapper the game is paid and pays in.
    /// @param usdt_ The plain token cUSDT wraps, used only to fund the bank.
    /// @param digWindow_ Blocks after the start during which the player may dig.
    /// @param revealDelay_ Blocks after the finish before the treasure may be made public.
    /// @param owner_ The account that may pause new hunts and return stray ERC-20 tokens.
    constructor(
        IERC7984ERC20Wrapper cusdt_,
        IERC20 usdt_,
        uint64 digWindow_,
        uint64 revealDelay_,
        address owner_
    ) Ownable(owner_) {
        if (cusdt_.underlying() != address(usdt_)) revert WrongUnderlying();
        if (IERC20Metadata(address(usdt_)).decimals() != 6) revert WrongDecimals();
        if (cusdt_.decimals() != 6) revert WrongDecimals();
        if (cusdt_.rate() != 1) revert WrongRate();
        if (digWindow_ < MIN_DIG_WINDOW || digWindow_ > MAX_DIG_WINDOW) revert BadDigWindow();
        if (revealDelay_ < MIN_REVEAL_DELAY) revert RevealDelayTooShort();

        cusdt = cusdt_;
        usdt = usdt_;
        digWindow = digWindow_;
        revealDelay = revealDelay_;
    }

    /// @notice Starts a hunt for `from` when cUSDT reports that `from` sent this contract cUSDT with
    ///         transfer-and-call. The hunt is paid only if the amount moved is exactly ENTRY_FEE; the
    ///         returned encrypted flag tells cUSDT to keep the payment (paid) or refund it (unpaid).
    /// @dev Called only by cUSDT. Spends nothing and calls nothing outside Zama's protocol. Reverts, in
    ///      this order, with NotToken when the caller is not cUSDT, OperatorNotAllowed when the transfer
    ///      was made by an operator, BadPlayer when `from` is zero or this contract, DataNotEmpty when
    ///      `data` is not empty, EnforcedPause while paused, HuntAlreadyLive when `from` has a live hunt,
    ///      and BankFull when the bank could not pay one more largest prize. Emits HuntStarted.
    /// @param operator The account that called cUSDT; must be `from`.
    /// @param from The player.
    /// @param amount The encrypted amount cUSDT actually moved, which may be zero.
    /// @param data Must be empty.
    /// @return The encrypted paid flag, the same handle the hunt stores.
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
        if (liveHuntOf[from] != 0) revert HuntAlreadyLive();
        if ((huntCount + 1) * MAX_PRIZE > depositsTotal) revert BankFull();

        uint256 huntId = ++huntCount;

        euint8 treasure = FHE.randEuint8();
        ebool paid = FHE.eq(amount, ENTRY_FEE);
        ebool found = FHE.asEbool(false);
        euint64 winnings = FHE.asEuint64(0);
        FHE.allowThis(treasure);
        FHE.allowThis(paid);
        FHE.allowThis(found);
        FHE.allowThis(winnings);

        Hunt storage h = _hunts[huntId];
        h.player = from;
        h.stage = Stage.Live;
        h.startBlock = uint64(block.number);
        h.treasure = treasure;
        h.paid = paid;
        h.found = found;
        h.winnings = winnings;
        liveHuntOf[from] = huntId;

        // cUSDT reads the flag to decide the refund, within this transaction only.
        FHE.allowTransient(paid, msg.sender);

        emit HuntStarted(huntId, from);
        return paid;
    }

    /// @notice Digs one encrypted square. The encrypted clue is stored and only the player can open it.
    ///         The first hit of a paid hunt sets the winnings to the prize for this dig.
    /// @dev The square must be a fresh input encrypted for this contract and the player. Reverts, in this
    ///      order, with NotLive unless the hunt is live, NotPlayer unless the caller is the player,
    ///      DigWindowClosed from start plus digWindow, NoShovelsLeft after six digs, EmptyProof on an
    ///      empty proof, and with Zama's input check error when the proof is not bound to this contract
    ///      and the caller. Emits Dug with the zero-based index of this dig and the clue handle.
    /// @param huntId The hunt.
    /// @param square The encrypted square, column in the low 4 bits and row in the high 4 bits.
    /// @param proof The input proof for `square`.
    function dig(uint256 huntId, externalEuint8 square, bytes calldata proof) external {
        Hunt storage h = _hunts[huntId];
        if (h.stage != Stage.Live) revert NotLive();
        if (msg.sender != h.player) revert NotPlayer();
        if (block.number >= h.startBlock + digWindow) revert DigWindowClosed();
        uint8 index = h.digs;
        if (index == SHOVELS) revert NoShovelsLeft();
        // An empty proof would let the library accept any existing handle the caller is allowed on.
        if (proof.length == 0) revert EmptyProof();

        euint8 s = FHE.fromExternal(square, proof);
        (euint8 level, ebool hit) = SooduClue.encrypted(h.treasure, s);
        ebool paid = h.paid;
        euint8 clue = FHE.select(paid, level, FHE.asEuint8(UNPAID_CLUE));
        ebool found = h.found;
        ebool firstHit = FHE.and(FHE.and(hit, paid), FHE.not(found));
        euint64 winnings = FHE.select(firstHit, FHE.asEuint64(prizeForDig(index)), h.winnings);
        found = FHE.or(found, firstHit);

        FHE.allowThis(s);
        FHE.allowThis(clue);
        FHE.allowThis(winnings);
        FHE.allowThis(found);
        FHE.allow(clue, msg.sender);

        h.squares[index] = s;
        h.clues[index] = clue;
        h.winnings = winnings;
        h.found = found;
        h.digs = index + 1;

        emit Dug(huntId, index, FHE.toBytes32(clue));
    }

    /// @notice Closes a live hunt and pays the stored player the winnings, an encrypted prize or zero.
    ///         The player may finish at any time; anyone may finish from start plus digWindow.
    /// @dev The hunt closes even when the payment reverts (a deny-listed player or a paused token): the
    ///      winnings then stay claimable through claimPayout. Reverts with NotLive unless the hunt is live,
    ///      NotYetFinishable when a caller other than the player calls before the dig deadline,
    ///      PayoutOutOfGas when too little gas is left to hand cUSDT exactly PAYOUT_GAS for the payment,
    ///      and PayoutOutOfCompute when Zama's compute meter refused the payment. Emits HuntFinished
    ///      with whether the payment was deferred.
    /// @param huntId The hunt.
    function finish(uint256 huntId) external nonReentrant {
        Hunt storage h = _hunts[huntId];
        if (h.stage != Stage.Live) revert NotLive();
        address player = h.player;
        if (msg.sender != player && block.number < h.startBlock + digWindow) revert NotYetFinishable();

        h.stage = Stage.Finished;
        h.finishBlock = uint64(block.number);
        liveHuntOf[player] = 0;

        euint64 winnings = h.winnings;
        FHE.allowTransient(winnings, address(cusdt));
        bool deferred;
        // Every failure defers the payment except those a caller can cause by using up a shared budget
        // first, which revert the finish instead. Gas: the token always gets exactly PAYOUT_GAS. A
        // check on the gas left after the call cannot tell: an out-of-gas several calls deep hands back
        // each level's 1/64 share. The 1/63 term and the 10,000 cover the 63/64 rule and the call itself.
        if (gasleft() < PAYOUT_GAS + PAYOUT_GAS / 63 + 10_000) revert PayoutOutOfGas();
        try cusdt.confidentialTransfer{ gas: PAYOUT_GAS }(player, winnings) returns (euint64) {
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
            h.payoutPending = true;
        }

        emit HuntFinished(huntId, player, deferred);
    }

    /// @notice Pays a hunt's winnings whose payment failed at finish. Anyone may call; the stored player
    ///         is always the one paid.
    /// @dev Reverts with NoPayoutPending when no payment is waiting, and with cUSDT's own error when the
    ///      payment fails again, which leaves the payment waiting. Emits PayoutClaimed.
    /// @param huntId The hunt.
    function claimPayout(uint256 huntId) external nonReentrant {
        Hunt storage h = _hunts[huntId];
        if (!h.payoutPending) revert NoPayoutPending();

        h.payoutPending = false;

        euint64 winnings = h.winnings;
        FHE.allowTransient(winnings, address(cusdt));
        cusdt.confidentialTransfer(h.player, winnings);

        emit PayoutClaimed(huntId);
    }

    /// @notice Makes a finished hunt's treasure decryptable by anyone, once the reveal delay has passed.
    ///         This cannot be undone.
    /// @dev Reverts with NotFinished unless the hunt is finished and not yet revealing, and RevealTooEarly
    ///      before finish plus revealDelay. Emits RevealRequested with the treasure handle.
    /// @param huntId The hunt.
    function requestReveal(uint256 huntId) external {
        Hunt storage h = _hunts[huntId];
        if (h.stage != Stage.Finished) revert NotFinished();
        if (block.number < h.finishBlock + revealDelay) revert RevealTooEarly();

        h.stage = Stage.RevealRequested;
        euint8 treasure = h.treasure;
        FHE.makePubliclyDecryptable(treasure);

        emit RevealRequested(huntId, FHE.toBytes32(treasure));
    }

    /// @notice Records the treasure square in the clear, once, against a public decryption proof signed by
    ///         Zama's key holders. Anyone may call.
    /// @dev The handle checked is read from storage; the caller supplies only the value and the proof.
    ///      Reverts with NotRevealRequested unless a reveal was requested and not yet confirmed, and with
    ///      Zama's signature error when `square` or `proof` does not match the stored treasure. Emits
    ///      TreasureRevealed with exactly the value it checked.
    /// @param huntId The hunt.
    /// @param square The clear treasure square.
    /// @param proof The public decryption proof for the treasure handle.
    function confirmReveal(uint256 huntId, uint8 square, bytes calldata proof) external {
        Hunt storage h = _hunts[huntId];
        if (h.stage != Stage.RevealRequested) revert NotRevealRequested();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(h.treasure);

        h.clearTreasure = square;
        h.stage = Stage.Revealed;

        FHE.checkSignatures(handles, abi.encode(square), proof);

        emit TreasureRevealed(huntId, square);
    }

    /// @notice Makes the player's whole hunt decryptable by anyone: every dug square and clue, the paid
    ///         flag and the winnings, so anyone can check the hunt against the revealed treasure.
    /// @dev Reverts with NotPlayer unless the caller is the player, NotRevealed until a reveal was
    ///      requested, and AlreadyPublished on a second call. Covers at most SHOVELS digs. Emits
    ///      HuntPublished.
    /// @param huntId The hunt.
    function publish(uint256 huntId) external {
        Hunt storage h = _hunts[huntId];
        if (msg.sender != h.player) revert NotPlayer();
        Stage stage = h.stage;
        if (stage != Stage.RevealRequested && stage != Stage.Revealed) revert NotRevealed();
        if (h.published) revert AlreadyPublished();

        h.published = true;

        uint8 digs = h.digs;
        for (uint8 i = 0; i < digs; ++i) {
            FHE.makePubliclyDecryptable(h.squares[i]);
            FHE.makePubliclyDecryptable(h.clues[i]);
        }
        FHE.makePubliclyDecryptable(h.paid);
        FHE.makePubliclyDecryptable(h.winnings);

        emit HuntPublished(huntId);
    }

    /// @notice Adds mock USDT from the caller to the bank, wrapped into cUSDT held by this contract.
    ///         Works while paused, so the bank can always be topped up. There is no lifetime cap: every
    ///         start uses up one largest prize of cover for good, so cover must always be replaceable.
    /// @dev The caller must have approved this contract for `amount`. Reverts with BadAmount when `amount`
    ///      is zero or above MAX_FUND_PER_CALL, and with the token's error when the pull or the wrap fails
    ///      (the wrapper refuses a mint past its 64-bit total supply, so the bank cannot overflow).
    ///      Emits Funded.
    /// @param amount The amount in base units (6 decimals).
    function fund(uint256 amount) external nonReentrant {
        if (amount == 0 || amount > MAX_FUND_PER_CALL) revert BadAmount();

        // Credited before the calls; a failed pull or wrap reverts it. The wrap rate is 1 (checked at
        // deploy), so the cUSDT received equals the mock USDT pulled.
        depositsTotal += amount;

        SafeERC20.safeTransferFrom(usdt, msg.sender, address(this), amount);
        SafeERC20.forceApprove(usdt, address(cusdt), amount);
        cusdt.wrap(address(this), amount);

        emit Funded(msg.sender, amount);
    }

    /// @notice Stops new hunts from starting. Digs, finish, payout, reveal, publish and fund still work.
    /// @dev Only the owner. Reverts with EnforcedPause when already paused. Emits Paused.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Lets new hunts start again.
    /// @dev Only the owner. Reverts with ExpectedPause when not paused. Emits Unpaused.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Disabled. An owner that renounced while paused would stop new hunts for good.
    /// @dev Always reverts with RenounceDisabled. Ownership moves only through Ownable2Step.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    /// @notice Returns a plain ERC-20 token sent to this contract by mistake. It refuses cUSDT outright, so
    ///         the bank cannot be moved this way even if an upgrade ever gave cUSDT an ERC-20 transfer.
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

    /// @notice The prize for a first hit on dig `digIndex` (0 to 5), in base units.
    /// @dev Written as a function because Solidity cannot hold a constant array. Reverts with a panic for
    ///      an index above 5.
    /// @param digIndex The zero-based dig index.
    /// @return The prize in base units.
    function prizeForDig(uint256 digIndex) public pure returns (uint64) {
        uint64[6] memory table = [uint64(100_000_000), 25_000_000, 10_000_000, 6_000_000, 3_000_000, 1_000_000];
        return table[digIndex];
    }

    /// @notice The plain clue rule: the clue a dig on `square` gets when the treasure is on `treasure`.
    /// @dev The same rule the encrypted dig runs, from SooduClue. Never reverts.
    /// @param treasure The treasure square.
    /// @param square The dug square.
    /// @return The clue level, 0 to 5.
    function clueOf(uint8 treasure, uint8 square) external pure returns (uint8) {
        return SooduClue.plain(treasure, square);
    }

    /// @notice How many more hunts the bank can take before a new deposit is needed.
    /// @return The number of hunts that may still start.
    function capacityLeft() external view returns (uint256) {
        return depositsTotal / MAX_PRIZE - huntCount;
    }

    /// @notice The public state of a hunt.
    /// @dev Reverts with UnknownHunt for an id never created.
    /// @param huntId The hunt.
    /// @return player The player.
    /// @return stage The stage.
    /// @return digs Digs made, 0 to 6.
    /// @return startBlock The block the hunt started in.
    /// @return finishBlock The block the hunt finished in, zero while live.
    /// @return payoutPending Whether the payment failed at finish and waits for claimPayout.
    /// @return published Whether the player published the hunt.
    /// @return clearTreasure The proven treasure square, valid only when the stage is Revealed.
    function huntOf(uint256 huntId)
        external
        view
        returns (
            address player,
            Stage stage,
            uint8 digs,
            uint64 startBlock,
            uint64 finishBlock,
            bool payoutPending,
            bool published,
            uint8 clearTreasure
        )
    {
        Hunt storage h = _hunts[huntId];
        if (h.stage == Stage.None) revert UnknownHunt();
        return (h.player, h.stage, h.digs, h.startBlock, h.finishBlock, h.payoutPending, h.published, h.clearTreasure);
    }

    /// @notice The encrypted handles of a hunt. Squares and clues past the dig count are zero.
    /// @dev Reverts with UnknownHunt for an id never created.
    /// @param huntId The hunt.
    /// @return treasure The treasure handle.
    /// @return paid The paid flag handle.
    /// @return winnings The winnings handle.
    /// @return squares The dug square handles, by dig index.
    /// @return clues The clue handles, by dig index.
    function handlesOf(uint256 huntId)
        external
        view
        returns (bytes32 treasure, bytes32 paid, bytes32 winnings, bytes32[6] memory squares, bytes32[6] memory clues)
    {
        Hunt storage h = _hunts[huntId];
        if (h.stage == Stage.None) revert UnknownHunt();
        for (uint256 i = 0; i < SHOVELS; ++i) {
            squares[i] = FHE.toBytes32(h.squares[i]);
            clues[i] = FHE.toBytes32(h.clues[i]);
        }
        return (FHE.toBytes32(h.treasure), FHE.toBytes32(h.paid), FHE.toBytes32(h.winnings), squares, clues);
    }
}
