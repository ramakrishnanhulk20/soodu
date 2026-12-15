// What both prove scripts need from Sepolia: settings, the deployment record, ABIs, clients that send
// with one local nonce counter, and revert decoding. No key, .env value or RPC URL is ever printed.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  type Abi,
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
  decodeEventLog,
  getAddress,
  http,
  isAddress,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { DEFAULT_RPC_URL, currentFirst } from "./rpc.js";

export const SEPOLIA_CHAIN_ID = 11_155_111;
const RECEIPT_TIMEOUT_MS = 300_000;
const READ_ATTEMPTS = 10;
const READ_RETRY_MS = 2_000;

// Parsed into a private object: only the keys below are read. A value set in the shell wins over the file.
const env: Record<string, string> = {};
loadEnv({ path: fileURLToPath(new URL("../../../../.env", import.meta.url)), quiet: true, processEnv: env });
const setting = (name: string): string | undefined => process.env[name]?.trim() || env[name]?.trim() || undefined;
export const rpcUrl = setting("SEPOLIA_RPC_URL") ?? DEFAULT_RPC_URL;

export function stop(message: string, code = 1): never {
  console.log(message);
  process.exit(code);
}

/** Error text safe to print: viem messages can carry the RPC URL, which may hold an API key. */
export function describe(error: unknown): string {
  const e = error as { constructor?: { name?: string }; code?: unknown; shortMessage?: string; message?: string };
  const text = (e?.shortMessage ?? e?.message ?? String(error)).split("\n")[0].split(rpcUrl).join("<rpc>");
  return `${e?.constructor?.name ?? typeof error} (code ${String(e?.code ?? "none")}): ${text.slice(0, 200)}`;
}

export function seconds(since: number): string {
  return ((Date.now() - since) / 1000).toFixed(1);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function txLink(hash: Hex): string {
  return `https://sepolia.etherscan.io/tx/${hash}`;
}

/** `--name value` options and the value-less `flags`; everything else is positional. */
export function parseArgs(
  argv: readonly string[],
  flags: ReadonlySet<string> = new Set(),
): { positional: string[]; options: Map<string, string | true> } {
  const positional: string[] = [];
  const options = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--") && !flags.has(arg)) {
      options.set(arg, next);
      i++;
    } else {
      options.set(arg, true);
    }
  }
  return { positional, options };
}

function asKey(raw: string, source: string): Hex {
  const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) stop(`${source} is not a 32-byte hex private key. Nothing was sent.`);
  return key;
}

/** The player key: `--player-key-file <path>` (JSON `{ "privateKey": "0x..." }`) wins over PLAYER_PRIVATE_KEY. */
export function playerKey(options: Map<string, string | true>): { key: Hex; source: string } {
  const file = options.get("--player-key-file");
  if (file === true) stop("--player-key-file needs a path. Nothing was sent.");
  if (file !== undefined) {
    if (!existsSync(file)) stop(`No file at ${file}. Nothing was sent.`);
    let parsed: { privateKey?: unknown };
    try {
      parsed = JSON.parse(readFileSync(file, "utf8")) as { privateKey?: unknown };
    } catch {
      stop(`${file} is not JSON of the shape { "privateKey": "0x..." }. Nothing was sent.`);
    }
    if (typeof parsed.privateKey !== "string") stop(`${file} has no privateKey string. Nothing was sent.`);
    return { key: asKey(parsed.privateKey.trim(), file), source: file };
  }
  const fromEnv = setting("PLAYER_PRIVATE_KEY");
  if (!fromEnv) stop("Give the player key: set PLAYER_PRIVATE_KEY, or pass --player-key-file <path>. Nothing was sent.");
  return { key: asKey(fromEnv, "PLAYER_PRIVATE_KEY"), source: "PLAYER_PRIVATE_KEY" };
}

/** The deployer key from .env, for a send the team makes in its own name, such as a deposit into the island's pot. */
export function deployerKey(): Hex {
  const fromEnv = setting("DEPLOYER_PRIVATE_KEY");
  if (!fromEnv) stop("DEPLOYER_PRIVATE_KEY is not set. Nothing was sent.");
  return asKey(fromEnv, "DEPLOYER_PRIVATE_KEY");
}

export type Deployment = { game: Address; outfitter: Address; cusdt: Address };

export function loadDeployment(): Deployment {
  const path = fileURLToPath(new URL("../../deployments/sepolia.json", import.meta.url));
  if (!existsSync(path)) stop("No deployments/sepolia.json. Nothing was sent.");
  const record = JSON.parse(readFileSync(path, "utf8")) as {
    chainId?: unknown;
    tokens?: { cusdt?: unknown };
    contracts?: { SoloHunt?: { address?: unknown }; Outfitter?: { address?: unknown } };
  };
  if (record.chainId !== SEPOLIA_CHAIN_ID) stop("deployments/sepolia.json is not a Sepolia record. Nothing was sent.");
  const pick = (value: unknown, name: string): Address => {
    if (typeof value !== "string" || !isAddress(value)) stop(`deployments/sepolia.json has no valid ${name} address. Nothing was sent.`);
    return getAddress(value);
  };
  return {
    game: pick(record.contracts?.SoloHunt?.address, "SoloHunt"),
    outfitter: pick(record.contracts?.Outfitter?.address, "Outfitter"),
    cusdt: pick(record.tokens?.cusdt, "cUSDT"),
  };
}

/** The shared island's address from the same record. It is deployed by its own script, after the solo hunt. */
export function loadIsland(): Address {
  const path = fileURLToPath(new URL("../../deployments/sepolia.json", import.meta.url));
  if (!existsSync(path)) stop("No deployments/sepolia.json. Nothing was sent.");
  const record = JSON.parse(readFileSync(path, "utf8")) as { chainId?: unknown; contracts?: { SharedIsland?: { address?: unknown } } };
  if (record.chainId !== SEPOLIA_CHAIN_ID) stop("deployments/sepolia.json is not a Sepolia record. Nothing was sent.");
  const value = record.contracts?.SharedIsland?.address;
  if (typeof value !== "string" || !isAddress(value)) stop("deployments/sepolia.json has no SharedIsland. Run npm run deploy:island first. Nothing was sent.");
  return getAddress(value);
}

export function loadAbi(name: "SoloHunt" | "Outfitter" | "SharedIsland"): Abi {
  const path = fileURLToPath(new URL(`../../artifacts/contracts/${name}.sol/${name}.json`, import.meta.url));
  if (!existsSync(path)) stop(`No ${name} build found. Run npm run compile first.`);
  return (JSON.parse(readFileSync(path, "utf8")) as { abi: Abi }).abi;
}

export const cusdtAbi = parseAbi([
  "function confidentialBalanceOf(address account) view returns (bytes32)",
  "function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)",
]);

/** Errors Zama's host contracts raise, so a refused input decodes to a name instead of a bare selector. */
export const zamaErrorsAbi = parseAbi([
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
  "error ACLNotAllowed(bytes32 handle, address account)",
  "error InvalidType()",
  "error SenderNotAllowed(address sender)",
  "error SenderDenied(address sender)",
]);

export const zamaInputErrors = new Set([
  "DeserializingInputProofFail",
  "EmptyInputProof",
  "InvalidChainId",
  "InvalidIndex",
  "InvalidInputHandle",
  "InvalidHandleVersion",
  "NotASigner",
  "InvalidSigner",
  "SignatureThresholdNotReached",
  "ZeroSignature",
  "SignaturesVerificationFailed",
  "InvalidType",
]);

export async function sepoliaClient(): Promise<PublicClient> {
  // Reads fall through to an endpoint that keeps history; sends go to rpcUrl alone (sender, below).
  const publicClient = createPublicClient({ chain: sepolia, transport: currentFirst(rpcUrl) });
  const chainId = await publicClient.getChainId();
  if (chainId !== SEPOLIA_CHAIN_ID) stop(`Connected to chain ${chainId}, not Sepolia (${SEPOLIA_CHAIN_ID}). Nothing was sent.`);
  return publicClient as PublicClient;
}

/**
 * A load-balanced RPC can answer from a node a block or two behind, which has no state yet for a fresh
 * block, so reads are retried. A revert the ABI decodes (UnknownHunt, say) is the contract's own answer
 * and is thrown at once: asking again cannot change it.
 */
export async function settled<T>(label: string, read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const definite = definiteRevert(error);
      if (definite !== undefined) throw new Error(`${label}: reverted ${definite}`);
      if (attempt === READ_ATTEMPTS) throw new Error(`${label}: ${describe(error)}`);
      await sleep(READ_RETRY_MS);
    }
  }
}

function revertOf(error: unknown): ContractFunctionRevertedError | undefined {
  const found = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
  return found instanceof ContractFunctionRevertedError ? found : undefined;
}

function revertText(reverted: ContractFunctionRevertedError): { name: string; detail: string } {
  const name = reverted.data?.errorName ?? (reverted.signature ? `unknown error ${reverted.signature}` : "no reason");
  const args = reverted.data?.args?.length ? `(${reverted.data.args.map(String).join(", ")})` : "";
  return { name, detail: `${name}${args}` };
}

/** The decoded error, with its arguments, when `error` is a revert the ABI in use decodes; otherwise undefined. */
export function definiteRevert(error: unknown): string | undefined {
  const reverted = revertOf(error);
  return reverted?.data?.errorName === undefined ? undefined : revertText(reverted).detail;
}

/** Waits until the RPC's head is at least `block`, polling every few seconds. */
export async function headAtLeast(publicClient: PublicClient, block: bigint): Promise<bigint> {
  for (;;) {
    const head = await settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 }));
    if (head >= block) return head;
    await sleep(4_000);
  }
}

/** A wallet client bound to Sepolia and one local key, so writes need neither chain nor account. */
export type KeyWallet = WalletClient<HttpTransport, typeof sepolia, PrivateKeyAccount>;

export type TxRow = { step: string; hash: string; gasLimit: string; gasUsed: string; seconds: string };

export type Sender = {
  account: PrivateKeyAccount;
  address: Address;
  walletClient: KeyWallet;
  rows: TxRow[];
  /** Sends, waits for the receipt and throws on a mined revert. `seconds` covers send to receipt. */
  mined(step: string, send: (nonce: number) => Promise<Hex>): Promise<{ receipt: TransactionReceipt; gasLimit: bigint; seconds: string }>;
};

export async function sender(publicClient: PublicClient, key: Hex): Promise<Sender> {
  const account = privateKeyToAccount(key);
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) });
  const rows: TxRow[] = [];
  // One local nonce counter: a load-balanced RPC can briefly report a stale count right after a receipt.
  let nonce = await publicClient.getTransactionCount({ address: account.address, blockTag: "pending" });
  return {
    account,
    address: account.address,
    walletClient,
    rows,
    async mined(step, send) {
      const startedAt = Date.now();
      const hash = await send(nonce);
      nonce++;
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2_000 });
      const sent = await settled(`transaction ${hash}`, () => publicClient.getTransaction({ hash }));
      const took = seconds(startedAt);
      rows.push({ step, hash, gasLimit: sent.gas.toString(), gasUsed: receipt.gasUsed.toString(), seconds: took });
      if (receipt.status !== "success") throw new Error(`${step} was mined but reverted (${txLink(hash)})`);
      return { receipt, gasLimit: sent.gas, seconds: took };
    },
  };
}

export function eventArgs(abi: Abi, receipt: TransactionReceipt, address: Address, name: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== address.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
      if (decoded.eventName === name) found.push(decoded.args as unknown as Record<string, unknown>);
    } catch {
      continue;
    }
  }
  return found;
}

export type CallOutcome = { reverted: false } | { reverted: true; name: string; detail: string };

/**
 * Runs an eth_call and reports whether it reverted and with which error. A revert is an answer, not a
 * fault, so only transport errors are retried.
 */
export async function tryCall(call: () => Promise<unknown>): Promise<CallOutcome> {
  for (let attempt = 1; ; attempt++) {
    try {
      await call();
      return { reverted: false };
    } catch (error) {
      const reverted = revertOf(error);
      if (reverted !== undefined) return { reverted: true, ...revertText(reverted) };
      if (attempt === READ_ATTEMPTS) throw new Error(`eth_call failed: ${describe(error)}`);
      await sleep(READ_RETRY_MS);
    }
  }
}
