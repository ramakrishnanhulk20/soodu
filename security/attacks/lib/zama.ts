// The Zama SDK as any player's browser uses it: encrypt an input, open a value the caller is allowed on,
// read a value the game has made public. Nothing here talks to Zama's relayer except through the SDK's
// own calls, and the SDK reads Zama's access list on chain and refuses before it asks the relayer. Raw
// requests that skip that check are not part of this audit: its scope keeps Zama's services out.
import { type Address, type Hex, type PublicClient, type WalletClient, encodeAbiParameters, parseAbi } from "viem";
import { MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { type FheChain, sepolia as fheSepolia } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { type Chain, describe, sleep, tryCall } from "./chain.js";
import { redact, rpcUrl } from "./env.js";

const RETRY_EVERY_MS = 2_000;
const RETRY_FOR_MS = 150_000;
const ATTEMPT_TIMEOUT_MS = 60_000;

export type Sdk = ZamaSDK;

/** Each party gets its own storage, so no permit, key pair or cached clear value is shared. */
export function makeSdk(publicClient: PublicClient, walletClient: WalletClient): Sdk {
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

function brief(text: string, max: number): string {
  const line = redact(text.split("\n")[0] ?? "").replace(/[^\x20-\x7e]/g, "?");
  return line.replace(/0x([0-9a-fA-F]{4})[0-9a-fA-F]{32,}([0-9a-fA-F]{4})/g, "0x$1..$2").slice(0, max);
}

/** Short text for an SDK error: each class in the cause chain, then the root message. */
export function errorChain(error: unknown): string {
  const chain = links(error);
  if (chain.length === 0) return brief(String(error), 160);
  const names = chain.map((e) => {
    const name = typeof e.name === "string" && e.name !== "Error" ? e.name : "Error";
    return typeof e.code === "string" ? `${name} ${e.code}` : name;
  });
  const root = chain[chain.length - 1]!;
  return `${names.join(" <- ")}: ${brief(typeof root.message === "string" ? root.message : "", 160)}`;
}

/** True when the SDK refused a private open because Zama's access list does not allow the caller. */
export function isAclUserRefusal(error: unknown): boolean {
  return links(error).some(
    (e) =>
      e.name === "AclUserDecryptionError" ||
      e.name === "NotEntitledError" ||
      e.code === "NOT_ENTITLED" ||
      (typeof e.message === "string" && /not authorized to (user )?decrypt|not entitled to decrypt/i.test(e.message)),
  );
}

/** True when the SDK refused a public open because the handle is not marked public on Zama's access list. */
export function isAclPublicRefusal(error: unknown): boolean {
  return links(error).some(
    (e) => e.name === "AclPublicDecryptionError" || (typeof e.message === "string" && /not allowed for public decryption/i.test(e.message)),
  );
}

export function clearOf(values: Record<string, unknown>, handle: Hex): bigint {
  const key = Object.keys(values).find((k) => k.toLowerCase() === handle.toLowerCase());
  const value = key === undefined ? undefined : values[key];
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "boolean") return value ? 1n : 0n;
  throw new Error(`no clear value for handle ${handle} (got ${key === undefined ? "no entry" : typeof value})`);
}

async function withRetry<T>(label: string, attempt: (timeoutMs: number) => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  for (let n = 1; ; n++) {
    const left = RETRY_FOR_MS - (Date.now() - startedAt);
    try {
      return await attempt(Math.max(left, RETRY_EVERY_MS));
    } catch (error) {
      if (isAclUserRefusal(error) && n >= 8) throw new Error(`${label}: refused by the access list: ${errorChain(error)}`);
      if (Date.now() - startedAt + RETRY_EVERY_MS > RETRY_FOR_MS) throw new Error(`${label}: gave up after ${RETRY_FOR_MS / 1000} s: ${errorChain(error)}`);
      await sleep(RETRY_EVERY_MS);
    }
  }
}

export type Encrypted = { handles: Hex[]; proof: Hex };

/** Encrypts values as an input for `contractAddress` and `userAddress`, the way a player's browser does. */
export async function encrypt(
  sdk: Sdk,
  values: readonly { type: "euint8" | "euint16" | "euint64" | "ebool"; value: bigint | boolean }[],
  contractAddress: Address,
  userAddress: Address,
): Promise<Encrypted> {
  const result = await withRetry("encrypt", () =>
    sdk.encrypt({ values: values.map((v) => ({ type: v.type, value: v.value })) as never, contractAddress, userAddress }),
  );
  const handles = result.encryptedValues as readonly Hex[];
  if (handles.length !== values.length) throw new Error(`the SDK returned ${handles.length} handles for ${values.length} values`);
  return { handles: [...handles], proof: result.inputProof as Hex };
}

/** Opens values the party is allowed on, waiting out a freshly mined grant. One relayer request for all. */
export async function openPrivately(sdk: Sdk, label: string, handles: readonly Hex[], contractAddress: Address): Promise<bigint[]> {
  if (handles.length === 0) return [];
  const values = await withRetry(label, (timeout) =>
    sdk.decryption.decryptValues(handles.map((encryptedValue) => ({ encryptedValue, contractAddress })), { timeout }),
  );
  return handles.map((handle) => clearOf(values, handle));
}

export type Attempt = { opened: true; value: string } | { opened: false; error: unknown };

/** One private decryption attempt, no retry: for attacks, where a refusal is the expected answer. */
export async function tryOpenPrivately(sdk: Sdk, handle: Hex, contractAddress: Address): Promise<Attempt> {
  try {
    const values = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }], { timeout: ATTEMPT_TIMEOUT_MS });
    return { opened: true, value: String(clearOf(values, handle)) };
  } catch (error) {
    return { opened: false, error };
  }
}

/** One public decryption attempt, no retry. */
export async function tryOpenPublicly(sdk: Sdk, handle: Hex): Promise<Attempt> {
  try {
    const result = await sdk.decryption.decryptPublicValues([handle], { timeout: ATTEMPT_TIMEOUT_MS });
    return { opened: true, value: String(clearOf(result.clearValues, handle)) };
  } catch (error) {
    return { opened: false, error };
  }
}

export type PublicValues = { values: bigint[]; proof: Hex };

/** Reads values the game has made public, with the key holders' proof, waiting out a fresh grant. */
export async function openPublicly(sdk: Sdk, label: string, handles: readonly Hex[]): Promise<PublicValues> {
  const result = await withRetry(label, (timeout) => sdk.decryption.decryptPublicValues([...handles], { timeout }));
  return { values: handles.map((handle) => clearOf(result.clearValues, handle)), proof: result.decryptionProof as Hex };
}

const kmsVerifierAbi = parseAbi([
  "function verifyDecryptionEIP712KMSSignatures(bytes32[] handlesList, bytes decryptedResult, bytes decryptionProof) returns (bool)",
]);

/**
 * Asks Zama's KMSVerifier, by eth_call, whether the key holders signed exactly these handles and clear
 * values in this order. This is the check FHE.checkSignatures makes, so a relayer answer is never trusted
 * as it is.
 */
export async function keyHoldersSigned(chain: Chain, handles: readonly Hex[], values: readonly bigint[], proof: Hex): Promise<{ ok: boolean; detail: string }> {
  const cleartexts = encodeAbiParameters(values.map(() => ({ type: "uint256" }) as const), values);
  chain.scope.mayRead(chain.scope.hosts.kmsVerifier);
  const outcome = await tryCall(chain.callAbi, async () => {
    const simulated = await chain.publicClient.simulateContract({
      address: chain.scope.hosts.kmsVerifier,
      abi: kmsVerifierAbi,
      functionName: "verifyDecryptionEIP712KMSSignatures",
      args: [[...handles], cleartexts, proof],
    });
    return simulated.result;
  });
  if (outcome.reverted) return { ok: false, detail: `KMSVerifier reverted ${outcome.detail}` };
  return outcome.result === true ? { ok: true, detail: "KMSVerifier returned true" } : { ok: false, detail: `KMSVerifier returned ${String(outcome.result)}` };
}

export function refusalText(error: unknown): string {
  try {
    return errorChain(error);
  } catch {
    return describe(error);
  }
}
