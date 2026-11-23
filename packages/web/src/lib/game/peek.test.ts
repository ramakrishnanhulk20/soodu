// The peek page's rules, run against scripted chain reads and a scripted Zama SDK.
// Not covered here: Zama's real access list, the real SDK's refusals and the storage layout of the deployed game;
// a separate run against Sepolia proves those.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Hex, PublicClient } from "viem";
import { address as SOLO_HUNT_ADDRESS } from "../../data/abi/SoloHunt.ts";
import {
  type AccessAnswer,
  type Secret,
  askAccessList,
  chooseTarget,
  huntSlot,
  isPrivateRefusal,
  isPublicRefusal,
  judge,
  planFor,
  readFound,
  refusedHandles,
  tryPrivately,
  tryPublicly,
} from "./peek.ts";

const handle = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const TREASURE = handle(1);
const PAID = handle(2);
const WINNINGS = handle(3);
const FOUND = handle(4);
const squares = [handle(0x10), handle(0x11), handle(0x12), handle(0x13), handle(0x14), handle(0x15)];
const clues = [handle(0x20), handle(0x21), handle(0x22), handle(0x23), handle(0x24), handle(0x25)];
const STRANGER = "0x00000000000000000000000000000000000000c1";
const PLAYER = "0x00000000000000000000000000000000000000aa";
const OWNER = "0x00000000000000000000000000000000000000b0";

function hunt(stage: 1 | 2 | 3 | 4, digs: number, published = false) {
  return { stage, digs, published, handles: { treasure: TREASURE, paid: PAID, winnings: WINNINGS, squares: squares.slice(0, digs), clues: clues.slice(0, digs) } };
}

const nobody: AccessAnswer = { publicly: false, stranger: false, player: false, owner: false, game: true };

test("a live or finished hunt offers its treasure, every square and clue, the paid flag, the winnings and the found flag", () => {
  for (const stage of [1, 2] as const) {
    const plan = planFor(hunt(stage, 3), FOUND);
    assert.deepEqual(
      plan.secrets.map((s) => s.id),
      ["treasure", "square-0", "square-1", "square-2", "clue-0", "clue-1", "clue-2", "paid", "winnings", "found"],
    );
    assert.deepEqual(plan.skipped, []);
    assert.equal(plan.secrets.find((s) => s.id === "clue-1")!.handle, clues[1]);
    assert.equal(plan.secrets.find((s) => s.id === "found")!.handle, FOUND);
  }
});

test("a revealed treasure is public by design, so it is left out and said so; the digs stay", () => {
  for (const stage of [3, 4] as const) {
    const plan = planFor(hunt(stage, 2), FOUND);
    assert.equal(plan.secrets.some((s) => s.kind === "treasure"), false);
    assert.deepEqual(plan.skipped, [{ kind: "treasure", reason: "revealed" }]);
    assert.deepEqual(
      plan.secrets.map((s) => s.id),
      ["square-0", "square-1", "clue-0", "clue-1", "paid", "winnings", "found"],
    );
  }
});

test("a published hunt has nothing sealed, and a hunt with no dig keeps its winnings and found flag out as public constants", () => {
  const published = planFor(hunt(4, 6, true), FOUND);
  assert.deepEqual(published.secrets, []);
  assert.equal(published.skipped.every((s) => s.reason === "published"), true);

  const noDig = planFor(hunt(1, 0), null);
  assert.deepEqual(
    noDig.secrets.map((s) => s.id),
    ["treasure", "paid"],
  );
  assert.deepEqual(noDig.skipped, [
    { kind: "winnings", reason: "public-constant" },
    { kind: "found", reason: "public-constant" },
  ]);

  const unread = planFor(hunt(2, 1), null);
  assert.equal(unread.secrets.some((s) => s.kind === "found"), false);
  assert.deepEqual(unread.skipped, [{ kind: "found", reason: "storage-unread" }]);
});

test("a value is a leak when anyone, a stranger or the owner may open it, or the player may open the treasure", () => {
  const treasure = { kind: "treasure" } as const;
  const clue = { kind: "clue" } as const;
  assert.equal(judge(treasure, nobody), "sealed");
  assert.equal(judge(treasure, { ...nobody, game: false }), "sealed");
  assert.equal(judge(treasure, { ...nobody, publicly: true }), "leak");
  assert.equal(judge(treasure, { ...nobody, stranger: true }), "leak");
  assert.equal(judge(treasure, { ...nobody, owner: true }), "leak");
  assert.equal(judge(treasure, { ...nobody, player: true }), "leak");
  assert.equal(judge(clue, { ...nobody, player: true }), "sealed");
  assert.equal(judge(clue, { ...nobody, stranger: true }), "leak");
  assert.equal(judge({ kind: "square" }, { ...nobody, owner: true }), "leak");
  assert.equal(judge({ kind: "winnings" }, { ...nobody, publicly: true }), "leak");
});

test("the paid flag is the player's to share: any grant on it is their choice, never a leak", () => {
  const paid = { kind: "paid" } as const;
  assert.equal(judge(paid, nobody), "sealed");
  assert.equal(judge(paid, { ...nobody, publicly: true }), "choice");
  assert.equal(judge(paid, { ...nobody, stranger: true }), "choice");
  assert.equal(judge(paid, { ...nobody, player: true }), "choice");
});

test("the page offers a hunt whose treasure is sealed, most digs first, else the newest unpublished one with digs", () => {
  const revealed = { huntId: 20n, stage: 4, digs: 6, published: false };
  const publishedHunt = { huntId: 23n, stage: 4, digs: 6, published: true };
  const emptyRevealed = { huntId: 24n, stage: 4, digs: 0, published: false };
  const live = { huntId: 21n, stage: 1, digs: 0, published: false };
  const finished = { huntId: 19n, stage: 2, digs: 1, published: false };
  assert.equal(chooseTarget([revealed, publishedHunt, emptyRevealed, live, finished]), 19n);
  assert.equal(chooseTarget([live, { ...live, huntId: 25n }, revealed]), 25n);
  assert.equal(chooseTarget([finished, { huntId: 14n, stage: 2, digs: 6, published: false }, { huntId: 13n, stage: 2, digs: 6, published: false }]), 14n);
  assert.equal(chooseTarget([revealed, publishedHunt, emptyRevealed, finished]), 19n);
  assert.equal(chooseTarget([publishedHunt, emptyRevealed, revealed, { ...revealed, huntId: 22n }]), 22n);
  assert.equal(chooseTarget([publishedHunt, emptyRevealed]), null);
  assert.equal(chooseTarget([]), null);
});

test("refusals are recognised by the SDK's error names and words, through wrapped causes, and name their handles", () => {
  const publicRefusal = Object.assign(new Error(`2 handles are not allowed for public decryption: ${TREASURE}, ${PAID}`), {
    name: "AclPublicDecryptionError",
    handles: [TREASURE, PAID],
  });
  const wrapped = new Error("decryption failed", { cause: publicRefusal });
  assert.equal(isPublicRefusal(publicRefusal), true);
  assert.equal(isPublicRefusal(wrapped), true);
  assert.equal(isPrivateRefusal(publicRefusal), false);
  assert.deepEqual(refusedHandles(wrapped).sort(), [TREASURE, PAID].sort());

  const privateRefusal = Object.assign(new Error(`User ${STRANGER} is not authorized to decrypt handle ${squares[0]}!`), { name: "AclUserDecryptionError" });
  assert.equal(isPrivateRefusal(privateRefusal), true);
  assert.equal(isPrivateRefusal(new Error("outer", { cause: privateRefusal })), true);
  assert.equal(isPublicRefusal(privateRefusal), false);
  assert.deepEqual(refusedHandles(privateRefusal), [squares[0]]);
  assert.equal(isPrivateRefusal(Object.assign(new Error("no"), { code: "NOT_ENTITLED" })), true);

  const network = new Error("fetch failed");
  assert.equal(isPublicRefusal(network), false);
  assert.equal(isPrivateRefusal(network), false);
});

function scriptedSdk(script: { publicResult?: () => unknown; privateResult?: () => unknown; grant?: () => unknown }) {
  const calls = { publicHandles: [] as Hex[][], privatePairs: [] as { encryptedValue: Hex; contractAddress: string }[][], grants: [] as string[][] };
  const sdk = {
    decryption: {
      decryptPublicValues: async (handles: Hex[]) => {
        calls.publicHandles.push(handles);
        return script.publicResult!();
      },
      decryptValues: async (pairs: { encryptedValue: Hex; contractAddress: string }[]) => {
        calls.privatePairs.push(pairs);
        return script.privateResult!();
      },
    },
    permits: {
      grantPermit: async (contracts: string[]) => {
        calls.grants.push(contracts);
        return script.grant?.();
      },
    },
  } as unknown as ZamaSDK;
  return { sdk, calls };
}

test("a public attempt is refused only by the access list; anything else is unknown, and an open is reported as an open", async () => {
  const refusal = Object.assign(new Error("not allowed"), { name: "AclPublicDecryptionError", handles: [TREASURE] });
  const refused = scriptedSdk({
    publicResult: () => {
      throw refusal;
    },
  });
  assert.deepEqual(await tryPublicly(refused.sdk, [TREASURE, PAID]), { outcome: "refused", refused: [TREASURE] });
  assert.deepEqual(refused.calls.publicHandles, [[TREASURE, PAID]]);

  const unnamed = scriptedSdk({
    publicResult: () => {
      throw Object.assign(new Error("Handle is not allowed for public decryption"), { name: "ContractError" });
    },
  });
  assert.deepEqual(await tryPublicly(unnamed.sdk, [TREASURE, PAID]), { outcome: "refused", refused: [TREASURE, PAID] });

  const down = scriptedSdk({
    publicResult: () => {
      throw new Error("fetch failed");
    },
  });
  assert.deepEqual(await tryPublicly(down.sdk, [TREASURE]), { outcome: "unknown", reason: "network" });

  const open = scriptedSdk({ publicResult: () => ({ clearValues: { [TREASURE]: 17, [PAID]: true }, decryptionProof: "0x01" }) });
  assert.deepEqual(await tryPublicly(open.sdk, [TREASURE, PAID]), {
    outcome: "opened",
    values: [
      { handle: TREASURE, value: 17n },
      { handle: PAID, value: 1n },
    ],
  });
});

test("a private attempt signs a permit for the game only, asks for every handle against the game, and reports the refusal", async () => {
  const refusal = Object.assign(new Error(`User ${STRANGER} is not authorized to decrypt handle ${squares[0]}!`), { name: "AclUserDecryptionError" });
  const refused = scriptedSdk({
    privateResult: () => {
      throw refusal;
    },
  });
  assert.deepEqual(await tryPrivately(refused.sdk, [squares[0]!, squares[1]!]), { outcome: "refused", refused: [squares[0]] });
  assert.deepEqual(refused.calls.grants, [[SOLO_HUNT_ADDRESS]]);
  assert.deepEqual(refused.calls.privatePairs, [
    [
      { encryptedValue: squares[0], contractAddress: SOLO_HUNT_ADDRESS },
      { encryptedValue: squares[1], contractAddress: SOLO_HUNT_ADDRESS },
    ],
  ]);

  const noPermit = scriptedSdk({
    grant: () => {
      throw new Error("signer missing");
    },
  });
  assert.deepEqual(await tryPrivately(noPermit.sdk, [TREASURE]), { outcome: "unknown", reason: "other" });
  assert.deepEqual(noPermit.calls.privatePairs, []);

  const open = scriptedSdk({ privateResult: () => ({ [TREASURE]: 200n }) });
  assert.deepEqual(await tryPrivately(open.sdk, [TREASURE]), { outcome: "opened", values: [{ handle: TREASURE, value: 200n }] });
});

test("the access list is asked five questions per value at one block, and the answers land on the right value", async () => {
  const secrets: Secret[] = [
    { id: "treasure", kind: "treasure", digIndex: null, handle: TREASURE },
    { id: "clue-0", kind: "clue", digIndex: 0, handle: clues[0]! },
  ];
  const seen: { functionName: string; args: readonly unknown[] }[] = [];
  let block: bigint | undefined;
  const client = {
    multicall: async ({ contracts, blockNumber }: { contracts: { functionName: string; args: readonly unknown[] }[]; blockNumber: bigint }) => {
      block = blockNumber;
      seen.push(...contracts);
      // treasure: only the game. clue: the player and the game.
      return [false, false, false, false, true, false, false, true, false, true];
    },
  } as unknown as PublicClient;
  const answers = await askAccessList(client, secrets, { stranger: STRANGER, player: PLAYER, owner: OWNER }, 99n);
  assert.equal(block, 99n);
  assert.equal(seen.length, 10);
  assert.deepEqual(
    seen.slice(0, 5).map((c) => [c.functionName, c.args[1] ?? null]),
    [
      ["isAllowedForDecryption", null],
      ["persistAllowed", STRANGER],
      ["persistAllowed", PLAYER],
      ["persistAllowed", OWNER],
      ["persistAllowed", SOLO_HUNT_ADDRESS],
    ],
  );
  assert.equal(seen[5]!.args[0], clues[0]);
  assert.deepEqual(answers.get("treasure"), { publicly: false, stranger: false, player: false, owner: false, game: true });
  assert.deepEqual(answers.get("clue-0"), { publicly: false, stranger: false, player: true, owner: false, game: true });
  assert.equal(judge(secrets[0]!, answers.get("treasure")!), "sealed");
  assert.equal(judge(secrets[1]!, answers.get("clue-0")!), "sealed");
});

test("the found flag is trusted only when storage beside it holds the handles the view reports", async () => {
  const base = huntSlot(22n);
  const words = (found: Hex, treasure = TREASURE) => {
    const order = [treasure, PAID, found, WINNINGS];
    return { getStorageAt: async ({ slot }: { slot: Hex }) => order[Number(BigInt(slot) - base - 2n)] ?? handle(0) } as unknown as PublicClient;
  };
  const chain = { huntId: 22n, readAt: 5n, handles: { treasure: TREASURE, paid: PAID, winnings: WINNINGS, squares: [], clues: [] } };
  assert.equal(await readFound(words(FOUND), chain), FOUND);
  assert.equal(await readFound(words(FOUND, handle(0x99)), chain), null);
  assert.equal(await readFound(words(handle(0)), chain), null);
});
