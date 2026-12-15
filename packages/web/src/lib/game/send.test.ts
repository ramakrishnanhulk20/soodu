// The one module every write goes through (threat model C8.2, C8.4, C8.7, C9.2): what it refuses to send, exactly
// what it hands the wallet, and how it judges a bundle's receipt. The wallet, the bundler and the RPC are scripted.
// Not covered here: Privy's real wallet and bundler, which full hunts played from a real browser exercise.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionData,
  zeroAddress,
} from "viem";
import * as cusdt from "../../data/abi/cUSDT.ts";
import * as entryPoint from "../../data/abi/EntryPoint.ts";
import * as errors from "../../data/abi/errors.ts";
import * as outfitter from "../../data/abi/Outfitter.ts";
import * as sharedIsland from "../../data/abi/SharedIsland.ts";
import * as soloHunt from "../../data/abi/SoloHunt.ts";
import { isAllowedTarget } from "./contracts.ts";
import { type SponsoredSend, SendError, findEvent, sendCall, userOpResult } from "./send.ts";

const PLAYER: Address = "0x00000000000000000000000000000000000000aa";
const OTHER: Address = "0x00000000000000000000000000000000000000bb";
// The plain test dollar that cUSDT wraps: a real token of this game's world that the site must still never send to.
const PLAIN_USDT = "0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0";
const HASH = `0x${"11".repeat(32)}` as Hex;
const OP_HASH = `0x${"22".repeat(32)}` as Hex;
const SEPOLIA = 11155111;

function opEvent(sender: Address, success: boolean, emitter: Address = entryPoint.address) {
  return {
    address: emitter,
    topics: encodeEventTopics({ abi: entryPoint.abi, eventName: "UserOperationEvent", args: { userOpHash: OP_HASH, sender, paymaster: zeroAddress } }),
    data: encodeAbiParameters([{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }], [0n, success, 1n, 1n]),
  };
}

function revertReason(sender: Address, reason: Hex) {
  return {
    address: entryPoint.address,
    topics: encodeEventTopics({ abi: entryPoint.abi, eventName: "UserOperationRevertReason", args: { userOpHash: OP_HASH, sender } }),
    data: encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [0n, reason]),
  };
}

function dug(emitter: Address, huntId: bigint) {
  return {
    address: emitter,
    topics: encodeEventTopics({ abi: soloHunt.abi, eventName: "Dug", args: { huntId } }),
    data: encodeAbiParameters([{ type: "uint8" }, { type: "bytes32" }], [0, `0x${"33".repeat(32)}`]),
  };
}

// A bundle's own status is "success" in every receipt here, because that is exactly what must not be trusted.
const receiptWith = (logs: unknown[]) => ({ status: "success", logs }) as unknown as TransactionReceipt;

function scriptedClient(over: { chain?: number; rpcChain?: number; simulate?: () => Promise<unknown>; receipt?: TransactionReceipt } = {}) {
  const calls: string[] = [];
  const publicClient = {
    chain: { id: over.chain ?? SEPOLIA },
    getChainId: async () => {
      calls.push("chainId");
      return over.rpcChain ?? SEPOLIA;
    },
    simulateContract: async () => {
      calls.push("simulate");
      return over.simulate ? over.simulate() : {};
    },
    getTransactionReceipt: async () => {
      calls.push("receipt");
      return over.receipt ?? receiptWith([opEvent(PLAYER, true)]);
    },
  } as unknown as PublicClient;
  return { publicClient, calls };
}

function scriptedWallet() {
  const sent: { input: unknown; options: unknown }[] = [];
  const send = (async (input: unknown, options: unknown) => {
    sent.push({ input, options });
    return { hash: HASH };
  }) as unknown as SponsoredSend;
  return { send, sent };
}

const finish = (publicClient: PublicClient, send: SponsoredSend) =>
  sendCall({ target: "SoloHunt", functionName: "finish", args: [7n], player: PLAYER, send, publicClient });

const refusedFor = (errorName: string) => (error: unknown) => error instanceof SendError && error.stage === "refused" && error.errorName === errorName;

test("only the game, the Outfitter, cUSDT and the island are send targets, whatever the letter case", () => {
  for (const address of [soloHunt.address, outfitter.address, cusdt.address, sharedIsland.address]) {
    assert.equal(isAllowedTarget(address), true);
    assert.equal(isAllowedTarget(address.toLowerCase()), true);
    assert.equal(isAllowedTarget(`0x${address.slice(2).toUpperCase()}`), true);
  }
  for (const address of [entryPoint.address, PLAIN_USDT, zeroAddress, OTHER, "", "0x1234", "not an address", `${soloHunt.address}00`]) {
    assert.equal(isAllowedTarget(address), false, `"${address}" must not be a target`);
  }
});

test("a client on another chain is refused before anything is simulated or signed", async () => {
  const { publicClient, calls } = scriptedClient({ chain: 1 });
  const { send, sent } = scriptedWallet();
  await assert.rejects(finish(publicClient, send), refusedFor("WrongChain"));
  assert.deepEqual([calls, sent.length], [[], 0]);
});

test("an RPC that answers for another chain is refused, whatever the client was told", async () => {
  const { publicClient, calls } = scriptedClient({ rpcChain: 1 });
  const { send, sent } = scriptedWallet();
  await assert.rejects(finish(publicClient, send), refusedFor("WrongChain"));
  assert.deepEqual([calls, sent.length], [["chainId"], 0]);
});

test("a call that fails its read-only run is never sent", async () => {
  const { publicClient, calls } = scriptedClient({ simulate: () => Promise.reject(new Error("execution reverted")) });
  const { send, sent } = scriptedWallet();
  await assert.rejects(finish(publicClient, send), (error) => error instanceof SendError && error.stage === "simulate");
  assert.deepEqual([calls, sent.length], [["chainId", "simulate"], 0]);
});

test("what reaches the wallet is one call: the target, its data and Sepolia's chain id, sponsored, with no wallet window", async () => {
  const { publicClient, calls } = scriptedClient();
  const { send, sent } = scriptedWallet();
  const result = await finish(publicClient, send);
  assert.deepEqual(sent, [
    {
      input: { to: soloHunt.address, data: encodeFunctionData({ abi: soloHunt.abi, functionName: "finish", args: [7n] }), chainId: SEPOLIA },
      options: { sponsor: true, uiOptions: { showWalletUIs: false }, address: PLAYER },
    },
  ]);
  assert.deepEqual(calls, ["chainId", "simulate", "receipt"]);
  assert.deepEqual([result.hash, result.userOp], [HASH, { success: true }]);
});

test("a bundle that succeeded around a reverted call is a failure, named by the game's own error", async () => {
  const receipt = receiptWith([opEvent(PLAYER, false), revertReason(PLAYER, encodeErrorResult({ abi: errors.abi, errorName: "NotPlayer" }))]);
  assert.equal(receipt.status, "success");
  assert.deepEqual(userOpResult(receipt, PLAYER), { success: false, revertReason: "NotPlayer" });
  const result = await finish(scriptedClient({ receipt }).publicClient, scriptedWallet().send);
  assert.deepEqual(result.userOp, { success: false, revertReason: "NotPlayer" });
  // A reason the error list does not know is still a failure, only without a name.
  assert.deepEqual(userOpResult(receiptWith([opEvent(PLAYER, false), revertReason(PLAYER, "0xdeadbeef")]), PLAYER), { success: false });
});

test("only the player's own operation, logged by the real EntryPoint, counts", () => {
  assert.deepEqual(userOpResult(receiptWith([]), PLAYER), { success: false });
  assert.deepEqual(userOpResult(receiptWith([opEvent(OTHER, true)]), PLAYER), { success: false });
  assert.deepEqual(userOpResult(receiptWith([opEvent(PLAYER, true, OTHER)]), PLAYER), { success: false });
  assert.deepEqual(userOpResult(receiptWith([opEvent(OTHER, false), opEvent(PLAYER, true)]), PLAYER), { success: true });
  // Two operations from the player in one receipt cannot be told apart, so neither is believed.
  assert.deepEqual(userOpResult(receiptWith([opEvent(PLAYER, true), opEvent(PLAYER, true)]), PLAYER), { success: false });
});

test("an event with the game's signature from another address is ignored, and two matches count as none", () => {
  const find = (logs: unknown[]) =>
    findEvent(receiptWith(logs), { contract: { address: soloHunt.address, abi: soloHunt.abi }, eventName: "Dug", where: (args) => args.huntId === 7n });
  assert.equal(find([dug(OTHER, 7n)]), undefined);
  assert.equal(find([dug(soloHunt.address, 8n)]), undefined);
  assert.equal(find([dug(soloHunt.address, 7n), dug(soloHunt.address, 7n)]), undefined);
  assert.equal(find([dug(OTHER, 7n), dug(soloHunt.address, 7n)])?.args.digIndex, 0);
});

test("a log of another event from the same contract is never taken for the one asked for", () => {
  const finished = {
    address: soloHunt.address,
    topics: encodeEventTopics({ abi: soloHunt.abi, eventName: "HuntFinished", args: { huntId: 7n, player: PLAYER } }),
    data: encodeAbiParameters([{ type: "bool" }], [false]),
  };
  const game = { address: soloHunt.address, abi: soloHunt.abi };
  // Both events carry a player, so only the name tells a finish from a start.
  assert.equal(findEvent(receiptWith([finished]), { contract: game, eventName: "HuntStarted", where: () => true }), undefined);
  assert.equal(findEvent(receiptWith([finished]), { contract: game, eventName: "HuntFinished", where: (args) => args.huntId === 7n })?.args.payoutDeferred, false);
});
