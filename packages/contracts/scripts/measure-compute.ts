// Prints the Zama compute (HCU) of every SoloHunt and Outfitter action on the Hardhat mock, the numbers in
// docs/compute-costs.md, read with the fhevm plugin's computeTransactionHCU. The mock's HCULimit enforces the
// same two limits as Sepolia's; npm run measure:gas reads Sepolia's. Local only: no key, no network.
// Run from packages/contracts: npm run measure:compute
import { createRequire } from "node:module";
import { network } from "hardhat";

const { ethers, fhevm } = await network.create();
const [owner, alice, bob, carol, dave, erin] = await ethers.getSigners();
const pluginVersion = (createRequire(import.meta.url)("@fhevm/hardhat-plugin-v3/package.json") as { version: string }).version;

const DIG_WINDOW = 50;
const REVEAL_DELAY = 96;
const CUSDT = 1_000_000n;
const FEE = 5n * CUSDT;
const MAX_PRIZE = 100n * CUSDT;
const TX_LIMIT = 20_000_000;
const DEPTH_LIMIT = 5_000_000;

type Handle = `0x${string}`;
type Player = typeof alice;
type Row = { action: string; hcu: number; depth: number; tx: string };
type Pending = Promise<{ wait: () => Promise<{ hash: string; status: number | null } | null> }>;
type FeeInput = { externalEuint64: Handle; inputProof: Handle };

const rows: Row[] = [];

async function meter(action: string, pending: Pending) {
  const receipt = await (await pending).wait();
  if (receipt === null || receipt.status !== 1) throw new Error(`${action} failed`);
  const result = await fhevm.computeTransactionHCU(receipt.hash);
  rows.push({ action, hcu: result.globalHCU, depth: result.maxHCUDepth, tx: receipt.hash });
  return result;
}

async function send(pending: Pending) {
  const receipt = await (await pending).wait();
  if (receipt === null || receipt.status !== 1) throw new Error("setup transaction failed");
}

async function stack(blocking: boolean) {
  const usdt = await ethers.deployContract("TestUSDT");
  const cusdt = blocking
    ? await ethers.getContractAt("TestCusdt", await (await ethers.deployContract("TestCusdtBlocking", [usdt])).getAddress())
    : await ethers.deployContract("TestCusdt", [usdt]);
  const game = await ethers.deployContract("SoloHunt", [cusdt, usdt, DIG_WINDOW, REVEAL_DELAY, owner.address]);
  const outfitter = await ethers.deployContract("Outfitter", [usdt, cusdt, game]);
  return { usdt, cusdt, game, outfitter, cusdtAddress: await cusdt.getAddress(), gameAddress: await game.getAddress() };
}
type Stack = Awaited<ReturnType<typeof stack>>;

function sendFee(s: Stack, player: Player, input: FeeInput) {
  return s.cusdt
    .connect(player)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](s.gameAddress, input.externalEuint64, input.inputProof, "0x");
}

function feeInput(s: Stack, player: Player, amount: bigint) {
  return fhevm.helpers.encryptUint64({ value: amount, contractAddress: s.cusdtAddress, userAddress: player.address });
}

function digInput(s: Stack, player: Player, square: number) {
  return fhevm.helpers.encryptUint8({ value: square, contractAddress: s.gameAddress, userAddress: player.address });
}

async function treasureOf(s: Stack, huntId: bigint): Promise<number> {
  return fhevm.cleartextDb.readUint8({ euint8: (await s.game.handlesOf(huntId)).treasure as Handle });
}

async function waitOutRevealDelay() {
  await ethers.provider.send("hardhat_mine", [`0x${REVEAL_DELAY.toString(16)}`]);
}

const s = await stack(false);

// The mock meter's own limits, read from the HCULimit contract the plugin deploys.
const { CoprocessorAddress } = await fhevm.getCoprocessorConfig(s.gameAddress);
const executor = new ethers.Contract(CoprocessorAddress, ["function getHCULimitAddress() view returns (address)"], ethers.provider);
const hcuLimit = new ethers.Contract(
  await executor.getFunction("getHCULimitAddress")(),
  ["function getMaxHCUPerTx() view returns (uint48)", "function getMaxHCUDepthPerTx() view returns (uint48)"],
  ethers.provider,
);
const mockTxLimit = Number(await hcuLimit.getFunction("getMaxHCUPerTx")());
const mockDepthLimit = Number(await hcuLimit.getFunction("getMaxHCUDepthPerTx")());

await meter("fundBank (first deposit, the game is a new cUSDT holder)", s.outfitter.connect(owner).fundBank());
await meter("fundBank (later deposit)", s.outfitter.connect(owner).fundBank());
await meter("outfit (the player is a new cUSDT holder)", s.outfitter.connect(alice).outfit());
await meter("outfit (the player already holds cUSDT)", s.outfitter.connect(alice).outfit());

await send(s.usdt.mint(carol.address, MAX_PRIZE));
await send(s.usdt.connect(carol).approve(s.gameAddress, MAX_PRIZE));
await meter("fund (direct, 100 cUSDT)", s.game.connect(carol).fund(MAX_PRIZE));

// One paid hunt: a miss, the first hit, then four more digs, finish with a 25 cUSDT payout, reveal, publish 6.
const paidHunt = (await s.game.huntCount()) + 1n;
await meter("start, paid 5 cUSDT (whole transfer-and-call)", sendFee(s, alice, await feeInput(s, alice, FEE)));
const treasure = await treasureOf(s, paidHunt);
const squares = [treasure ^ 0xff, treasure, treasure ^ 0x01, treasure, treasure ^ 0x10, treasure ^ 0x11];
const labels = ["dig, miss", "dig, first hit", "dig, miss after the hit", "dig, second hit", "dig, miss", "dig, miss (sixth)"];
for (const [i, square] of squares.entries()) {
  const input = await digInput(s, alice, square);
  await meter(labels[i]!, s.game.connect(alice).dig(paidHunt, input.externalEuint8, input.inputProof));
}
await meter("finish, paid (25 cUSDT sent)", s.game.connect(alice).finish(paidHunt));
await waitOutRevealDelay();
await meter("requestReveal", s.game.connect(dave).requestReveal(paidHunt));
const proof = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: (await s.game.handlesOf(paidHunt)).treasure as Handle });
await meter("confirmReveal", s.game.connect(dave).confirmReveal(paidHunt, proof.clearValue, proof.checkSignaturesArgs.decryptionProof));
await meter("publish, 6 digs", s.game.connect(alice).publish(paidHunt));

// An unpaid start (4 cUSDT, refunded) and a hunt with no digs, for publish with 0 digs.
await send(s.outfitter.connect(bob).outfit());
const emptyHunt = (await s.game.huntCount()) + 1n;
await meter("start, unpaid 4 cUSDT (whole transfer-and-call, refunded)", sendFee(s, bob, await feeInput(s, bob, 4n * CUSDT)));
await meter("finish, paid (0 cUSDT sent, no digs)", s.game.connect(bob).finish(emptyHunt));
await waitOutRevealDelay();
await send(s.game.connect(bob).requestReveal(emptyHunt));
await meter("publish, 0 digs", s.game.connect(bob).publish(emptyHunt));

// A deferred payout: the token blocks the player after the start, then unblocks them for the claim.
const b = await stack(true);
const blocking = await ethers.getContractAt("TestCusdtBlocking", b.cusdtAddress);
await send(b.outfitter.connect(owner).fundBank());
await send(b.outfitter.connect(erin).outfit());
const deferredHunt = (await b.game.huntCount()) + 1n;
await send(sendFee(b, erin, await feeInput(b, erin, FEE)));
const hit = await digInput(b, erin, await treasureOf(b, deferredHunt));
await send(b.game.connect(erin).dig(deferredHunt, hit.externalEuint8, hit.inputProof));
await send(blocking.connect(owner).setBlocked(erin.address, true));
await meter("finish, deferred (the token refused the payout)", b.game.connect(erin).finish(deferredHunt));
const [, , , , , payoutPending] = await b.game.huntOf(deferredHunt);
if (!payoutPending) throw new Error("the payout was not deferred");
await send(blocking.connect(owner).setBlocked(erin.address, false));
await meter("claimPayout (100 cUSDT sent)", b.game.connect(dave).claimPayout(deferredHunt));

// The game's hook alone: HookCaller calls it directly and adds one trivial 64-bit encrypt of its own. The
// hook's FHE.asEuint64(0) for the winnings is the same operation, so the winnings handle's price is subtracted.
const hookUsdt = await ethers.deployContract("TestUSDT");
const hook = await ethers.deployContract("HookCaller", [await hookUsdt.getAddress(), 6, 1]);
const hookGame = await ethers.deployContract("SoloHunt", [hook, hookUsdt, DIG_WINDOW, REVEAL_DELAY, owner.address]);
await send(hookUsdt.mint(owner.address, MAX_PRIZE));
await send(hookUsdt.connect(owner).approve(hookGame, MAX_PRIZE));
await send(hookGame.connect(owner).fund(MAX_PRIZE));
const hookResult = await meter(
  "hook through HookCaller (the game's hook plus one trivial encrypt)",
  hook.callHook(await hookGame.getAddress(), alice.address, alice.address, FEE, "0x"),
);
const winningsHandle = (await hookGame.handlesOf(1n)).winnings.toLowerCase();
const trivial = Object.entries(hookResult.HCUDepthByHandle).find(([handle]) => handle.toLowerCase() === winningsHandle)?.[1];
if (trivial === undefined) throw new Error("no depth recorded for the winnings handle");

const n = (value: number) => value.toLocaleString("en-US");
const pct = (part: number, whole: number) => `${((100 * part) / whole).toFixed(2)}%`;
console.log(`@fhevm/hardhat-plugin-v3 ${pluginVersion}, mock HCULimit limits: ${n(mockTxLimit)} per transaction, ${n(mockDepthLimit)} depth`);
console.log(`shares below are of ${n(TX_LIMIT)} per transaction and ${n(DEPTH_LIMIT)} depth, Sepolia's limits\n`);
for (const r of rows) {
  console.log(
    `${r.action.padEnd(68)} HCU ${n(r.hcu).padStart(9)} (${pct(r.hcu, TX_LIMIT).padStart(6)})  depth ${n(r.depth).padStart(9)} (${pct(r.depth, DEPTH_LIMIT).padStart(6)})  tx ${r.tx}`,
  );
}
const hookOnly = rows.find((r) => r.action.startsWith("hook through"))!.hcu - trivial;
console.log(`\ntrivial 64-bit encrypt (the winnings handle's own price): ${n(trivial)}`);
console.log(`the game's hook alone: ${n(hookOnly)} HCU (${pct(hookOnly, TX_LIMIT)} of the transaction limit)`);

const digs = rows.filter((r) => r.action.startsWith("dig"));
console.log(`dig: ${new Set(digs.map((r) => `${r.hcu}|${r.depth}`)).size} distinct (HCU, depth) pair(s) over ${digs.length} digs, hits and misses`);
const first = rows.findIndex((r) => r.action.startsWith("start, paid"));
const last = rows.findIndex((r) => r.action.startsWith("finish, paid (25"));
const huntRows = rows.slice(first, last + 1);
if (huntRows.length !== 8) throw new Error(`expected 8 rows for one hunt, got ${huntRows.length}`);
console.log(`one paid hunt, start + 6 digs + finish: ${n(huntRows.reduce((sum, r) => sum + r.hcu, 0))} HCU over ${huntRows.length} transactions`);
