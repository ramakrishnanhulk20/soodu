// Prints the Zama compute (HCU) of every SharedIsland action on the Hardhat mock, read with the fhevm
// plugin's computeTransactionHCU, and fails if any action uses half or more of either per-transaction
// limit (C5.1). The mock's HCULimit enforces the same two limits as Sepolia's. Local only: no key, no network.
// Run from packages/contracts: npm run measure:island
import { createRequire } from "node:module";
import { network } from "hardhat";

const { ethers, fhevm } = await network.create();
const [owner, alice, bob, carol, dave, erin] = await ethers.getSigners();
const pluginVersion = (createRequire(import.meta.url)("@fhevm/hardhat-plugin-v3/package.json") as { version: string }).version;

const REVEAL_DELAY = 96;
const CUSDT = 1_000_000n;
const FEE = 5n * CUSDT;
const TX_LIMIT = 20_000_000;
const DEPTH_LIMIT = 5_000_000;

type Handle = `0x${string}`;
type Player = typeof alice;
type Row = { action: string; hcu: number; depth: number };
type Receipt = { hash: string; status: number | null; logs: readonly { address: string; topics: readonly string[]; data: string }[] };
type Pending = Promise<{ wait: () => Promise<Receipt | null> }>;

const rows: Row[] = [];

async function send(pending: Pending): Promise<Receipt> {
  const receipt = await (await pending).wait();
  if (receipt === null || receipt.status !== 1) throw new Error("transaction failed");
  return receipt;
}

async function meter(action: string, pending: Pending): Promise<Receipt> {
  const receipt = await send(pending);
  const result = await fhevm.computeTransactionHCU(receipt.hash);
  rows.push({ action, hcu: result.globalHCU, depth: result.maxHCUDepth });
  return receipt;
}

async function stack(blocking: boolean) {
  const usdt = await ethers.deployContract("TestUSDT");
  const cusdt = blocking
    ? await ethers.getContractAt("TestCusdt", await (await ethers.deployContract("TestCusdtBlocking", [usdt])).getAddress())
    : await ethers.deployContract("TestCusdt", [usdt]);
  const island = await ethers.deployContract("SharedIsland", [cusdt, usdt, REVEAL_DELAY, owner.address]);
  return { usdt, cusdt, island, cusdtAddress: await cusdt.getAddress(), islandAddress: await island.getAddress() };
}
type Stack = Awaited<ReturnType<typeof stack>>;

async function outfit(s: Stack, player: Player) {
  await send(s.usdt.mint(player.address, 100n * CUSDT));
  await send(s.usdt.connect(player).approve(s.cusdtAddress, 100n * CUSDT));
  await send(s.cusdt.connect(player).wrap(player.address, 100n * CUSDT));
}

async function fee(s: Stack, player: Player, amount: bigint): Pending {
  const input = await fhevm.helpers.encryptUint64({ value: amount, contractAddress: s.cusdtAddress, userAddress: player.address });
  return s.cusdt
    .connect(player)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](s.islandAddress, input.externalEuint64, input.inputProof, "0x");
}

async function dig(s: Stack, player: Player, bookId: bigint, square: number): Pending {
  const input = await fhevm.helpers.encryptUint8({ value: square, contractAddress: s.islandAddress, userAddress: player.address });
  return s.island.connect(player).dig(bookId, input.externalEuint8, input.inputProof);
}

async function treasureOf(s: Stack, roundId: bigint): Promise<number> {
  return fhevm.cleartextDb.readUint8({ euint8: (await s.island.roundHandlesOf(roundId)).treasure as Handle });
}

async function winProof(s: Stack, bookId: bigint, index: number) {
  const marker = (await s.island.bookHandlesOf(bookId)).markers[index] as Handle;
  const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint32WithSignatures({ euint32: marker });
  return { value: BigInt(clearValue), proof: checkSignaturesArgs.decryptionProof };
}

const s = await stack(false);
for (const player of [alice, bob, carol]) await outfit(s, player);

await meter("openRound (the first round)", s.island.connect(dave).openRound());
await meter("entry, counted 5 cUSDT, a new cUSDT holder is the island (whole transfer-and-call)", fee(s, alice, FEE));
const aliceBook = await s.island.bookCount();
await meter("entry, counted 5 cUSDT (whole transfer-and-call)", fee(s, bob, FEE));
const bobBook = await s.island.bookCount();
await meter("entry, wrong fee 4 cUSDT (whole transfer-and-call, refunded)", fee(s, carol, 4n * CUSDT));
const carolBook = await s.island.bookCount();

const treasure = await treasureOf(s, 1n);
await meter("dig, miss", dig(s, alice, aliceBook, treasure ^ 0xff));
await meter("dig, an uncounted book on the treasure square", dig(s, carol, carolBook, treasure));
await meter("dig, the first counted hit", dig(s, alice, aliceBook, treasure));
await meter("dig, miss after the hit", dig(s, bob, bobBook, treasure ^ 0x01));
await meter("dig, a second hit", dig(s, bob, bobBook, treasure));
await meter("dig, miss", dig(s, alice, aliceBook, treasure ^ 0x10));
for (const square of [treasure ^ 0x11, treasure ^ 0x12, treasure ^ 0x13]) await send(dig(s, alice, aliceBook, square));
await meter("entry, exact fee after the winning dig (whole transfer-and-call, refunded)", fee(s, carol, FEE));

await send(s.usdt.mint(dave.address, 20n * CUSDT));
await send(s.usdt.connect(dave).approve(s.islandAddress, 20n * CUSDT));
await meter("sponsor (20 cUSDT)", s.island.connect(dave).sponsor(20n * CUSDT));

const won = await winProof(s, aliceBook, 1);
await meter("settle, pot paid and the next round opened", s.island.connect(dave).settle(aliceBook, 1, won.value, won.proof));
await ethers.provider.send("hardhat_mine", [`0x${REVEAL_DELAY.toString(16)}`]);
await meter("requestReveal", s.island.connect(dave).requestReveal(1n));
const reveal = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: (await s.island.roundHandlesOf(1n)).treasure as Handle });
await meter("confirmReveal", s.island.connect(dave).confirmReveal(1n, reveal.clearValue, reveal.checkSignaturesArgs.decryptionProof));
await meter("publish, 6 digs", s.island.connect(alice).publish(aliceBook));
await meter("publish, 1 dig", s.island.connect(carol).publish(carolBook));

// A deferred payout while paused: the token blocks the winner, so the settle pays nothing and opens no round.
const b = await stack(true);
const blocking = await ethers.getContractAt("TestCusdtBlocking", b.cusdtAddress);
await outfit(b, erin);
await send(b.island.connect(dave).openRound());
await send(fee(b, erin, FEE));
await send(dig(b, erin, 1n, await treasureOf(b, 1n)));
const deferred = await winProof(b, 1n, 0);
await send(blocking.connect(owner).setBlocked(erin.address, true));
await send(b.island.connect(owner).pause());
await meter("settle, deferred and paused (no payout, no next round)", b.island.connect(dave).settle(1n, 0, deferred.value, deferred.proof));
await send(blocking.connect(owner).setBlocked(erin.address, false));
await meter("claimPayout", b.island.connect(dave).claimPayout(1n));
await send(b.island.connect(owner).unpause());
await meter("openRound (a later round, on what was set aside)", b.island.connect(dave).openRound());

const n = (value: number) => value.toLocaleString("en-US");
const pct = (part: number, whole: number) => `${((100 * part) / whole).toFixed(2)}%`;
console.log(`@fhevm/hardhat-plugin-v3 ${pluginVersion}; shares are of ${n(TX_LIMIT)} per transaction and ${n(DEPTH_LIMIT)} depth, Sepolia's limits\n`);
for (const r of rows) {
  console.log(`${r.action.padEnd(84)} HCU ${n(r.hcu).padStart(9)} (${pct(r.hcu, TX_LIMIT).padStart(6)})  depth ${n(r.depth).padStart(9)} (${pct(r.depth, DEPTH_LIMIT).padStart(6)})`);
}

const digs = rows.filter((r) => r.action.startsWith("dig"));
const entries = rows.filter((r) => r.action.startsWith("entry") && !r.action.includes("new cUSDT holder"));
console.log(`\ndig: ${new Set(digs.map((r) => `${r.hcu}|${r.depth}`)).size} distinct (HCU, depth) pair(s) over ${digs.length} digs: hits, misses, counted and uncounted`);
console.log(`entry: ${new Set(entries.map((r) => `${r.hcu}|${r.depth}`)).size} distinct (HCU, depth) pair(s) over ${entries.length} entries: counted, wrong fee and too late`);
const heaviest = rows.reduce((a, r) => (r.hcu > a.hcu ? r : a));
const deepest = rows.reduce((a, r) => (r.depth > a.depth ? r : a));
console.log(`heaviest: ${heaviest.action}, ${n(heaviest.hcu)} HCU (${pct(heaviest.hcu, TX_LIMIT)})`);
console.log(`deepest: ${deepest.action}, ${n(deepest.depth)} depth (${pct(deepest.depth, DEPTH_LIMIT)})`);
const over = rows.filter((r) => r.hcu * 2 >= TX_LIMIT || r.depth * 2 >= DEPTH_LIMIT);
if (over.length > 0) {
  console.log(`FAIL: ${over.map((r) => r.action).join("; ")} use half or more of a limit`);
  process.exit(1);
}
console.log("PASS: every action is under half of both limits");
