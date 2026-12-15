// Sepolia clients, ABIs, revert decoding and the one sender. Every send passes the scope guard and is
// signed by the security wallet only. Copied in spirit from packages/contracts/scripts/lib/chain.ts so
// this folder stands alone.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
  type HttpTransport,
  type PrivateKeyAccount,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  decodeEventLog,
  encodeFunctionData,
  http,
  isAddressEqual,
  parseAbi,
  parseAbiItem,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { expectedAddress, redact, rpcUrl, securityKey } from "./env.js";
import { readTransport } from "./rpc.js";
import { type Scope, halt, openScope } from "./scope.js";

const RECEIPT_TIMEOUT_MS = 300_000;
const READ_ATTEMPTS = 10;
const READ_RETRY_MS = 2_000;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function seconds(since: number): string {
  return ((Date.now() - since) / 1000).toFixed(1);
}

export function txLink(hash: Hex): string {
  return `https://sepolia.etherscan.io/tx/${hash}`;
}

/** One line of error text that is safe to print. */
export function describe(error: unknown): string {
  const e = error as { constructor?: { name?: string }; shortMessage?: string; message?: string };
  const text = redact((e?.shortMessage ?? e?.message ?? String(error)).split("\n")[0] ?? "");
  return `${e?.constructor?.name ?? typeof error}: ${text.slice(0, 220)}`;
}

function artifact(name: string): { abi: Abi; deployedBytecode: { object: Hex; immutableReferences?: Record<string, { start: number; length: number }[]> } } {
  const path = fileURLToPath(new URL(`../../out/${name}.sol/${name}.json`, import.meta.url));
  if (!existsSync(path)) halt(`no build of ${name} in security/out. Run the script through npm run attack so it builds first.`);
  return JSON.parse(readFileSync(path, "utf8")) as ReturnType<typeof artifact>;
}

export function gameArtifact(): ReturnType<typeof artifact> {
  return artifact("SoloHunt");
}

export function outfitterArtifact(): ReturnType<typeof artifact> {
  return artifact("Outfitter");
}

export function islandArtifact(): ReturnType<typeof artifact> {
  return artifact("SharedIsland");
}

export const cusdtAbi = parseAbi([
  "function confidentialBalanceOf(address account) view returns (bytes32)",
  "function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)",
  "function confidentialTransferFromAndCall(address from, address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function underlying() view returns (address)",
  "function decimals() view returns (uint8)",
  "function rate() view returns (uint256)",
  "function maxTotalSupply() view returns (uint256)",
  "function inferredTotalSupply() view returns (uint256)",
  "event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

export const aclAbi = parseAbi([
  "function persistAllowed(bytes32 handle, address account) view returns (bool)",
  "function isAllowed(bytes32 handle, address account) view returns (bool)",
  "function isAllowedForDecryption(bytes32 handle) view returns (bool)",
  "event Allowed(address indexed caller, address indexed account, bytes32 handle)",
  "event AllowedForDecryption(address indexed caller, bytes32[] handlesList)",
]);

/** Errors raised below the game: Zama's host contracts, its FHE library, the token and OpenZeppelin. */
export const foreignErrorsAbi = parseAbi([
  "error DeserializingInputProofFail()",
  "error EmptyInputProof()",
  "error InvalidChainId()",
  "error InvalidIndex()",
  "error InvalidInputHandle()",
  "error InvalidHandleVersion()",
  "error NotASigner()",
  "error InvalidSigner(address signerRecovered)",
  "error SignatureThresholdNotReached(uint256 numSignatures)",
  "error ZeroSignature()",
  "error SignaturesVerificationFailed()",
  "error SignatureNotSorted()",
  "error ACLNotAllowed(bytes32 handle, address account)",
  "error InvalidType()",
  "error SenderNotAllowed(address sender)",
  "error SenderDenied(address sender)",
  "error SenderNotAllowedToUseHandle(bytes32 handle, address sender)",
  "error InvalidKMSSignatures()",
  "error KMSInvalidSigner(address invalidSigner)",
  "error KMSSignatureThresholdNotReached(uint256 numSignatures)",
  "error KMSZeroSignature()",
  "error KMSSignaturesNotSorted()",
  "error ECDSAInvalidSignature()",
  "error ECDSAInvalidSignatureLength(uint256 length)",
  "error ECDSAInvalidSignatureS(bytes32 s)",
  "error DeserializingDecryptionProofFail()",
  "error DeserializingExtraDataFail()",
  "error EmptyDecryptionProof()",
  "error InvalidKMSContext(uint256 kmsContextId)",
  "error UnsupportedExtraDataVersion(uint8 version)",
  "error HCUBlockLimitExceeded()",
  "error HCUTransactionLimitExceeded()",
  "error HCUTransactionDepthLimitExceeded()",
  "error OwnableUnauthorizedAccount(address account)",
  "error OwnableInvalidOwner(address owner)",
  "error EnforcedPause()",
  "error ExpectedPause()",
  "error ReentrancyGuardReentrantCall()",
  "error SafeERC20FailedOperation(address token)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC7984InvalidReceiver(address receiver)",
  "error ERC7984InvalidSender(address sender)",
  "error ERC7984UnauthorizedSpender(address holder, address spender)",
  "error ERC7984ZeroBalance(address holder)",
  "error ERC7984UnauthorizedUseOfEncryptedAmount(bytes32 amount, address user)",
  "error ERC7984UnauthorizedCaller(address caller)",
  "error ERC7984TotalSupplyOverflow()",
  "error UserRestricted(address account)",
]);

export type CallOutcome = { reverted: false; result: unknown } | { reverted: true; name: string; detail: string };

function revertOf(error: unknown): ContractFunctionRevertedError | undefined {
  const found = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
  return found instanceof ContractFunctionRevertedError ? found : undefined;
}

function rawRevertData(error: unknown): Hex | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const holder = error.walk((e) => typeof (e as { data?: unknown }).data === "string") as { data?: unknown } | null;
  return typeof holder?.data === "string" && holder.data.startsWith("0x") ? (holder.data as Hex) : undefined;
}

function named(abi: Abi, data: Hex | undefined): { name: string; detail: string } | undefined {
  if (data === undefined || data.length < 10) return undefined;
  try {
    const decoded = decodeErrorResult({ abi, data });
    const args = decoded.args?.length ? `(${decoded.args.map(String).join(", ")})` : "";
    return { name: decoded.errorName, detail: `${decoded.errorName}${args}` };
  } catch {
    return { name: `unknown error ${data.slice(0, 10)}`, detail: `unknown error ${data.slice(0, 10)}` };
  }
}

function outcomeOf(abi: Abi, error: unknown): { name: string; detail: string } | undefined {
  const reverted = revertOf(error);
  if (reverted?.data?.errorName !== undefined) {
    const args = reverted.data.args?.length ? `(${reverted.data.args.map(String).join(", ")})` : "";
    return { name: reverted.data.errorName, detail: `${reverted.data.errorName}${args}` };
  }
  const fromData = named(abi, rawRevertData(error));
  if (fromData !== undefined) return fromData;
  if (reverted !== undefined) return { name: "no reason", detail: reverted.signature ? `unknown error ${reverted.signature}` : "no reason" };
  const text = error instanceof BaseError ? `${error.shortMessage} ${error.details ?? ""}` : "";
  if (/execution reverted|out of gas|revert/i.test(text)) return { name: "no reason", detail: redact(text).slice(0, 120) };
  return undefined;
}

/**
 * Runs `call` (an eth_call or a gas estimate) and reports whether it reverted and with which error. A
 * revert is an answer; only transport faults are retried.
 */
export async function tryCall(abi: Abi, call: () => Promise<unknown>): Promise<CallOutcome> {
  for (let attempt = 1; ; attempt++) {
    try {
      return { reverted: false, result: await call() };
    } catch (error) {
      const outcome = outcomeOf(abi, error);
      if (outcome !== undefined) return { reverted: true, ...outcome };
      if (attempt === READ_ATTEMPTS) throw new Error(`eth_call failed: ${describe(error)}`);
      await sleep(READ_RETRY_MS);
    }
  }
}

/** Retries a read a load-balanced RPC may briefly not have; a decoded revert is thrown at once. */
export async function settled<T>(label: string, read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const reverted = revertOf(error);
      if (reverted?.data?.errorName !== undefined) throw new Error(`${label}: reverted ${reverted.data.errorName}`);
      if (attempt === READ_ATTEMPTS) throw new Error(`${label}: ${describe(error)}`);
      await sleep(READ_RETRY_MS);
    }
  }
}

/** Public endpoints refuse a wide log range (publicnode stops at 50,000 blocks), so logs are read in windows. */
const LOG_RANGE = 5_000n;
const LOG_READS_AT_ONCE = 6;

export type KeyWallet = WalletClient<HttpTransport, typeof sepolia, PrivateKeyAccount>;

export type TxRow = { step: string; hash: Hex; block: bigint; status: "success" | "reverted"; gasLimit: bigint; gasUsed: bigint };

export type SendRequest = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; gas?: bigint };

export type Mined = { receipt: TransactionReceipt; gasLimit: bigint; input: Hex; reason?: string };

export type Chain = {
  publicClient: PublicClient;
  scope: Scope;
  gameAbi: Abi;
  outfitterAbi: Abi;
  islandAbi: Abi;
  /** The game's ABI plus every error raised below it, for decoding. */
  callAbi: Abi;
  wallet: PrivateKeyAccount;
  walletClient: KeyWallet;
  rows: TxRow[];
  /**
   * Signs with the security wallet, sends, waits for the receipt. Throws on a mined revert unless
   * `expectRevert` is set, in which case the revert reason is read back by eth_call at the mined block.
   */
  send(step: string, request: SendRequest, options?: { expectRevert?: boolean }): Promise<Mined>;
  /** An eth_call from any address at any block: nothing is signed or sent. */
  call(from: Address, request: SendRequest, blockNumber?: bigint): Promise<CallOutcome>;
  read<T>(address: Address, abi: Abi, functionName: string, args?: readonly unknown[], blockNumber?: bigint): Promise<T>;
  head(): Promise<bigint>;
  headAtLeast(block: bigint): Promise<bigint>;
  /** The game's logs of one event, from its deploy block to `toBlock`, in chain order. `event` is a signature such as "event HuntPublished(uint256 indexed huntId)". */
  gameLogs<T>(event: string, toBlock: bigint, args?: Record<string, unknown>): Promise<T[]>;
  /** The same read for any contract in scope, such as one of Zama's: its logs of one event since the game's deploy block. */
  logs<T>(address: Address, event: string, toBlock: bigint, args?: Record<string, unknown>): Promise<T[]>;
  /** A fresh key that is never funded or kept: it signs permits and gives eth_calls a sender. */
  throwaway(): { account: PrivateKeyAccount; walletClient: KeyWallet };
  events(receipt: TransactionReceipt, address: Address, abi: Abi, name: string): Record<string, unknown>[];
};

export async function openChain(): Promise<Chain> {
  const publicClient = createPublicClient({ chain: sepolia, transport: readTransport() }) as PublicClient;
  const scope = await openScope(publicClient);

  const key = securityKey();
  if (key === undefined) halt("SECURITY_TESTNET_KEY is not set to a 32-byte hex key in the root .env.");
  const wallet = privateKeyToAccount(key);
  if (expectedAddress !== undefined && !isAddressEqual(wallet.address, expectedAddress as Address)) {
    halt("SECURITY_TESTNET_KEY does not belong to SECURITY_TESTNET_ADDRESS.");
  }
  if (isAddressEqual(wallet.address, scope.deployer)) halt("the key given is the deployer's, and this audit never signs with it.");
  const walletClient = createWalletClient({ account: wallet, chain: sepolia, transport: http(rpcUrl, { timeout: 60_000, retryCount: 3 }) });

  const gameAbi = gameArtifact().abi;
  const outfitterAbi = outfitterArtifact().abi;
  const islandAbi = islandArtifact().abi;
  // An error both games declare decodes the same from either list, so the island's are added only when new.
  const named = new Set(gameAbi.filter((item) => item.type === "error").map((item) => item.name));
  const islandErrors = islandAbi.filter((item) => item.type === "error" && !named.has(item.name));
  const callAbi = [...gameAbi, ...outfitterAbi.filter((item) => item.type === "error"), ...islandErrors, ...foreignErrorsAbi] as Abi;
  const rows: TxRow[] = [];
  let nonce: number | undefined;

  const chain: Chain = {
    publicClient,
    scope,
    gameAbi,
    outfitterAbi,
    islandAbi,
    callAbi,
    wallet,
    walletClient,
    rows,
    async send(step, request, options = {}) {
      scope.maySend(request.address, request.functionName);
      // Checked again right before signing, so a script stays on Sepolia however it got here.
      if ((await publicClient.getChainId()) !== scope.chainId) halt("the chain id changed under the script.");
      nonce ??= await publicClient.getTransactionCount({ address: wallet.address, blockTag: "pending" });
      const data = encodeFunctionData({ abi: request.abi, functionName: request.functionName, args: request.args ?? [] });
      let gas = request.gas;
      if (gas === undefined) {
        const estimate = await tryCall(callAbi, () => publicClient.estimateGas({ account: wallet.address, to: request.address, data }));
        if (estimate.reverted) throw new Error(`${step}: would revert ${estimate.detail}; not sent`);
        gas = ((estimate.result as bigint) * 12n) / 10n;
      }
      const hash = await walletClient.sendTransaction({ to: request.address, data, gas, nonce });
      nonce++;
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2_000 });
      rows.push({ step, hash, block: receipt.blockNumber, status: receipt.status, gasLimit: gas, gasUsed: receipt.gasUsed });
      if (receipt.status === "success") {
        if (options.expectRevert) return { receipt, gasLimit: gas, input: data };
        return { receipt, gasLimit: gas, input: data };
      }
      if (!options.expectRevert) throw new Error(`${step} was mined but reverted (${txLink(hash)})`);
      const replay = await tryCall(callAbi, () =>
        publicClient.call({ account: wallet.address, to: request.address, data, gas, blockNumber: receipt.blockNumber }),
      );
      return { receipt, gasLimit: gas, input: data, reason: replay.reverted ? replay.detail : "the replay by eth_call did not revert" };
    },
    call(from, request, blockNumber) {
      scope.mayRead(request.address);
      return tryCall(callAbi, () =>
        publicClient.simulateContract({
          address: request.address,
          abi: [...request.abi, ...callAbi.filter((item) => item.type === "error")] as Abi,
          functionName: request.functionName,
          args: request.args ?? [],
          account: from,
          gas: request.gas,
          blockNumber,
        }).then((simulated) => simulated.result as unknown),
      );
    },
    read<T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> {
      scope.mayRead(address);
      return settled(functionName, () => publicClient.readContract({ address, abi, functionName, args, blockNumber }) as Promise<T>);
    },
    head() {
      return settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 }));
    },
    async headAtLeast(block) {
      for (;;) {
        const head = await chain.head();
        if (head >= block) return head;
        await sleep(4_000);
      }
    },
    gameLogs<T>(event: string, toBlock: bigint, args?: Record<string, unknown>): Promise<T[]> {
      return chain.logs<T>(scope.game, event, toBlock, args);
    },
    async logs<T>(address: Address, event: string, toBlock: bigint, args?: Record<string, unknown>): Promise<T[]> {
      scope.mayRead(address);
      const item = parseAbiItem(event) as AbiEvent;
      const windows: [bigint, bigint][] = [];
      for (let start = scope.gameBlock; start <= toBlock; start += LOG_RANGE) {
        windows.push([start, start + LOG_RANGE - 1n < toBlock ? start + LOG_RANGE - 1n : toBlock]);
      }
      const logs: T[] = [];
      for (let i = 0; i < windows.length; i += LOG_READS_AT_ONCE) {
        const parts = await Promise.all(
          windows.slice(i, i + LOG_READS_AT_ONCE).map(([fromBlock, end]) =>
            settled(`${item.name} logs ${fromBlock} to ${end}`, () =>
              publicClient.getLogs({ address, event: item, args, fromBlock, toBlock: end } as Parameters<PublicClient["getLogs"]>[0]),
            ),
          ),
        );
        for (const part of parts) logs.push(...(part as unknown as T[]));
      }
      return logs;
    },
    throwaway() {
      const account = privateKeyToAccount(generatePrivateKey());
      return { account, walletClient: createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) }) };
    },
    events(receipt, address, abi, name) {
      const found: Record<string, unknown>[] = [];
      for (const log of receipt.logs) {
        if (!isAddressEqual(log.address, address)) continue;
        try {
          const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
          if (decoded.eventName === name) found.push(decoded.args as unknown as Record<string, unknown>);
        } catch {
          continue;
        }
      }
      return found;
    },
  };
  return chain;
}
