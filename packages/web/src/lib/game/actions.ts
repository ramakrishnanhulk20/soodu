import {
  AclPausedError,
  ConfigurationError,
  DecryptionFailedError,
  EncryptionFailedError,
  InvalidTransportKeyPairError,
  NotEntitledError,
  RelayerRequestFailedError,
  RpcRateLimitError,
  SigningRejectedError,
  TransportKeyPairExpiredError,
  type ZamaSDK,
  isEncryptedValueZero,
} from "@zama-fhe/sdk";
import { type AbiEvent, type Address, type Hex, type PublicClient, type TransactionReceipt, BaseError, ContractFunctionRevertedError, getAddress, isAddressEqual } from "viem";
import { deployBlock as OUTFITTER_DEPLOY_BLOCK } from "@/data/abi/Outfitter";
import { abi as zamaHostAbi } from "@/data/abi/ZamaHost";
import { CHAIN_ID, CUSDT, ENTRY_FEE, GAME_DEPLOY_BLOCK, OUTFITTER, SOLO_HUNT } from "./contracts";
import { type Loaded, type LoadedHunt, OUTFIT_EVERY_STARTS, waitingPayouts } from "./machine";
import { PublicDecryptError, encodeWords, kmsAccepts, publicDecrypt } from "./reveal";
import {
  SendError,
  type SponsoredSend,
  type TargetName,
  type WriteArgs,
  type WriteName,
  decodeRevert,
  findEvent,
  sendCall,
} from "./send";
import { measure } from "./timing";

/** Everything an action needs: the player, Privy's sponsored send, a Sepolia RPC client and the player's Zama SDK. */
export type GameSession = {
  player: Address;
  /** The Privy wallet's chain as CAIP-2 (eip155:11155111), read fresh before every send. */
  walletChainId: () => string | undefined;
  send: SponsoredSend;
  publicClient: PublicClient;
  sdk: ZamaSDK;
};

/** Called with the fixed state line of ARCHITECTURE d as an action moves through its steps. */
export type OnState = (state: string) => void;

const SEPOLIA_CAIP2 = `eip155:${CHAIN_ID}`;
const SHOVELS = 6;
const UNPAID_CLUE = 7;
const DIG_MARGIN_BLOCKS = 2n;
const POLL_MS = 2_000;
const CONFIRM_WAIT_MS = 180_000;
const OPEN_RETRY_EVERY_MS = 2_000;
const OPEN_RETRY_FOR_MS = 120_000;
const RECHECK_EVERY_MS = 4_000;
const RECHECK_FOR_MS = 60_000;
const HANDLE = /^0x[0-9a-fA-F]{64}$/;

type Retry = "fresh-input" | "busy" | "undecoded";

/**
 * A failure as the player sees it. `message` is always one of the fixed lines of ARCHITECTURE e, never text
 * from a revert, the RPC, Privy or the relayer (threat model C8.1). `retry` marks the errors section e says to
 * send again once, on their own; only an action that knows nothing landed acts on it.
 */
export class GameError extends Error {
  readonly code: string;
  readonly retry: Retry | undefined;

  constructor(code: string, message: string, options: { retry?: Retry; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "GameError";
    this.code = code;
    this.retry = options.retry;
  }
}

/** The player's call reverted inside a bundle that itself succeeded. */
export class BundleRevert extends Error {
  readonly errorName: string | undefined;

  constructor(errorName: string | undefined) {
    super(errorName ?? "reverted");
    this.name = "BundleRevert";
    this.errorName = errorName;
  }
}

export type ActionName = "load" | "outfit" | "start" | "dig" | "open" | "permit" | "finish" | "claim" | "reveal" | "publish";
type Action = ActionName;

const SOMETHING_WRONG = "Something went wrong.";
const START_WRONG = "Something went wrong starting the hunt.";
const ZAMA_REFUSED = "Zama's network refused this.";
const CUSDT_REFUSED = "cUSDT refused this.";
const PAYOUT_WAITING = "Your payout is waiting on cUSDT";

const FIXED: Record<string, string> = {
  BankFull: "The bank is full right now.",
  HuntAlreadyLive: "You already have a hunt going.",
  DataNotEmpty: START_WRONG,
  NotToken: START_WRONG,
  OperatorNotAllowed: START_WRONG,
  BadPlayer: START_WRONG,
  NotLive: "This hunt is already closed.",
  NotPlayer: "Only the player of this hunt can do that.",
  DigWindowClosed: "Digging time on this hunt is over.",
  NoShovelsLeft: "All six shovels are used.",
  UnknownHunt: "There is no hunt with that number.",
  ZamaProtocolUnsupported: "This network is not supported.",
  ERC7984InvalidReceiver: "The game did not accept the fee.",
  ERC7984TotalSupplyOverflow: "cUSDT cannot mint more test money right now.",
  ERC7984InvalidSender: CUSDT_REFUSED,
  ERC7984UnauthorizedCaller: CUSDT_REFUSED,
  ERC7984UnauthorizedSpender: CUSDT_REFUSED,
  InvalidUnwrapRequest: CUSDT_REFUSED,
  SafeCastOverflowedUintDowncast: CUSDT_REFUSED,
  ACLNotAllowed: "Zama's access list refused this.",
  SenderNotAllowed: "Zama's access list refused this.",
  SenderDenied: "Zama's network has blocked this wallet.",
};

const SQUARE_SEAL = new Set(["EmptyProof", "SenderNotAllowedToUseHandle", "Panic"]);
const FEE_SEAL = new Set(["ERC7984UnauthorizedUseOfEncryptedAmount", "ERC7984UtilsUnauthorizedUseOfEncryptedAmount"]);
const INPUT_SEAL = new Set([
  "InvalidSigner",
  "NotASigner",
  "SignatureThresholdNotReached",
  "ZeroSignature",
  "SignaturesVerificationFailed",
  "EmptyInputProof",
  "DeserializingInputProofFail",
  "InvalidChainId",
  "InvalidIndex",
  "InvalidInputHandle",
  "InvalidHandleVersion",
]);
const BUSY = new Set(["HCUTransactionLimitExceeded", "HCUTransactionDepthLimitExceeded", "HCUBlockLimitExceeded"]);
const ZAMA_HOST_ERRORS = new Set(zamaHostAbi.filter((item) => item.type === "error").map((item) => item.name as string));

async function pausedByGame(s: GameSession): Promise<boolean | undefined> {
  try {
    return await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "paused" });
  } catch {
    return undefined;
  }
}

/** The fixed message for a contract error name, decoded from errors.json, in the context of one action. */
async function explainRevert(s: GameSession, name: string | undefined, action: Action, cause: unknown): Promise<GameError> {
  if (name === undefined) {
    if (action === "start" || action === "dig" || action === "finish") return new GameError("undecoded", ZAMA_REFUSED, { retry: "undecoded", cause });
    if (action === "outfit") return new GameError("undecoded", CUSDT_REFUSED, { cause });
    if (action === "claim") return new GameError("undecoded", PAYOUT_WAITING, { cause });
    return new GameError("undecoded", SOMETHING_WRONG, { cause });
  }
  if (name === "PayoutOutOfGas" || name === "PayoutOutOfCompute") {
    return new GameError(name, "Closing the hunt needs another try. Sending it again.", { retry: "busy", cause });
  }
  if (name === "NotYetFinishable") return new GameError(name, "Only the player can finish before the dig time ends.", { cause });
  if (action === "claim" && name !== "NotLive" && name !== "UnknownHunt") return new GameError(name, PAYOUT_WAITING, { cause });
  if (name === "EnforcedPause") {
    // SoloHunt and Zama's ACL both declare EnforcedPause; only a start can meet SoloHunt's.
    if (action === "start" && (await pausedByGame(s)) === true) {
      return new GameError(name, "New hunts are paused for now. Your cUSDT was not spent.", { cause });
    }
    return new GameError(name, "Zama's network is paused for now.", { cause });
  }
  if (BUSY.has(name)) return new GameError(name, "Zama's network was busy. Sending it again.", { retry: "busy", cause });
  if (SQUARE_SEAL.has(name) || FEE_SEAL.has(name)) {
    const message = action === "dig" ? "That square did not seal properly. Trying again." : "Your fee did not seal properly. Trying again.";
    return new GameError(name, message, { retry: "fresh-input", cause });
  }
  if (INPUT_SEAL.has(name)) return new GameError(name, "That did not seal properly. Trying again.", { retry: "fresh-input", cause });
  if (name === "SafeERC20FailedOperation" || name === "ReentrancyGuardReentrantCall") {
    if (action === "outfit") return new GameError(name, "Minting test money did not go through.", { cause });
    return new GameError(name, action === "start" ? START_WRONG : SOMETHING_WRONG, { cause });
  }
  const fixed = FIXED[name];
  if (fixed !== undefined) return new GameError(name, fixed, { cause });
  if (ZAMA_HOST_ERRORS.has(name)) return new GameError(name, ZAMA_REFUSED, { cause });
  return new GameError(name, SOMETHING_WRONG, { cause });
}

/** Maps any failure of an action to a GameError with a fixed message. */
export async function explain(s: GameSession, error: unknown, action: Action): Promise<GameError> {
  if (error instanceof GameError) return error;
  if (error instanceof BundleRevert) return explainRevert(s, error.errorName, action, error);
  if (error instanceof SendError) {
    if (error.stage === "refused") return new GameError("refused", "This network is not supported.", { cause: error });
    if (error.stage === "simulate") {
      if (error.reverted) return explainRevert(s, error.errorName, action, error);
      return new GameError("rpc", "The network did not answer. Try again.", { cause: error });
    }
    if (error.stage === "send") return new GameError("send", "The send did not go through. Try again.", { cause: error });
    return new GameError("unsettled", "The network has not confirmed this yet. Try again in a minute.", { cause: error });
  }
  if (error instanceof SigningRejectedError) return new GameError("signing-rejected", "The signature was cancelled.", { cause: error });
  if (error instanceof EncryptionFailedError || error instanceof ConfigurationError) {
    return new GameError("encryption-blocked", "Encryption is blocked in this browser.", { cause: error });
  }
  if (error instanceof RelayerRequestFailedError || error instanceof RpcRateLimitError) {
    return new GameError("relayer-slow", "Zama's relayer is slow right now.", { cause: error });
  }
  if (error instanceof NotEntitledError || error instanceof DecryptionFailedError) {
    return new GameError("sealed", "Your clue is sealed on chain.", { cause: error });
  }
  if (error instanceof InvalidTransportKeyPairError || error instanceof TransportKeyPairExpiredError) {
    return new GameError("transport-key", "Please open your clues again.", { cause: error });
  }
  if (error instanceof AclPausedError) return new GameError("acl-paused", "Zama's network has paused decryption.", { cause: error });
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) return explainRevert(s, decodeRevert(reverted.raw), action, error);
    return new GameError("rpc", "The network did not answer. Try again.", { cause: error });
  }
  return new GameError("unknown", SOMETHING_WRONG, { cause: error });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Refuses every send unless the Privy wallet itself reports Sepolia (threat model C8.4). */
function assertWalletOnSepolia(s: GameSession): void {
  if (s.walletChainId() !== SEPOLIA_CAIP2) throw new GameError("wrong-chain", "This network is not supported.");
}

/** Waits until the RPC's latest block is at least `block`, and returns that latest block. */
export async function waitForBlock(publicClient: PublicClient, block: bigint): Promise<bigint> {
  const startedAt = Date.now();
  for (;;) {
    try {
      const latest = await publicClient.getBlockNumber({ cacheTime: 0 });
      if (latest >= block) return latest;
    } catch {
      // A missed poll is waited out like a lagging node.
    }
    if (Date.now() - startedAt + POLL_MS > CONFIRM_WAIT_MS) {
      throw new GameError("unsettled", "The network has not confirmed this yet. Try again in a minute.");
    }
    await sleep(POLL_MS);
  }
}

/** "Two confirmations": the latest block is at least the receipt's block plus 1 (ARCHITECTURE d). */
export function twoConfirmations(publicClient: PublicClient, receipt: TransactionReceipt): Promise<bigint> {
  return waitForBlock(publicClient, receipt.blockNumber + 1n);
}

/** The SDK returns small types as numbers, larger ones as bigints and ebool as a boolean. */
function clearOf(values: Record<string, unknown>, handle: Hex): bigint {
  const key = Object.keys(values).find((k) => k.toLowerCase() === handle.toLowerCase());
  const value = key === undefined ? undefined : values[key];
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "boolean") return value ? 1n : 0n;
  throw new GameError("bad-clear-value", SOMETHING_WRONG);
}

/** A contract revert the ABI decodes is a final answer; nothing else is. */
export function isDecodedRevert(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return reverted instanceof ContractFunctionRevertedError && reverted.data !== undefined;
}

function isFinalOpenError(error: unknown): boolean {
  return (
    isDecodedRevert(error) ||
    error instanceof SigningRejectedError ||
    error instanceof ConfigurationError ||
    error instanceof InvalidTransportKeyPairError ||
    error instanceof TransportKeyPairExpiredError
  );
}

/**
 * Opens one private value with the player's permit. A freshly mined value is not always ready, and the SDK
 * marks the errors seen then as final, so this retries every 2 s for up to 120 s on anything but a decoded
 * contract revert or an error that needs the player (ARCHITECTURE d5). A broken transport key clears the
 * player's keys and permits so the next open starts clean.
 */
export async function openPrivately(s: GameSession, handle: Hex, contractAddress: Address, sealed: string): Promise<bigint> {
  const startedAt = Date.now();
  for (;;) {
    const left = OPEN_RETRY_FOR_MS - (Date.now() - startedAt);
    try {
      const values = await s.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }], {
        timeout: Math.max(left, OPEN_RETRY_EVERY_MS),
      });
      return clearOf(values, handle);
    } catch (error) {
      if (error instanceof GameError) throw error;
      if (error instanceof InvalidTransportKeyPairError || error instanceof TransportKeyPairExpiredError) {
        await s.sdk.permits.clear().catch(() => undefined);
      }
      if (isFinalOpenError(error)) throw await explain(s, error, "open");
      if (Date.now() - startedAt + OPEN_RETRY_EVERY_MS > OPEN_RETRY_FOR_MS) throw new GameError("sealed", sealed, { cause: error });
      await sleep(OPEN_RETRY_EVERY_MS);
    }
  }
}

function permitContracts(): Address[] {
  return [SOLO_HUNT.address, CUSDT.address];
}

/**
 * Signs the one decryption permit that covers the game and cUSDT. Only ever run from a press of "Show my
 * clues and balance" or of Start (threat model C8.2). Idempotent: an existing permit means no signature.
 */
export async function grantPermit(s: GameSession): Promise<void> {
  try {
    await measure("permit signature", () => s.sdk.permits.grantPermit(permitContracts()));
  } catch (error) {
    throw await explain(s, error, "permit");
  }
}

/** True when the player already holds the permit. Never prompts. */
export async function hasPermit(s: GameSession): Promise<boolean> {
  try {
    return await s.sdk.permits.hasPermit(permitContracts());
  } catch {
    return false;
  }
}

export type Landed = { hash: Hex; receipt: TransactionReceipt };

const OUTFITTED = OUTFITTER.abi.find((item) => item.type === "event" && item.name === "Outfitted")!;
const HUNT_STARTED = SOLO_HUNT.abi.find((item) => item.type === "event" && item.name === "HuntStarted")!;
const DUG = SOLO_HUNT.abi.find((item) => item.type === "event" && item.name === "Dug")!;
const HUNT_FINISHED = SOLO_HUNT.abi.find((item) => item.type === "event" && item.name === "HuntFinished")!;
const PAYOUT_CLAIMED = SOLO_HUNT.abi.find((item) => item.type === "event" && item.name === "PayoutClaimed")!;
const REVEAL_REQUESTED = SOLO_HUNT.abi.find((item) => item.type === "event" && item.name === "RevealRequested")!;
const TREASURE_REVEALED = SOLO_HUNT.abi.find((item) => item.type === "event" && item.name === "TreasureRevealed")!;
const HUNT_PUBLISHED = SOLO_HUNT.abi.find((item) => item.type === "event" && item.name === "HuntPublished")!;

/**
 * The send threw or never showed a receipt, so the call may still have landed: look for its event from the
 * block before the send, for up to a minute, before calling it lost. This is what stops a second start or a
 * seventh dig. Returns the landed transaction, or undefined when the chain shows it did not happen.
 */
async function recheck(s: GameSession, find: () => Promise<Hex | undefined>): Promise<Landed | undefined> {
  const startedAt = Date.now();
  for (;;) {
    try {
      const hash = await find();
      if (hash !== undefined) return { hash, receipt: await s.publicClient.getTransactionReceipt({ hash }) };
    } catch {
      // A failed read is not evidence either way; keep looking until the deadline.
    }
    if (Date.now() - startedAt + RECHECK_EVERY_MS > RECHECK_FOR_MS) return undefined;
    await sleep(RECHECK_EVERY_MS);
  }
}

/**
 * Sends one call through sendCall and returns the landed transaction when the player's user operation
 * succeeded. A revert inside the bundle becomes a BundleRevert with its decoded name; a send that threw or
 * never settled is rechecked on chain with `find`.
 */
export async function sendAndLand<T extends TargetName, N extends WriteName<T>>(
  s: GameSession,
  call: { target: T; functionName: N; args: WriteArgs<T, N> },
  find: (fromBlock: bigint) => Promise<Hex | undefined>,
): Promise<Landed> {
  assertWalletOnSepolia(s);
  const before = await s.publicClient.getBlockNumber({ cacheTime: 0 }).catch(() => undefined);
  try {
    const sent = await sendCall({ ...call, player: s.player, send: s.send, publicClient: s.publicClient });
    if (!sent.userOp.success) throw new BundleRevert(sent.userOp.revertReason);
    return { hash: sent.hash, receipt: sent.receipt };
  } catch (error) {
    if (!(error instanceof SendError) || (error.stage !== "send" && error.stage !== "receipt") || before === undefined) throw error;
    const landed = await recheck(s, () => find(before));
    if (landed === undefined) throw error;
    return landed;
  }
}

/**
 * Runs `attempt` and, when it fails with an error section e says to send again on its own, runs it once more
 * with everything rebuilt (a fresh encryption for dig and start). A second busy or undecoded failure gets
 * the line section e gives for it.
 */
function withOneResend<T>(s: GameSession, action: Action, onState: OnState | undefined, attempt: () => Promise<T>): Promise<T> {
  return resendOnce((error) => explain(s, error, action), onState, attempt);
}

/** The one-resend rule itself, for any game: `explainIt` gives each failure its fixed line and says whether to send again. */
export async function resendOnce<T>(explainIt: (error: unknown) => Promise<GameError>, onState: OnState | undefined, attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (first) {
    const explained = await explainIt(first);
    if (explained.retry === undefined) throw explained;
    onState?.(explained.message);
    try {
      return await attempt();
    } catch (second) {
      const again = await explainIt(second);
      if (again.retry === "busy") throw new GameError(again.code, "Try again in a minute.", { cause: second });
      if (again.retry === "undecoded") throw new GameError(again.code, ZAMA_REFUSED, { cause: second });
      throw new GameError(again.code, again.message, { cause: second });
    }
  }
}

/**
 * d1: mints 100 test cUSDT straight into the player's wallet with `Outfitter.outfit()`. This is the call
 * only; when the site sends it on its own is the start-count rule, which the play screen applies.
 * Succeeds only on `Outfitted` for this player from the Outfitter and the user operation's success flag.
 */
export async function outfit(s: GameSession, onState?: OnState): Promise<{ hash: Hex; block: bigint }> {
  return withOneResend(s, "outfit", onState, async () => {
    onState?.("Minting 100 test cUSDT");
    const landed = await sendAndLand(s, { target: "Outfitter", functionName: "outfit", args: [] }, (fromBlock) =>
      logHash(s, { address: OUTFITTER.address, event: OUTFITTED, args: { player: s.player }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: OUTFITTER, eventName: "Outfitted", where: (args) => isAddressEqual(args.player, s.player) });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    onState?.("100 test cUSDT added");
    return { hash: landed.hash, block: landed.receipt.blockNumber };
  });
}

export type LogQuery = {
  address: Address;
  event: AbiEvent;
  args: Record<string, unknown>;
  fromBlock: bigint;
  toBlock?: bigint;
  match?: (args: Record<string, unknown>) => boolean;
};

/** Decoded logs of one event from `address` only: any contract can emit an event with the same signature. */
export type FoundLog = { args: Record<string, unknown>; transactionHash: Hex | null; blockNumber: bigint | null };

async function readLogs(s: GameSession, query: LogQuery): Promise<FoundLog[]> {
  const logs = await s.publicClient.getLogs({
    address: query.address,
    event: query.event,
    args: query.args,
    fromBlock: query.fromBlock,
    toBlock: query.toBlock,
    strict: true,
  } as Parameters<PublicClient["getLogs"]>[0]);
  return logs
    .filter((log) => isAddressEqual(log.address, query.address))
    .map((log) => ({ args: (log as { args: Record<string, unknown> }).args, transactionHash: log.transactionHash, blockNumber: log.blockNumber }))
    .filter((log) => query.match === undefined || query.match(log.args));
}

/** The transaction of the one matching log from `address` since `fromBlock`, or undefined. */
export async function logHash(s: GameSession, query: LogQuery): Promise<Hex | undefined> {
  const matching = await readLogs(s, query);
  return matching.length === 1 ? (matching[0]!.transactionHash ?? undefined) : undefined;
}

/**
 * d2: reads the player's cUSDT balance handle at `afterBlock` or later and opens it. An all-zero handle means
 * the wallet never held cUSDT and opens to 0 without asking the relayer. Needs the permit.
 */
export async function openBalance(s: GameSession, options: { afterBlock?: bigint; onState?: OnState } = {}): Promise<bigint> {
  if (!(await hasPermit(s))) throw new GameError("no-permit", "Balance sealed");
  options.onState?.("Opening your balance");
  try {
    const block = await waitForBlock(s.publicClient, options.afterBlock ?? 0n);
    const handle = await s.publicClient.readContract({ ...CUSDT, functionName: "confidentialBalanceOf", args: [s.player], blockNumber: block });
    if (!HANDLE.test(handle)) throw new GameError("bad-handle", SOMETHING_WRONG);
    if (isEncryptedValueZero(handle)) return 0n;
    const balance = await measure("open balance", () => openPrivately(s, handle, CUSDT.address, "Your balance is sealed on chain. Try opening it again."));
    if (balance < 0n) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    return balance;
  } catch (error) {
    throw await explain(s, error, "open");
  }
}

export function checkedInput(result: { encryptedValues: readonly Hex[]; inputProof: Hex }): { handle: Hex; proof: Hex } {
  const handle = result.encryptedValues[0];
  if (result.encryptedValues.length !== 1 || handle === undefined || !HANDLE.test(handle)) throw new GameError("bad-input", SOMETHING_WRONG);
  if (!/^0x[0-9a-fA-F]+$/.test(result.inputProof) || result.inputProof.length <= 2) throw new GameError("bad-input", SOMETHING_WRONG);
  return { handle, proof: result.inputProof };
}

/**
 * d3: starts a paid hunt. Checks the game is not paused, the player has no live hunt, the bank has room and
 * the opened balance covers the fee (granting the permit first when the player has none). Encrypts the fee
 * for cUSDT, sends `confidentialTransferAndCall(SoloHunt, fee, proof, "0x")`, and succeeds only on exactly one
 * `HuntStarted` for this player plus the user operation's success flag. After two confirmations it opens the
 * amount that moved, which is 5000000 when the hunt is paid and 0 when it is not. `afterBlock` is the block of
 * the last transaction that moved the player's cUSDT, so the balance is never read from a node behind it.
 */
export async function startHunt(
  s: GameSession,
  onState?: OnState,
  options: { afterBlock?: bigint | null } = {},
): Promise<{ huntId: bigint; hash: Hex; block: bigint; paid: bigint }> {
  try {
    const paused = await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "paused" });
    if (paused) throw new GameError("EnforcedPause", "New hunts are paused for now. Your cUSDT was not spent.");
    const live = await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "liveHuntOf", args: [s.player] });
    if (live !== 0n) throw new GameError("HuntAlreadyLive", "You already have a hunt going.");
    const room = await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "capacityLeft" });
    if (room === 0n) throw new GameError("BankFull", "The bank is full right now.");
    if (!(await hasPermit(s))) await grantPermit(s);
    const balance = await openBalance(s, { afterBlock: options.afterBlock ?? undefined });
    if (balance < ENTRY_FEE) throw new GameError("balance-short", "Your balance is short of the 5 cUSDT fee. Get 100 test cUSDT first.");
  } catch (error) {
    throw await explain(s, error, "start");
  }

  const started = await withOneResend(s, "start", onState, async () => {
    onState?.("Sealing your entry fee");
    const fee = checkedInput(
      await measure("encrypt the fee (euint64)", () =>
        s.sdk.encrypt({ values: [{ type: "euint64", value: ENTRY_FEE }], contractAddress: CUSDT.address, userAddress: s.player }),
      ),
    );
    onState?.("Starting your hunt");
    const landed = await sendAndLand(
      s,
      { target: "cUSDT", functionName: "confidentialTransferAndCall", args: [SOLO_HUNT.address, fee.handle, fee.proof, "0x"] },
      (fromBlock) => logHash(s, { address: SOLO_HUNT.address, event: HUNT_STARTED, args: { player: s.player }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SOLO_HUNT, eventName: "HuntStarted", where: (args) => isAddressEqual(args.player, s.player) });
    const transfer = findEvent(landed.receipt, {
      contract: CUSDT,
      eventName: "ConfidentialTransfer",
      where: (args) => isAddressEqual(args.from, s.player) && isAddressEqual(args.to, SOLO_HUNT.address),
    });
    if (event === undefined || transfer === undefined) throw new GameError("event-missing", START_WRONG);
    return { huntId: event.args.huntId, amount: transfer.args.amount, landed };
  });
  onState?.(`Hunt ${started.huntId} started`);

  try {
    await twoConfirmations(s.publicClient, started.landed.receipt);
    const paid = await measure("open the paid amount", () =>
      openPrivately(s, started.amount, CUSDT.address, "Your entry fee is sealed on chain. Try opening it again."),
    );
    if (paid !== 0n && paid !== ENTRY_FEE) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    return { huntId: started.huntId, hash: started.landed.hash, block: started.landed.receipt.blockNumber, paid };
  } catch (error) {
    throw await explain(s, error, "open");
  }
}

type HuntView = { player: Address; stage: number; digs: number; startBlock: bigint; finishBlock: bigint };

async function readHunt(s: GameSession, huntId: bigint, blockNumber: bigint): Promise<HuntView> {
  const [player, stage, digs, startBlock, finishBlock] = await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "huntOf", args: [huntId], blockNumber });
  return { player, stage, digs, startBlock, finishBlock };
}

/**
 * d5: digs one square, without opening its clue. Before sending, the hunt must be live, have a shovel left,
 * belong to this wallet and leave at least 2 blocks of its dig window. Every dig encrypts its square afresh for
 * (SoloHunt, player), sends one `dig` call, and succeeds only on exactly one `Dug` with this hunt and the
 * expected dig index plus the user operation's success flag. The square is kept in the browser with its input
 * handle. After two confirmations `handlesOf` must still hold the same clue, otherwise a reorganisation dropped
 * the dig and it is dug again once. Padding digs are this same call (d6).
 */
export async function digSquare(
  s: GameSession,
  input: { huntId: bigint; square: number },
  onState?: OnState,
): Promise<{ digIndex: number; clueHandle: Hex; squareHandle: Hex; hash: Hex; block: bigint }> {
  if (!Number.isInteger(input.square) || input.square < 0 || input.square > 255) throw new GameError("bad-square", SOMETHING_WRONG);
  if (input.huntId <= 0n) throw new GameError("UnknownHunt", "There is no hunt with that number.");

  for (let redug = false; ; redug = true) {
    const dug = await withOneResend(s, "dig", onState, () => digOnce(s, input, onState));
    let settled: boolean;
    try {
      onState?.("Waiting for the dig to settle");
      const latest = await twoConfirmations(s.publicClient, dug.landed.receipt);
      const handles = await readHandles(s, input.huntId, latest);
      settled = handles.clues[dug.digIndex]?.toLowerCase() === dug.clue.toLowerCase();
      // Dig again only when the chain no longer counts this dig; otherwise a second dig would spend a shovel.
      if (!settled && (redug || (await readHunt(s, input.huntId, latest)).digs > dug.digIndex)) {
        throw new GameError("reorg", SOMETHING_WRONG);
      }
    } catch (error) {
      throw await explain(s, error, "dig");
    }
    if (!settled) continue;
    return { digIndex: dug.digIndex, clueHandle: dug.clue, squareHandle: dug.squareHandle, hash: dug.landed.hash, block: dug.landed.receipt.blockNumber };
  }
}

/**
 * Opens one dig's clue with the bounded retry for a fresh handle: 0 to 5, or 7 on an unpaid hunt. Callers open
 * it only after digSquare returned, which is after two confirmations (g5).
 */
export async function openClue(s: GameSession, clueHandle: Hex): Promise<number> {
  try {
    const opened = await measure("open the clue", () =>
      openPrivately(s, clueHandle, SOLO_HUNT.address, "Your clue is sealed on chain. Try opening it again."),
    );
    const clue = Number(opened);
    if (!((clue >= 0 && clue <= 5) || clue === UNPAID_CLUE)) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    return clue;
  } catch (error) {
    throw await explain(s, error, "open");
  }
}

/**
 * handlesOf at a block the RPC has already reported. A load-balanced RPC can route the read to a node that has
 * not seen that block yet, which errors rather than answering stale, so the read is tried three times.
 */
async function readHandles(s: GameSession, huntId: bigint, blockNumber: bigint): Promise<{ treasure: Hex; squares: readonly Hex[]; clues: readonly Hex[] }> {
  for (let attempt = 1; ; attempt++) {
    try {
      const [treasure, , , squares, clues] = await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "handlesOf", args: [huntId], blockNumber });
      return { treasure, squares, clues };
    } catch (error) {
      if (attempt === 3 || isDecodedRevert(error)) throw error;
      await sleep(POLL_MS);
    }
  }
}

async function digOnce(
  s: GameSession,
  input: { huntId: bigint; square: number },
  onState: OnState | undefined,
): Promise<{ digIndex: number; clue: Hex; squareHandle: Hex; landed: Landed }> {
  const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
  const hunt = await readHunt(s, input.huntId, latest);
  const window = await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "digWindow", blockNumber: latest });
  if (hunt.stage !== 1) throw new GameError("NotLive", "This hunt is already closed.");
  if (hunt.digs >= SHOVELS) throw new GameError("NoShovelsLeft", "All six shovels are used.");
  if (!isAddressEqual(hunt.player, s.player)) throw new GameError("NotPlayer", "Only the player of this hunt can do that.");
  if (latest + DIG_MARGIN_BLOCKS > hunt.startBlock + window) throw new GameError("DigWindowClosed", "Digging time on this hunt is over.");
  const digIndex = hunt.digs;

  onState?.("Sealing your square");
  const sealed = checkedInput(
    await measure("encrypt the square (euint8)", () =>
      s.sdk.encrypt({ values: [{ type: "euint8", value: BigInt(input.square) }], contractAddress: SOLO_HUNT.address, userAddress: s.player }),
    ),
  );
  onState?.("Digging");
  const landed = await sendAndLand(s, { target: "SoloHunt", functionName: "dig", args: [input.huntId, sealed.handle, sealed.proof] }, (fromBlock) =>
    logHash(s, {
      address: SOLO_HUNT.address,
      event: DUG,
      args: { huntId: input.huntId },
      fromBlock,
      match: (args) => args.digIndex === digIndex,
    }),
  );
  const event = findEvent(landed.receipt, {
    contract: SOLO_HUNT,
    eventName: "Dug",
    where: (args) => args.huntId === input.huntId && args.digIndex === digIndex,
  });
  if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
  keepSquare({ player: s.player, huntId: input.huntId, digIndex, square: input.square, handle: sealed.handle });
  return { digIndex, clue: event.args.clue, squareHandle: sealed.handle, landed };
}

const LOG_WINDOW_BLOCKS = 5_000n;
const LOG_READS_AT_ONCE = 6;
const PRIZE_DIGS = [0n, 1n, 2n, 3n, 4n, 5n] as const;
const READ_TRIES = 3;

/**
 * Every log of one event from `address` between two blocks, read in windows of at most 5,000 blocks, a few
 * windows at a time and returned in block order. One window after another, the month of blocks between the
 * deploy and judging would add about 10 s to every scan.
 */
export async function scanLogs(s: GameSession, query: Omit<LogQuery, "fromBlock" | "toBlock">, fromBlock: bigint, toBlock: bigint): Promise<FoundLog[]> {
  const windows: { fromBlock: bigint; toBlock: bigint }[] = [];
  for (let from = fromBlock; from <= toBlock; from += LOG_WINDOW_BLOCKS) {
    const last = from + LOG_WINDOW_BLOCKS - 1n;
    windows.push({ fromBlock: from, toBlock: last < toBlock ? last : toBlock });
  }
  const found: FoundLog[] = [];
  for (let i = 0; i < windows.length; i += LOG_READS_AT_ONCE) {
    const batch = await Promise.all(windows.slice(i, i + LOG_READS_AT_ONCE).map((window) => readLogs(s, { ...query, ...window })));
    for (const logs of batch) found.push(...logs);
  }
  return found;
}

/**
 * d1 and d4: every hunt this player started on this game, with the block it started in, from SoloHunt's own
 * HuntStarted logs with this player, read from the deploy block. Players are counted by HuntStarted.player,
 * never by a transaction's sender (g8).
 */
export async function startedHunts(s: GameSession, toBlock: bigint): Promise<{ huntId: bigint; block: bigint }[]> {
  const logs = await scanLogs(s, { address: SOLO_HUNT.address, event: HUNT_STARTED, args: { player: s.player } }, GAME_DEPLOY_BLOCK, toBlock);
  const started = new Map<bigint, bigint>();
  for (const { args, blockNumber } of logs) {
    if (typeof args.huntId !== "bigint" || typeof args.player !== "string" || blockNumber === null) continue;
    if (isAddressEqual(args.player as Address, s.player)) started.set(args.huntId, blockNumber);
  }
  return [...started].map(([huntId, block]) => ({ huntId, block })).sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
}

/**
 * d4 and g6 from events, not one huntOf per past hunt: this player's HuntFinished logs with payoutDeferred true,
 * minus the hunts that have a PayoutClaimed log, both read from the game's deploy block.
 */
async function payoutsWaiting(s: GameSession, toBlock: bigint): Promise<bigint[]> {
  const finishLogs = await scanLogs(s, { address: SOLO_HUNT.address, event: HUNT_FINISHED, args: { player: s.player } }, GAME_DEPLOY_BLOCK, toBlock);
  const finished = finishLogs.flatMap(({ args }) =>
    typeof args.huntId === "bigint" && typeof args.payoutDeferred === "boolean" && typeof args.player === "string" && isAddressEqual(args.player as Address, s.player)
      ? [{ huntId: args.huntId, deferred: args.payoutDeferred }]
      : [],
  );
  const deferred = finished.filter((finish) => finish.deferred).map((finish) => finish.huntId);
  if (deferred.length === 0) return [];
  const claimLogs = await scanLogs(s, { address: SOLO_HUNT.address, event: PAYOUT_CLAIMED, args: { huntId: deferred } }, GAME_DEPLOY_BLOCK, toBlock);
  const claimed = claimLogs.flatMap(({ args }) => (typeof args.huntId === "bigint" ? [args.huntId] : []));
  return waitingPayouts(finished, claimed);
}

/** True when the Outfitter logged an Outfitted for this player at or after `fromBlock`: d1's rule, from chain only. */
async function outfittedSince(s: GameSession, fromBlock: bigint, toBlock: bigint): Promise<boolean> {
  const logs = await scanLogs(s, { address: OUTFITTER.address, event: OUTFITTED, args: { player: s.player } }, fromBlock, toBlock);
  return logs.some(({ args }) => typeof args.player === "string" && isAddressEqual(args.player as Address, s.player));
}

/** d4: a live hunt read at one block, with every square this device kept for it, trusted only while its handle matches. */
async function resumeHunt(s: GameSession, huntId: bigint, blockNumber: bigint, digWindow: bigint): Promise<LoadedHunt> {
  const [[player, stage, digs, startBlock], [, , , squares, clues]] = await Promise.all([
    s.publicClient.readContract({ ...SOLO_HUNT, functionName: "huntOf", args: [huntId], blockNumber }),
    s.publicClient.readContract({ ...SOLO_HUNT, functionName: "handlesOf", args: [huntId], blockNumber }),
  ]);
  if (!isAddressEqual(player, s.player)) throw new GameError("NotPlayer", "Only the player of this hunt can do that.");
  const dug: LoadedHunt["digs"] = [];
  for (let digIndex = 0; digIndex < digs; digIndex++) {
    const squareHandle = squares[digIndex]!;
    const square = keptSquare({ player: s.player, huntId, digIndex, handleOnChain: squareHandle });
    dug.push({ square: square ?? null, squareHandle, clueHandle: clues[digIndex]! });
  }
  return { id: huntId, stage, startBlock, deadlineBlock: startBlock + digWindow, digs: dug, stopped: wasStopped(s.player, huntId) };
}

/**
 * Everything the machine needs on load and after sign-in, read at one block: whether new hunts are paused, the
 * dig window and the prize table, the player's start count and whether an outfit followed their latest start
 * (d1), every earlier hunt whose payout waits, from events (d4, g6),
 * and the live hunt, if any, to resume (d4). A read a lagging node refuses is tried again at a fresh block.
 */
export async function loadGame(s: GameSession): Promise<Loaded> {
  for (let attempt = 1; ; attempt++) {
    try {
      const blockNumber = await s.publicClient.getBlockNumber({ cacheTime: 0 });
      const [paused, digWindow, live, prizes] = await Promise.all([
        s.publicClient.readContract({ ...SOLO_HUNT, functionName: "paused", blockNumber }),
        s.publicClient.readContract({ ...SOLO_HUNT, functionName: "digWindow", blockNumber }),
        s.publicClient.readContract({ ...SOLO_HUNT, functionName: "liveHuntOf", args: [s.player], blockNumber }),
        Promise.all(PRIZE_DIGS.map((digIndex) => s.publicClient.readContract({ ...SOLO_HUNT, functionName: "prizeForDig", args: [digIndex], blockNumber }))),
      ]);
      const started = await startedHunts(s, blockNumber);
      const startCount = started.length;
      let outfittedSinceLastStart = false;
      if (startCount % OUTFIT_EVERY_STARTS === 0) {
        const since = started.at(-1)?.block ?? OUTFITTER_DEPLOY_BLOCK;
        outfittedSinceLastStart = await outfittedSince(s, since, blockNumber);
      }
      const pendingClaims = (await payoutsWaiting(s, blockNumber)).filter((id) => id !== live);
      const hunt = live === 0n ? null : await resumeHunt(s, live, blockNumber, digWindow);
      return {
        paused,
        startCount,
        outfittedSinceLastStart,
        prizes: prizes.map((prize) => BigInt(prize)),
        digWindow,
        latestBlock: blockNumber,
        pendingClaims,
        hunt,
      };
    } catch (error) {
      if (error instanceof GameError || isDecodedRevert(error) || attempt === READ_TRIES) throw await explain(s, error, "load");
      await sleep(POLL_MS);
    }
  }
}

/**
 * d7: one `finish` call in its own send (g3), never with a gas limit. Succeeds only on `HuntFinished` for this
 * hunt and player plus the user operation's success flag. When the payout was not deferred, the prize transfer
 * from SoloHunt to the player is in the same receipt, and its amount handle is returned to open later.
 * PayoutOutOfGas and PayoutOutOfCompute come back with `retry` set; the machine sends the one resend.
 */
export async function finishHunt(s: GameSession, huntId: bigint): Promise<{ deferred: boolean; payoutHandle: Hex | null; hash: Hex; block: bigint }> {
  try {
    const landed = await sendAndLand(s, { target: "SoloHunt", functionName: "finish", args: [huntId] }, (fromBlock) =>
      logHash(s, { address: SOLO_HUNT.address, event: HUNT_FINISHED, args: { huntId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, {
      contract: SOLO_HUNT,
      eventName: "HuntFinished",
      where: (args) => args.huntId === huntId && isAddressEqual(args.player, s.player),
    });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    const deferred = event.args.payoutDeferred;
    const payout = deferred ? undefined : prizeTransfer(s, landed.receipt);
    return { deferred, payoutHandle: payout ?? null, hash: landed.hash, block: landed.receipt.blockNumber };
  } catch (error) {
    throw await explain(s, error, "finish");
  }
}

function prizeTransfer(s: GameSession, receipt: TransactionReceipt): Hex | undefined {
  return findEvent(receipt, {
    contract: CUSDT,
    eventName: "ConfidentialTransfer",
    where: (args) => isAddressEqual(args.from, SOLO_HUNT.address) && isAddressEqual(args.to, s.player),
  })?.args.amount;
}

/**
 * d7: claims a payout that waited, won or lost alike, so a claim says nothing about the result (g6). Succeeds on
 * `PayoutClaimed` for this hunt plus the user operation's success flag. NoPayoutPending means it was already
 * paid, which counts as done. A cUSDT refusal leaves it waiting for the player's next visit.
 */
export async function claimPayout(
  s: GameSession,
  huntId: bigint,
): Promise<{ alreadyPaid: boolean; payoutHandle: Hex | null; hash: Hex | null; block: bigint | null }> {
  try {
    const landed = await sendAndLand(s, { target: "SoloHunt", functionName: "claimPayout", args: [huntId] }, (fromBlock) =>
      logHash(s, { address: SOLO_HUNT.address, event: PAYOUT_CLAIMED, args: { huntId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SOLO_HUNT, eventName: "PayoutClaimed", where: (args) => args.huntId === huntId });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    return { alreadyPaid: false, payoutHandle: prizeTransfer(s, landed.receipt) ?? null, hash: landed.hash, block: landed.receipt.blockNumber };
  } catch (error) {
    const name = error instanceof SendError ? error.errorName : error instanceof BundleRevert ? error.errorName : undefined;
    if (name === "NoPayoutPending") return { alreadyPaid: true, payoutHandle: null, hash: null, block: null };
    throw await explain(s, error, "claim");
  }
}

/** d8: opens the prize that moved to the player, after two confirmations of its transaction (g5). */
export async function openPayout(s: GameSession, payoutHandle: Hex, afterBlock: bigint): Promise<bigint> {
  try {
    await waitForBlock(s.publicClient, afterBlock + 1n);
    const payout = await measure("open the payout", () =>
      openPrivately(s, payoutHandle, CUSDT.address, "Your payout is sealed on chain. Try opening it again."),
    );
    if (payout < 0n) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    return payout;
  } catch (error) {
    throw await explain(s, error, "open");
  }
}

const SECONDS_PER_BLOCK = 12;
const UNVERIFIED = "Unverified: Zama's signatures do not match these values.";

/** The decoded contract error a send met, in its simulation or inside the bundle. */
export function revertNameOf(error: unknown): string | undefined {
  if (error instanceof SendError) return error.errorName;
  if (error instanceof BundleRevert) return error.errorName;
  return undefined;
}

/**
 * d9: asks for the hunt's treasure to be made public with `SoloHunt.requestReveal(huntId)`, which anyone may send
 * once the reveal delay has passed. Succeeds only on `RevealRequested` for this hunt, carrying the treasure handle
 * storage holds, plus the user operation's success flag. NotFinished with the stage at 3 or 4 means someone asked
 * already: the stored handle comes back with no hash. RevealTooEarly becomes "too-early" with the opening block.
 */
export async function requestReveal(s: GameSession, huntId: bigint): Promise<{ treasureHandle: Hex; hash: Hex | null }> {
  if (huntId <= 0n) throw new GameError("UnknownHunt", "There is no hunt with that number.");
  try {
    const landed = await sendAndLand(s, { target: "SoloHunt", functionName: "requestReveal", args: [huntId] }, (fromBlock) =>
      logHash(s, { address: SOLO_HUNT.address, event: REVEAL_REQUESTED, args: { huntId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SOLO_HUNT, eventName: "RevealRequested", where: (args) => args.huntId === huntId });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    const { treasure } = await readHandles(s, huntId, landed.receipt.blockNumber);
    if (treasure.toLowerCase() !== event.args.treasure.toLowerCase()) throw new GameError("event-missing", SOMETHING_WRONG);
    return { treasureHandle: treasure, hash: landed.hash };
  } catch (error) {
    try {
      const name = revertNameOf(error);
      if (name !== "NotFinished" && name !== "RevealTooEarly") throw error;
      const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
      const hunt = await readHunt(s, huntId, latest);
      if (name === "NotFinished") {
        if (hunt.stage !== 3 && hunt.stage !== 4) throw new GameError("NotFinished", "This hunt is not finished yet.");
        return { treasureHandle: (await readHandles(s, huntId, latest)).treasure, hash: null };
      }
      const target = hunt.finishBlock + (await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "revealDelay", blockNumber: latest }));
      const minutes = Math.max(1, Math.ceil((Number(target - latest) * SECONDS_PER_BLOCK) / 60));
      throw new GameError("too-early", `The treasure opens at block ${target}, in about ${minutes} minutes.`);
    } catch (inner) {
      throw await explain(s, inner, "reveal");
    }
  }
}

/**
 * d9: opens a treasure the game has made public, with the bounded retry for a fresh value, and asks Zama's
 * KMSVerifier by eth_call whether the key holders signed exactly that square as this site encodes it. `verified`
 * is that answer. Sends nothing and needs no permit.
 */
export async function openTreasure(s: GameSession, treasureHandle: Hex): Promise<{ square: number; proof: Hex; verified: boolean }> {
  if (!HANDLE.test(treasureHandle)) throw new GameError("bad-handle", SOMETHING_WRONG);
  try {
    const opened = await measure("public decrypt of the treasure", () => publicDecrypt(s.sdk, [treasureHandle]));
    const value = opened.values[0]!;
    if (value < 0n || value > 255n) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    const square = Number(value);
    const verified = await measure("KMSVerifier check of the treasure", () => kmsAccepts(s.publicClient, [treasureHandle], encodeWords([square]), opened.proof));
    return { square, proof: opened.proof, verified };
  } catch (error) {
    if (error instanceof PublicDecryptError) throw new GameError("relayer-slow", "Zama's relayer is slow right now.", { cause: error });
    throw await explain(s, error, "open");
  }
}

/**
 * d9: stores the treasure on chain with `SoloHunt.confirmReveal(huntId, square, proof)`, which anyone may send.
 * Before anything is signed, KMSVerifier must accept this square and proof for the treasure handle storage holds;
 * otherwise nothing is sent and it throws "unverified". Succeeds only on `TreasureRevealed` for this hunt and
 * square plus the user operation's success flag. NotRevealRequested with the stage at 4 means someone confirmed
 * first: done, with no hash.
 */
export async function confirmReveal(s: GameSession, huntId: bigint, square: number, proof: Hex): Promise<{ hash: Hex | null }> {
  if (huntId <= 0n) throw new GameError("UnknownHunt", "There is no hunt with that number.");
  if (!Number.isInteger(square) || square < 0 || square > 255) throw new GameError("bad-square", SOMETHING_WRONG);
  try {
    const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
    const { treasure } = await readHandles(s, huntId, latest);
    if (!(await kmsAccepts(s.publicClient, [treasure], encodeWords([square]), proof))) throw new GameError("unverified", UNVERIFIED);
    const landed = await sendAndLand(s, { target: "SoloHunt", functionName: "confirmReveal", args: [huntId, square, proof] }, (fromBlock) =>
      logHash(s, { address: SOLO_HUNT.address, event: TREASURE_REVEALED, args: { huntId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, {
      contract: SOLO_HUNT,
      eventName: "TreasureRevealed",
      where: (args) => args.huntId === huntId && args.square === square,
    });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    return { hash: landed.hash };
  } catch (error) {
    try {
      const name = revertNameOf(error);
      if (name === "InvalidKMSSignatures") throw new GameError(name, "Zama's signature on the treasure did not check out.");
      if (name !== "NotRevealRequested") throw error;
      const hunt = await readHunt(s, huntId, await s.publicClient.getBlockNumber({ cacheTime: 0 }));
      if (hunt.stage === 4) return { hash: null };
      throw new GameError(name, SOMETHING_WRONG);
    } catch (inner) {
      throw await explain(s, inner, "reveal");
    }
  }
}

/**
 * d9: the player makes every dug square and clue, the paid flag and the winnings decryptable by anyone with
 * `SoloHunt.publish(huntId)`, once the stage is 3 or 4. It cannot be undone. Succeeds only on `HuntPublished` for
 * this hunt plus the user operation's success flag. AlreadyPublished counts as done, with no hash; NotPlayer
 * becomes "not-player".
 */
export async function publishHunt(s: GameSession, huntId: bigint): Promise<{ hash: Hex | null }> {
  if (huntId <= 0n) throw new GameError("UnknownHunt", "There is no hunt with that number.");
  try {
    const landed = await sendAndLand(s, { target: "SoloHunt", functionName: "publish", args: [huntId] }, (fromBlock) =>
      logHash(s, { address: SOLO_HUNT.address, event: HUNT_PUBLISHED, args: { huntId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SOLO_HUNT, eventName: "HuntPublished", where: (args) => args.huntId === huntId });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    return { hash: landed.hash };
  } catch (error) {
    const name = revertNameOf(error);
    if (name === "AlreadyPublished") return { hash: null };
    if (name === "NotPlayer") throw new GameError("not-player", "Only the player of this hunt can do that.");
    if (name === "NotRevealed") throw new GameError(name, "You can publish once the treasure is being revealed.");
    throw await explain(s, error, "publish");
  }
}

/*
 * The player's Stop is not on chain, so this device remembers it per hunt, keyed like the squares, and a reload
 * carries on padding instead of handing the remaining shovels back to the player (d6).
 */
const STOP_KEY_PREFIX = "soodu:stopped";

function stopKey(player: Address, huntId: bigint): string {
  return [STOP_KEY_PREFIX, CHAIN_ID, getAddress(SOLO_HUNT.address), getAddress(player), huntId.toString()].join(":");
}

export function keepStopped(player: Address, huntId: bigint): void {
  try {
    localStorage.setItem(stopKey(player, huntId), "1");
  } catch {
    // Without storage a reload shows the hunt as live digging; the player can press Stop again.
  }
}

export function wasStopped(player: Address, huntId: bigint): boolean {
  try {
    return localStorage.getItem(stopKey(player, huntId)) === "1";
  } catch {
    return false;
  }
}

/*
 * d4's square store. Only the game can open a dug square, so the browser keeps each one, keyed by chain,
 * game, player, hunt and dig index, with the input handle it was sent as. Zama stores that very handle, so a
 * kept square is trusted only while it equals handlesOf(huntId).squares[digIndex] (threat model C8.6).
 */
const SQUARE_KEY_PREFIX = "soodu:square";

function squareKey(player: Address, huntId: bigint, digIndex: number): string {
  return [SQUARE_KEY_PREFIX, CHAIN_ID, getAddress(SOLO_HUNT.address), getAddress(player), huntId.toString(), digIndex].join(":");
}

export function keepSquare(input: { player: Address; huntId: bigint; digIndex: number; square: number; handle: Hex }): void {
  try {
    localStorage.setItem(squareKey(input.player, input.huntId, input.digIndex), JSON.stringify({ square: input.square, handle: input.handle }));
  } catch {
    // Storage can be full or blocked; the dig stands on chain and the clue shows by dig number instead.
  }
}

/** The kept square for a dig, or undefined when there is none or its handle no longer matches the chain's. */
export function keptSquare(input: { player: Address; huntId: bigint; digIndex: number; handleOnChain: Hex }): number | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(squareKey(input.player, input.huntId, input.digIndex));
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const { square, handle } = (kept ?? {}) as { square?: unknown; handle?: unknown };
  if (typeof square !== "number" || !Number.isInteger(square) || square < 0 || square > 255) return undefined;
  if (typeof handle !== "string" || !HANDLE.test(handle)) return undefined;
  return handle.toLowerCase() === input.handleOnChain.toLowerCase() ? square : undefined;
}
