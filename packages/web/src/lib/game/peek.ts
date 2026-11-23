import type { ZamaSDK } from "@zama-fhe/sdk";
import { type Address, type Hex, type PublicClient, encodeAbiParameters, isAddressEqual, keccak256, parseAbi, toHex } from "viem";
// Straight from the ABI files rather than contracts.ts, whose "@/" imports node's test runner cannot resolve.
import { abi as soloHuntAbi, address as SOLO_HUNT_ADDRESS } from "../../data/abi/SoloHunt.ts";
import { addresses as zamaHosts } from "../../data/abi/ZamaHost.ts";
import { type HuntChain, type Stage, readHunt } from "./reveal.ts";

/**
 * "Try to peek" (ARCHITECTURE g7, threat model C9.4): the visitor's own browser attacks a hunt's sealed values and
 * shows each refusal. Two kinds of evidence, neither of which trusts this site:
 *  1. Zama's access list on Sepolia, asked directly: is this value public, may a stranger, the player or the
 *     game's owner open it;
 *  2. real attempts through Zama's SDK, which reads that same list before it will ask the key holders anything.
 * A refusal therefore costs no relayer request. Hand-made requests to Zama's relayer are out of scope, as in the
 * security self-audit.
 */

export type SecretKind = "treasure" | "square" | "clue" | "paid" | "winnings" | "found";

export type Secret = {
  /** Stable within a hunt: "treasure", "square-0", "clue-3", "paid", "winnings", "found". */
  id: string;
  kind: SecretKind;
  digIndex: number | null;
  handle: Hex;
};

export type SkipReason = "revealed" | "published" | "public-constant" | "storage-unread";

export type PeekPlan = {
  secrets: Secret[];
  /** What is left out and why, so the page can say it instead of hiding it. */
  skipped: { kind: SecretKind; reason: SkipReason }[];
};

/** Zama's access list answers for one value, all read at one block. */
export type AccessAnswer = {
  /** Anyone may decrypt it: ACL.isAllowedForDecryption. */
  publicly: boolean;
  /** A wallet made in the visitor's browser a moment ago. */
  stranger: boolean;
  player: boolean;
  /** The game's owner: us. */
  owner: boolean;
  /** The game contract itself, which must be able to compute with it. */
  game: boolean;
};

/** sealed: nobody who should not know can open it. choice: the paid flag, which is the player's to share (C1.2). */
export type Finding = "sealed" | "choice" | "leak";

export type Attempt =
  | { outcome: "refused"; refused: Hex[] }
  | { outcome: "opened"; values: { handle: Hex; value: bigint }[] }
  | { outcome: "unknown"; reason: "network" | "relayer" | "other" };

export type HuntSummary = { huntId: bigint; stage: number; digs: number; published: boolean };

const SOLO_HUNT = { address: SOLO_HUNT_ADDRESS, abi: soloHuntAbi } as const;
export const ACL_ADDRESS = zamaHosts.ACL;
const aclAbi = parseAbi([
  "function persistAllowed(bytes32 handle, address account) view returns (bool)",
  "function isAllowedForDecryption(bytes32 handle) view returns (bool)",
]);

/** `forge inspect SoloHunt storageLayout`: _hunts is slot 2; inside a hunt, treasure 2, paid 3, found 4, winnings 5. */
const HUNTS_SLOT = 2n;
const TREASURE_OFFSET = 2n;
const PAID_OFFSET = 3n;
const FOUND_OFFSET = 4n;
const WINNINGS_OFFSET = 5n;
/** How far back the page looks for a hunt that still has something sealed. */
const LOOK_BACK = 40n;
const ATTEMPT_TIMEOUT_MS = 30_000;

/** The storage slot of the first word of `_hunts[huntId]`. */
export function huntSlot(huntId: bigint): bigint {
  return BigInt(keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [huntId, HUNTS_SLOT])));
}

/**
 * What the page may attack, by stage. A revealed treasure and a published hunt are public by design, so trying
 * them proves nothing. Before a hunt's first dig its winnings and found flag are plain encryptions of zero and
 * false that other contracts can share (C9.4): public constants, not secrets.
 */
export function planFor(chain: Pick<HuntChain, "stage" | "digs" | "published" | "handles">, found: Hex | null): PeekPlan {
  const secrets: Secret[] = [];
  const skipped: PeekPlan["skipped"] = [];
  if (chain.published) {
    for (const kind of ["treasure", "square", "clue", "paid", "winnings", "found"] as const) skipped.push({ kind, reason: "published" });
    return { secrets, skipped };
  }
  if (chain.stage <= 2) secrets.push({ id: "treasure", kind: "treasure", digIndex: null, handle: chain.handles.treasure });
  else skipped.push({ kind: "treasure", reason: "revealed" });
  chain.handles.squares.slice(0, chain.digs).forEach((handle, i) => secrets.push({ id: `square-${i}`, kind: "square", digIndex: i, handle }));
  chain.handles.clues.slice(0, chain.digs).forEach((handle, i) => secrets.push({ id: `clue-${i}`, kind: "clue", digIndex: i, handle }));
  secrets.push({ id: "paid", kind: "paid", digIndex: null, handle: chain.handles.paid });
  if (chain.digs === 0) {
    skipped.push({ kind: "winnings", reason: "public-constant" }, { kind: "found", reason: "public-constant" });
  } else {
    secrets.push({ id: "winnings", kind: "winnings", digIndex: null, handle: chain.handles.winnings });
    if (found === null) skipped.push({ kind: "found", reason: "storage-unread" });
    else secrets.push({ id: "found", kind: "found", digIndex: null, handle: found });
  }
  return { secrets, skipped };
}

/**
 * The verdict on one value from the access list alone. A leak is a value that anyone, a stranger or the owner may
 * open, or a treasure its own player may open. The paid flag is the exception: it is the player's own, and a
 * player may have shared it (C1.2), so any grant on it is their choice.
 */
export function judge(secret: Pick<Secret, "kind">, access: AccessAnswer): Finding {
  const exposed = access.publicly || access.stranger || access.owner;
  if (secret.kind === "paid") return exposed || access.player ? "choice" : "sealed";
  if (exposed) return "leak";
  if (secret.kind === "treasure" && access.player) return "leak";
  return "sealed";
}

/**
 * The hunt the page offers when the visitor names none: one whose treasure is still sealed (the most digs first,
 * then the newest), else the newest unpublished one with digs, whose squares and clues stay sealed for good. Null when everything recent is
 * public.
 */
export function chooseTarget(hunts: readonly HuntSummary[]): bigint | null {
  const newestFirst = [...hunts].sort((a, b) => (a.huntId < b.huntId ? 1 : a.huntId > b.huntId ? -1 : 0));
  // Among hunts with a sealed treasure, the one with the most digs gives the visitor the most to try.
  const treasureSealed = newestFirst.filter((h) => (h.stage === 1 || h.stage === 2) && !h.published).sort((x, y) => y.digs - x.digs)[0];
  if (treasureSealed !== undefined) return treasureSealed.huntId;
  return newestFirst.find((h) => h.stage >= 3 && !h.published && h.digs > 0)?.huntId ?? null;
}

type ErrorLink = { name?: unknown; message?: unknown; code?: unknown; cause?: unknown; handles?: unknown };

function links(error: unknown): ErrorLink[] {
  const out: ErrorLink[] = [];
  let at: unknown = error;
  for (let depth = 0; depth < 8 && typeof at === "object" && at !== null; depth++) {
    out.push(at as ErrorLink);
    at = (at as ErrorLink).cause;
  }
  return out;
}

function text(link: ErrorLink): string {
  return typeof link.message === "string" ? link.message : "";
}

/** True when Zama's SDK refused a public open because the access list does not mark the value public. */
export function isPublicRefusal(error: unknown): boolean {
  return links(error).some((e) => e.name === "AclPublicDecryptionError" || /not allowed for public decryption/i.test(text(e)));
}

/** True when Zama's SDK refused a private open because the access list does not name the caller. */
export function isPrivateRefusal(error: unknown): boolean {
  return links(error).some(
    (e) =>
      e.name === "AclUserDecryptionError" ||
      e.name === "NotEntitledError" ||
      e.code === "NOT_ENTITLED" ||
      /not authorized to (user )?decrypt|not entitled to decrypt/i.test(text(e)),
  );
}

/** The handles a refusal names, lower-cased; empty when it names none. */
export function refusedHandles(error: unknown): Hex[] {
  const found = new Set<Hex>();
  for (const link of links(error)) {
    if (Array.isArray(link.handles)) for (const h of link.handles) if (typeof h === "string") found.add(h.toLowerCase() as Hex);
    for (const match of text(link).matchAll(/0x[0-9a-fA-F]{64}/g)) found.add(match[0].toLowerCase() as Hex);
  }
  return [...found];
}

function unknownFrom(error: unknown): Attempt {
  const all = links(error);
  const relayer = all.some((e) => e.name === "RelayerRequestFailedError" || /relayer/i.test(text(e)));
  const network = all.some((e) => e.name === "HttpRequestError" || e.name === "TimeoutError" || /fetch|network|timed? ?out/i.test(text(e)));
  return { outcome: "unknown", reason: relayer ? "relayer" : network ? "network" : "other" };
}

function clear(values: Record<string, unknown>, handle: Hex): bigint | null {
  const key = Object.keys(values).find((k) => k.toLowerCase() === handle.toLowerCase());
  const value = key === undefined ? undefined : values[key];
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "boolean") return value ? 1n : 0n;
  return null;
}

function opened(values: Record<string, unknown>, handles: readonly Hex[]): Attempt {
  const out: { handle: Hex; value: bigint }[] = [];
  for (const handle of handles) {
    const value = clear(values, handle);
    if (value !== null) out.push({ handle, value });
  }
  return out.length === handles.length ? { outcome: "opened", values: out } : { outcome: "unknown", reason: "other" };
}

/**
 * One real attempt to open `handles` the way anyone may: Zama's public decryption, no retry. When the SDK names
 * the handles it refused, only those count as refused; a batch is never sent unless every handle is public.
 */
export async function tryPublicly(sdk: ZamaSDK, handles: readonly Hex[]): Promise<Attempt> {
  try {
    const result = await sdk.decryption.decryptPublicValues([...handles], { timeout: ATTEMPT_TIMEOUT_MS });
    return opened(result.clearValues, handles);
  } catch (error) {
    if (!isPublicRefusal(error)) return unknownFrom(error);
    const named = refusedHandles(error);
    return { outcome: "refused", refused: named.length > 0 ? named : handles.map((h) => h.toLowerCase() as Hex) };
  }
}

/**
 * One real attempt to open `handles` with the SDK's own wallet, a stranger to the hunt: a private decryption under
 * that wallet's permit for the game. The SDK stops at the first handle the access list refuses, and names it.
 */
export async function tryPrivately(sdk: ZamaSDK, handles: readonly Hex[]): Promise<Attempt> {
  try {
    await sdk.permits.grantPermit([SOLO_HUNT_ADDRESS]);
    const values = await sdk.decryption.decryptValues(
      handles.map((handle) => ({ encryptedValue: handle, contractAddress: SOLO_HUNT_ADDRESS })),
      { timeout: ATTEMPT_TIMEOUT_MS },
    );
    return opened(values, handles);
  } catch (error) {
    if (!isPrivateRefusal(error)) return unknownFrom(error);
    return { outcome: "refused", refused: refusedHandles(error) };
  }
}

/** The found flag has no getter (g7): its handle is read from storage, and trusted only beside its three neighbours. */
export async function readFound(client: PublicClient, chain: Pick<HuntChain, "huntId" | "handles" | "readAt">): Promise<Hex | null> {
  const base = huntSlot(chain.huntId);
  const word = async (offset: bigint): Promise<Hex> => {
    const value = await client.getStorageAt({ address: SOLO_HUNT_ADDRESS, slot: toHex(base + offset, { size: 32 }), blockNumber: chain.readAt });
    return (value ?? toHex(0, { size: 32 })).toLowerCase() as Hex;
  };
  const [treasure, paid, found, winnings] = await Promise.all([word(TREASURE_OFFSET), word(PAID_OFFSET), word(FOUND_OFFSET), word(WINNINGS_OFFSET)]);
  const matches =
    treasure === chain.handles.treasure.toLowerCase() && paid === chain.handles.paid.toLowerCase() && winnings === chain.handles.winnings.toLowerCase();
  return matches && BigInt(found) !== 0n ? found : null;
}

export type PeekTarget = { chain: HuntChain; owner: Address; plan: PeekPlan };

/** Everything the page needs to lay out its attacks on one hunt: the hunt, the game's owner and the plan. */
export async function readTarget(client: PublicClient, huntId: bigint): Promise<PeekTarget> {
  const chain = await readHunt(client, huntId);
  const [owner, found] = await Promise.all([
    client.readContract({ ...SOLO_HUNT, functionName: "owner", blockNumber: chain.readAt }),
    chain.digs > 0 && !chain.published ? readFound(client, chain).catch(() => null) : Promise.resolve(null),
  ]);
  return { chain, owner, plan: planFor(chain, found) };
}

/** Asks Zama's access list about every secret, for the public, a stranger, the player, the owner and the game, in one call. */
export async function askAccessList(
  client: PublicClient,
  secrets: readonly Secret[],
  who: { stranger: Address; player: Address; owner: Address },
  blockNumber: bigint,
): Promise<Map<string, AccessAnswer>> {
  const acl = { address: ACL_ADDRESS, abi: aclAbi } as const;
  const people = [who.stranger, who.player, who.owner, SOLO_HUNT_ADDRESS] as const;
  const contracts = secrets.flatMap((secret) => [
    { ...acl, functionName: "isAllowedForDecryption", args: [secret.handle] } as const,
    ...people.map((account) => ({ ...acl, functionName: "persistAllowed", args: [secret.handle, account] }) as const),
  ]);
  const answers = (await client.multicall({ contracts, allowFailure: false, blockNumber })) as boolean[];
  const out = new Map<string, AccessAnswer>();
  secrets.forEach((secret, i) => {
    const [publicly, stranger, player, owner, game] = answers.slice(i * 5, i * 5 + 5) as [boolean, boolean, boolean, boolean, boolean];
    // A stranger who happens to be the player or the owner would make the answers meaningless.
    const clash = isAddressEqual(who.stranger, who.player) || isAddressEqual(who.stranger, who.owner);
    out.set(secret.id, { publicly, stranger: clash ? false : stranger, player, owner, game });
  });
  return out;
}

/** The newest hunt with something still sealed, looking back over the last hunts in one call. Null when none. */
export async function findSealedHunt(client: PublicClient): Promise<bigint | null> {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const huntCount = await client.readContract({ ...SOLO_HUNT, functionName: "huntCount", blockNumber });
  if (huntCount === 0n) return null;
  const first = huntCount > LOOK_BACK ? huntCount - LOOK_BACK + 1n : 1n;
  const ids: bigint[] = [];
  for (let id = huntCount; id >= first; id--) ids.push(id);
  const hunts = await client.multicall({
    contracts: ids.map((id) => ({ ...SOLO_HUNT, functionName: "huntOf", args: [id] }) as const),
    allowFailure: false,
    blockNumber,
  });
  const summaries: HuntSummary[] = ids.map((huntId, i) => {
    const [, stage, digs, , , , published] = hunts[i] as readonly [Address, number, number, bigint, bigint, boolean, boolean, number];
    return { huntId, stage, digs, published };
  });
  return chooseTarget(summaries);
}

export type { Stage };
