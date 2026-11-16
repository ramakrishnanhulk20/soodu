// The Zama SDK as the prove scripts use it: one SDK per party with its own storage, the bounded retry
// for freshly mined values, clear-value parsing, the test for "Zama's access list said no", the raw
// requests an attacker who skips the SDK would send to Zama's relayer, and the on-chain check of the
// key holders' signatures on a public decryption.
import { isDeepStrictEqual } from "node:util";
import { type Address, type Hex, type PublicClient, type WalletClient, encodeAbiParameters, isAddressEqual, isHex, parseAbi } from "viem";
import { MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { type FheChain, sepolia as fheSepolia } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { definiteRevert, rpcUrl, settled, sleep, tryCall } from "./chain.js";

const RETRY_EVERY_MS = 2_000;
const RETRY_FOR_MS = 120_000;
/** A single attack attempt gets this long; a hung relayer call must not stall the run. */
const ATTEMPT_TIMEOUT_MS = 60_000;

/** Each party gets its own storage, so no permit, key pair or cached clear value is ever shared. */
export function makeSdk(publicClient: PublicClient, walletClient: WalletClient): ZamaSDK {
  const fheChain = { ...fheSepolia, network: rpcUrl } as const satisfies FheChain;
  return new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient,
      relayers: { [fheChain.id]: node() },
      storage: new MemoryStorage(),
    }),
  );
}

/**
 * Retries `attempt` every 2 s for up to 120 s. A freshly mined value is not always ready to open, and the
 * SDK labels the errors seen then as not retryable, so this loop decides for itself. A contract revert
 * the ABI decodes is a final answer and is thrown at once.
 */
export async function withRetry<T>(label: string, attempt: (timeoutMs: number) => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  for (let n = 1; ; n++) {
    const left = RETRY_FOR_MS - (Date.now() - startedAt);
    try {
      return await attempt(Math.max(left, RETRY_EVERY_MS));
    } catch (error) {
      const definite = definiteRevert(error);
      if (definite !== undefined) throw new Error(`${label}: reverted ${definite}`);
      console.log(`  ${label}: attempt ${n} not ready: ${errorChain(error)}`);
      if (Date.now() - startedAt + RETRY_EVERY_MS > RETRY_FOR_MS) throw new Error(`${label}: gave up after ${RETRY_FOR_MS / 1000} s`);
      await sleep(RETRY_EVERY_MS);
    }
  }
}

/** The SDK returns small types (euint8 to euint32) as numbers, larger ones as bigints and ebool as a boolean. */
export function clearOf(values: Record<string, unknown>, handle: Hex): bigint {
  const key = Object.keys(values).find((k) => k.toLowerCase() === handle.toLowerCase());
  const value = key === undefined ? undefined : values[key];
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "boolean") return value ? 1n : 0n;
  throw new Error(`no clear value for handle ${handle} (got ${key === undefined ? "no entry" : typeof value})`);
}

type Link = { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };

function links(error: unknown): Link[] {
  const chain: Link[] = [];
  let current: unknown = error;
  while (current && typeof current === "object" && chain.length < 8) {
    chain.push(current as Link);
    current = (current as Link).cause;
  }
  return chain;
}

/** Short, printable text for an SDK or relayer error: each class in the cause chain, then the root message. */
export function errorChain(error: unknown): string {
  const chain = links(error);
  if (chain.length === 0) return String(error).slice(0, 160);
  const names = chain.map((e) => {
    const name = typeof e.name === "string" && e.name !== "Error" ? e.name : "Error";
    return typeof e.code === "string" ? `${name} ${e.code}` : name;
  });
  const root = chain[chain.length - 1]!;
  const message = (typeof root.message === "string" ? root.message : "").split("\n")[0]!.split(rpcUrl).join("<rpc>");
  return `${names.join(" <- ")}: ${message.slice(0, 160)}`;
}

/**
 * The refusal in one short line: the SDK's error class and code, then Zama's reason with long hex cut
 * down. Both decrypt paths read Zama's access list on chain and throw before any relayer request.
 */
export function shortRefusal(error: unknown): string {
  const chain = links(error);
  const top = chain[0];
  const root = chain[chain.length - 1];
  const name = typeof top?.name === "string" ? top.name : "Error";
  const code = typeof top?.code === "string" ? ` ${top.code}` : "";
  const message = (typeof root?.message === "string" ? root.message : String(error)).split("\n")[0]!;
  return `${name}${code}: ${brief(message, 120)} [access list read on chain; relayer not asked]`;
}

/** One printable line: long hex cut to its ends, anything outside printable ASCII replaced, length capped. */
function brief(text: string, max: number): string {
  const line = text.split("\n")[0]!.replace(/[^\x20-\x7e]/g, "?");
  return line.replace(/0x([0-9a-fA-F]{4})[0-9a-fA-F]{32,}([0-9a-fA-F]{4})/g, "0x$1..$2").slice(0, max);
}

/** True when the refusal came from Zama's access list: the SDK reads it on chain before asking the relayer. */
export function isAclUserRefusal(error: unknown): boolean {
  return links(error).some(
    (e) =>
      e.name === "AclUserDecryptionError" ||
      e.name === "NotEntitledError" ||
      e.code === "NOT_ENTITLED" ||
      (typeof e.message === "string" && /not authorized to (user )?decrypt|not entitled to decrypt/i.test(e.message)),
  );
}

export function isAclPublicRefusal(error: unknown): boolean {
  return links(error).some(
    (e) =>
      e.name === "AclPublicDecryptionError" ||
      (typeof e.message === "string" && /not allowed for public decryption/i.test(e.message)),
  );
}

/** Opens a value the party is allowed on, waiting out a freshly mined grant. */
export async function openPrivately(sdk: ZamaSDK, label: string, handle: Hex, contractAddress: Address): Promise<bigint> {
  const values = await withRetry(label, (timeout) =>
    sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }], { timeout }),
  );
  return clearOf(values, handle);
}

export type Attempt = { opened: true; value: string } | { opened: false; error: unknown };

/** One private decryption attempt, no retry: used for attacks, where a refusal is the expected answer. */
export async function tryOpenPrivately(sdk: ZamaSDK, handle: Hex, contractAddress: Address): Promise<Attempt> {
  try {
    const values = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }], { timeout: ATTEMPT_TIMEOUT_MS });
    return { opened: true, value: String(clearOf(values, handle)) };
  } catch (error) {
    return { opened: false, error };
  }
}

/** One public decryption attempt, no retry. */
export async function tryOpenPublicly(sdk: ZamaSDK, handle: Hex): Promise<Attempt> {
  try {
    const result = await sdk.decryption.decryptPublicValues([handle], { timeout: ATTEMPT_TIMEOUT_MS });
    return { opened: true, value: String(clearOf(result.clearValues, handle)) };
  } catch (error) {
    return { opened: false, error };
  }
}

// The raw path. Built from @zama-fhe/sdk 3.7.2's own @fhevm/sdk 0.13.2, which does not export its
// relayer request builders: core/modules/relayer/module/fetchUserDecryptV1.ts and fetchPublicDecrypt.ts
// for the bodies, RelayerAsyncRequest.ts for POST then poll. That SDK speaks protocol API 0.13, so it
// only signs v1 permits and only uses these two routes. The SDK's pre-checks (checkPersistAllowed,
// checkAllowedForDecryption) run in its own decrypt functions, which this path never calls.

const RELAYER_URL = fheSepolia.relayerUrl.replace(/\/+$/, "");
const USER_DECRYPT = "v2/user-decrypt";
const PUBLIC_DECRYPT = "v2/public-decrypt";
/** The SDK's credential service signs whole days; one is plenty for a single run. */
const RAW_PERMIT_SECONDS = 86_400;
const RAW_TIMEOUT_MS = 60_000;
const RAW_FETCH_TIMEOUT_MS = 20_000;
const RAW_FETCH_TRIES = 3;
const RAW_MAX_BODY_CHARS = 1_000_000;
const RAW_WAIT_MIN_MS = 1_000;
const RAW_WAIT_MAX_MS = 5_000;

/** Zama's KMSVerifier on Sepolia, as listed in @fhevm/solidity 0.13.4 ZamaConfig._getSepoliaConfig. */
export const KMS_VERIFIER: Address = "0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A";

const kmsVerifierAbi = parseAbi([
  "function verifyDecryptionEIP712KMSSignatures(bytes32[] handlesList, bytes decryptedResult, bytes decryptionProof) returns (bool)",
  "function getCurrentKmsContextId() view returns (uint256)",
  "error KMSInvalidSigner(address invalidSigner)",
  "error DeserializingDecryptionProofFail()",
  "error DeserializingExtraDataFail()",
  "error EmptyDecryptionProof()",
  "error KMSSignatureThresholdNotReached(uint256 numSignatures)",
  "error KMSZeroSignature()",
  "error InvalidKMSContext(uint256 kmsContextId)",
  "error UnsupportedExtraDataVersion(uint8 version)",
]);

/** The address is written in two places, ZamaConfig and the SDK's preset; refuse to run if they ever part. */
function kmsVerifier(): Address {
  if (!isAddressEqual(KMS_VERIFIER, fheSepolia.kmsContractAddress)) {
    throw new Error(`KMSVerifier ${KMS_VERIFIER} (ZamaConfig) differs from the SDK preset's ${fheSepolia.kmsContractAddress}`);
  }
  return KMS_VERIFIER;
}

type Relayer = ZamaSDK["relayer"];
type PermitMessage = { publicKey: Hex; contractAddresses: string[]; startTimestamp: string; durationDays: string; extraData: Hex };

/** One party's own user-decrypt permit, built and signed by its SDK the way the SDK's credential service does. */
export type RawPermit = {
  transportKeyPair: Awaited<ReturnType<Relayer["generateTransportKeyPair"]>>;
  signedPermit: Awaited<ReturnType<Relayer["signDecryptionPermit"]>>;
  message: PermitMessage;
  signature: Hex;
  signerAddress: string;
};

/**
 * Signs a v1 permit for `contractAddress` with the party's own key. An attacker can always do this for
 * itself; the permit grants nothing by itself, the access list does.
 */
export async function makeRawPermit(sdk: ZamaSDK, signer: Address, contractAddress: Address): Promise<RawPermit> {
  if (sdk.signer === undefined) throw new Error("this SDK has no signer to sign a permit with");
  const relayer = sdk.relayer;
  const transportKeyPair = await relayer.generateTransportKeyPair();
  const signedPermit = await relayer.signDecryptionPermit({
    transportKeyPair,
    contractAddresses: [contractAddress],
    startTimestamp: Math.floor(Date.now() / 1000),
    durationSeconds: RAW_PERMIT_SECONDS,
    signerAddress: signer,
    signer: sdk.signer,
  });
  const serialized: unknown = await relayer.serializeSignedDecryptionPermit({ signedPermit });
  const p = serialized as { version?: unknown; eip712?: { primaryType?: unknown; message?: Record<string, unknown> }; signature?: unknown; signerAddress?: unknown };
  const m = p.eip712?.message;
  const strings = (...values: unknown[]) => values.every((v) => typeof v === "string");
  // Fail closed: the bodies below mirror the v1 route only, so any other permit shape stops the run.
  if (
    p.version !== 1 ||
    p.eip712?.primaryType !== "UserDecryptRequestVerification" ||
    m === undefined ||
    !isHex(m.publicKey) ||
    !isHex(m.extraData) ||
    !strings(m.startTimestamp, m.durationDays) ||
    !Array.isArray(m.contractAddresses) ||
    !isHex(p.signature) ||
    typeof p.signerAddress !== "string" ||
    !isAddressEqual(p.signerAddress as Address, signer)
  ) {
    throw new Error("the SDK built a permit that is not a v1 user permit for this signer; the raw path only mirrors v1");
  }
  return { transportKeyPair, signedPermit, message: m as PermitMessage, signature: p.signature, signerAddress: p.signerAddress };
}

function assertHandle(handle: Hex): void {
  if (!/^0x[0-9a-fA-F]{64}$/.test(handle)) throw new Error(`${handle} is not a 32-byte handle`);
}

/** A handle carries its host chain id in bytes 22 to 29; the SDK reads contractsChainId from there. */
function handleChainId(handle: Hex): bigint {
  assertHandle(handle);
  return BigInt(`0x${handle.slice(46, 62)}`);
}

/** Field for field the body fetchUserDecryptV1 posts. */
function userDecryptBody(permit: RawPermit, handle: Hex, contractAddress: Address): Record<string, unknown> {
  return {
    handleContractPairs: [{ handle, contractAddress }],
    requestValidity: { startTimestamp: permit.message.startTimestamp, durationDays: permit.message.durationDays },
    contractsChainId: handleChainId(handle).toString(),
    contractAddresses: permit.message.contractAddresses,
    userAddress: permit.signerAddress,
    signature: permit.signature.slice(2),
    extraData: permit.message.extraData,
    publicKey: permit.message.publicKey.slice(2),
  };
}

type Reply = { status: number; text: string; retryAfter: string | null };
export type RawExchange = { url: string; body: Record<string, unknown>; post: Reply; jobId?: string; get?: Reply };

/** A fetch that gives up on its own, retries only a request that never got an answer, and caps the body read. */
async function send(url: string, init: RequestInit): Promise<Reply> {
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(RAW_FETCH_TIMEOUT_MS) });
    } catch (error) {
      if (attempt === RAW_FETCH_TRIES) throw new Error(`${init.method} ${url} got no answer: ${errorChain(error)}`);
      await sleep(RAW_WAIT_MIN_MS);
      continue;
    }
    const text = await response.text();
    if (text.length > RAW_MAX_BODY_CHARS) throw new Error(`${init.method} ${url} answered ${text.length} characters, over the cap`);
    return { status: response.status, text, retryAfter: response.headers.get("retry-after") };
  }
}

function waitOf(reply: Reply): number {
  const secondsAsked = Number.parseInt(reply.retryAfter ?? "", 10);
  const ms = Number.isSafeInteger(secondsAsked) ? secondsAsked * 1000 : RAW_WAIT_MIN_MS;
  return Math.min(Math.max(ms, RAW_WAIT_MIN_MS), RAW_WAIT_MAX_MS);
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The relayer's job protocol as RelayerAsyncRequest runs it: POST the body, then poll the job until it
 * leaves the queue. Only a content-type header is sent, as from curl. A 429 is waited out, never read
 * as an answer.
 */
async function rawJob(path: string, body: Record<string, unknown>): Promise<RawExchange> {
  const url = `${RELAYER_URL}/${path}`;
  const deadline = Date.now() + RAW_TIMEOUT_MS;
  const postInit = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  let post = await send(url, postInit);
  while (post.status === 429 && Date.now() + waitOf(post) < deadline) {
    await sleep(waitOf(post));
    post = await send(url, postInit);
  }
  if (post.status !== 202) return { url, body, post };
  // The job id comes from the relayer and goes into the next URL, so it is checked like any input.
  const jobId = (parsed(post.text) as { result?: { jobId?: unknown } } | undefined)?.result?.jobId;
  if (typeof jobId !== "string" || !/^[0-9A-Za-z-]{1,128}$/.test(jobId)) throw new Error(`${url} queued the job with an unusable id`);
  let wait = waitOf(post);
  for (;;) {
    if (Date.now() + wait > deadline) throw new Error(`${url} job ${jobId} was still queued after ${RAW_TIMEOUT_MS / 1000} s`);
    await sleep(wait);
    const get = await send(`${url}/${jobId}`, { method: "GET" });
    if (get.status !== 202) return { url, body, post, jobId, get };
    wait = waitOf(get);
  }
}

/** The network's final word on one raw request. `items` counts the key-holder shares or signatures returned. */
export type RawAnswer =
  | { answered: true; http: string; status: number; items: number; exchange: RawExchange }
  | { answered: false; http: string; status: number; label: string; message: string };

function answerOf(exchange: RawExchange): RawAnswer {
  const final = exchange.get ?? exchange.post;
  const http = exchange.get ? `POST ${exchange.post.status}, GET ${exchange.get.status}` : `POST ${exchange.post.status}`;
  const body = parsed(final.text) as { result?: { result?: unknown; signatures?: unknown }; error?: { label?: unknown; message?: unknown } } | undefined;
  // Any 200 counts as an answer, whatever its shape: for an attack that is the finding, so it must not hide.
  if (final.status === 200) {
    const list = Array.isArray(body?.result?.result) ? body.result.result : Array.isArray(body?.result?.signatures) ? body.result.signatures : [];
    return { answered: true, http, status: final.status, items: list.length, exchange };
  }
  const label = typeof body?.error?.label === "string" ? body.error.label : "no label";
  const message = typeof body?.error?.message === "string" ? body.error.message : final.text;
  return { answered: false, http, status: final.status, label, message };
}

/** A user-decrypt request sent straight to Zama's relayer with the party's own permit, no SDK pre-check. */
export async function rawUserDecrypt(permit: RawPermit, handle: Hex, contractAddress: Address): Promise<RawAnswer> {
  return answerOf(await rawJob(USER_DECRYPT, userDecryptBody(permit, handle, contractAddress)));
}

/**
 * A public-decrypt request sent straight to Zama's relayer, no SDK pre-check. The extra data names the
 * key holders' current context, read from KMSVerifier, as the SDK's publicDecrypt builds it (version 1).
 */
export async function rawPublicDecrypt(publicClient: PublicClient, handle: Hex): Promise<RawAnswer> {
  assertHandle(handle);
  const address = kmsVerifier();
  const contextId = await settled("KMSVerifier context", () =>
    publicClient.readContract({ address, abi: kmsVerifierAbi, functionName: "getCurrentKmsContextId" }),
  );
  const extraData = `0x01${contextId.toString(16).padStart(64, "0")}`;
  return answerOf(await rawJob(PUBLIC_DECRYPT, { ciphertextHandles: [handle], extraData }));
}

/**
 * True when the network refused because its access list does not allow the request: a 4xx whose label
 * or message names the ACL. A refusal for any other reason (a malformed body, a rate limit, a server
 * fault, a timeout) is not this, so it cannot pass for proof that the access list held.
 */
export function isNetworkAclRefusal(answer: RawAnswer): boolean {
  return !answer.answered && answer.status >= 400 && answer.status < 500 && /(?:^|[^a-z])acl(?:[^a-z]|$)/i.test(`${answer.label} ${answer.message}`);
}

/** The refusal in one short line: the HTTP statuses, Zama's label, then its message with long hex cut down. */
export function networkRefusal(answer: RawAnswer): string {
  if (answer.answered) return `${answer.http}, ${answer.items} items returned`;
  return `${answer.http} ${brief(answer.label, 40)}: ${brief(answer.message, 160)}`;
}

/**
 * Opens a raw user-decrypt answer with the SDK's own decryptor. The SDK's two relayer calls for the same
 * permit and handle are answered from the recorded exchange instead of the network, so the SDK checks
 * every share's key-holder signature and opens them with the permit's transport key. It also reports
 * whether the request the SDK built matches the raw one field for field. Every other request, such as
 * the RPC reads the SDK makes, goes out as normal; any other relayer request fails the replay.
 */
export async function openRawAnswer(
  sdk: ZamaSDK,
  permit: RawPermit,
  answer: Extract<RawAnswer, { answered: true }>,
  handle: Hex,
  contractAddress: Address,
): Promise<{ value: bigint; sameRequest: boolean }> {
  const { url, body, post, jobId, get } = answer.exchange;
  if (jobId === undefined || get === undefined) throw new Error("the raw answer has no polled reply to replay");
  const realFetch = globalThis.fetch;
  let replies = 0;
  let posted: unknown;
  const replay = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!target.startsWith(`${RELAYER_URL}/`)) return realFetch(input, init);
    replies++;
    const json = { "content-type": "application/json" };
    if (replies === 1 && target === url && init?.method === "POST") {
      posted = parsed(String(init.body));
      return new Response(post.text, { status: post.status, headers: { ...json, "retry-after": "1" } });
    }
    if (replies === 2 && target === `${url}/${jobId}` && (init?.method ?? "GET") === "GET") {
      return new Response(get.text, { status: get.status, headers: json });
    }
    throw new Error(`unexpected relayer request during the replay: ${init?.method ?? "GET"} ${target}`);
  };
  globalThis.fetch = replay as typeof fetch;
  try {
    const opened = await sdk.relayer.decryptValue({
      encryptedValue: handle,
      contractAddress,
      transportKeyPair: permit.transportKeyPair,
      signedPermit: permit.signedPermit,
      options: { timeout: ATTEMPT_TIMEOUT_MS },
    });
    return { value: clearOf({ [handle]: opened.value }, handle), sameRequest: replies === 2 && isDeepStrictEqual(posted, body) };
  } finally {
    globalThis.fetch = realFetch;
  }
}

export type ChainVerdict = { verified: true } | { verified: false; detail: string };

/**
 * Asks Zama's KMSVerifier, by eth_call, whether the key holders signed exactly these handles and clear
 * values in this order: the check FHE.checkSignatures makes. The clear values are encoded here from the
 * numbers the caller goes on to use, not copied from the relayer, so a true answer covers exactly them.
 */
export async function verifyOnChain(publicClient: PublicClient, handles: readonly Hex[], values: readonly bigint[], proof: Hex): Promise<ChainVerdict> {
  if (handles.length === 0 || handles.length !== values.length) throw new Error(`${handles.length} handles for ${values.length} values`);
  // Every value the game opens is a static type, which Zama signs as one 32-byte word each.
  const cleartexts = encodeAbiParameters(
    values.map(() => ({ type: "uint256" }) as const),
    values,
  );
  const address = kmsVerifier();
  let result: unknown;
  const outcome = await tryCall(async () => {
    const simulated = await publicClient.simulateContract({
      address,
      abi: kmsVerifierAbi,
      functionName: "verifyDecryptionEIP712KMSSignatures",
      args: [[...handles], cleartexts, proof],
    });
    result = simulated.result;
  });
  if (outcome.reverted) return { verified: false, detail: `KMSVerifier reverted ${outcome.detail}` };
  return result === true ? { verified: true } : { verified: false, detail: `KMSVerifier returned ${String(result)}` };
}
