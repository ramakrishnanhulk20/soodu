// A daily look at the live game, read only: it sends nothing, holds no key and never asks Zama's relayer.
// It fails (exit code 1) when something a player relies on has changed:
//   - the game is paused, or its bank has little room left;
//   - the island is paused, has no open round, or holds a pot its winner has not been paid;
//   - Zama's compute meter has switched its allowlist on without the game, the island or cUSDT on it, which
//     would make every start, entry and dig revert;
//   - a value that must still be sealed is marked publicly decryptable on Zama's access list.
// Run from packages/contracts: npm run watch:live      (optional: SEPOLIA_RPC_URL, SITE_URL)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Address, type Hex, createPublicClient, fallback, getAddress, http, parseAbi } from "viem";
import { sepolia } from "viem/chains";

const SEPOLIA_CHAIN_ID = 11_155_111;
const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
/** Tried when the first endpoint fails or refuses a read, so one provider's bad day is not a false alarm. */
const BACKUP_RPC_URL = "https://sepolia.gateway.tenderly.co";
/** Zama's host contracts on Sepolia, as ZamaConfig in @fhevm/solidity 0.13.4 names them. */
const ACL: Address = "0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D";
const EXECUTOR: Address = "0x92C920834Ec8941d2C77D188936E1f7A6f49c127";
/** How many of the newest hunts, and of the island's newest rounds and books, are checked for sealed values. */
const LOOK_BACK = 40n;
/** The bank covers this many more hunts at least, or the watch says so. */
const MIN_CAPACITY = 100n;
const ZERO_HANDLE = `0x${"00".repeat(32)}`;

const gameAbi = parseAbi([
  "function paused() view returns (bool)",
  "function huntCount() view returns (uint256)",
  "function capacityLeft() view returns (uint256)",
  "function huntOf(uint256 huntId) view returns (address player, uint8 stage, uint8 digs, uint64 startBlock, uint64 finishBlock, bool payoutPending, bool published, uint8 clearTreasure)",
  "function handlesOf(uint256 huntId) view returns (bytes32 treasure, bytes32 paid, bytes32 winnings, bytes32[6] squares, bytes32[6] clues)",
]);
const islandAbi = parseAbi([
  "function paused() view returns (bool)",
  "function openRoundId() view returns (uint256)",
  "function roundCount() view returns (uint256)",
  "function bookCount() view returns (uint32)",
  "function roundOf(uint256 roundId) view returns (uint8 stage, address winner, uint32 winningBook, uint32 books, uint64 openBlock, uint64 settleBlock, bool payoutPending, uint8 clearTreasure)",
  "function roundHandlesOf(uint256 roundId) view returns (bytes32 treasure, bytes32 marker, bytes32 pot)",
  "function bookOf(uint32 bookId) view returns (address player, uint256 roundId, uint8 digs, bool published)",
  "function bookHandlesOf(uint32 bookId) view returns (bytes32 counted, bytes32[6] squares, bytes32[6] clues, bytes32[6] markers)",
]);
const meterAbi = parseAbi([
  "function getHCULimitAddress() view returns (address)",
  "function getVersion() view returns (string)",
  "function isAllowlistActivated() view returns (bool)",
  "function isAllowlisted(address account) view returns (bool)",
]);
const aclAbi = parseAbi(["function isAllowedForDecryption(bytes32 handle) view returns (bool)"]);

const deployment = JSON.parse(readFileSync(fileURLToPath(new URL("../deployments/sepolia.json", import.meta.url)), "utf8")) as {
  chainId: number;
  tokens: { cusdt: string };
  contracts: { SoloHunt: { address: string }; SharedIsland?: { address: string } };
};
const game = getAddress(deployment.contracts.SoloHunt.address);
const island = deployment.contracts.SharedIsland ? getAddress(deployment.contracts.SharedIsland.address) : undefined;
const cusdt = getAddress(deployment.tokens.cusdt);
const endpoints = [...new Set([process.env.SEPOLIA_RPC_URL?.trim() || DEFAULT_RPC_URL, DEFAULT_RPC_URL, BACKUP_RPC_URL])];
const client = createPublicClient({ chain: sepolia, transport: fallback(endpoints.map((url) => http(url, { timeout: 30_000 })), { retryCount: 3 }) });

const problems: string[] = [];
const ok = (line: string): void => console.log(`OK    ${line}`);
const bad = (line: string): void => {
  problems.push(line);
  console.log(`FAIL  ${line}`);
};

async function main(): Promise<void> {
  if ((await client.getChainId()) !== SEPOLIA_CHAIN_ID || deployment.chainId !== SEPOLIA_CHAIN_ID) throw new Error("this is not Sepolia");
  const block = await client.getBlockNumber();
  console.log(`Soodu watch at Sepolia block ${block}, game ${game}`);

  const code = await client.getCode({ address: game, blockNumber: block });
  if (code === undefined || code.length <= 2) bad("the game has no code at its address");

  const [paused, huntCount, capacity] = await Promise.all([
    client.readContract({ address: game, abi: gameAbi, functionName: "paused", blockNumber: block }),
    client.readContract({ address: game, abi: gameAbi, functionName: "huntCount", blockNumber: block }),
    client.readContract({ address: game, abi: gameAbi, functionName: "capacityLeft", blockNumber: block }),
  ]);
  if (paused) bad("new hunts are paused");
  else ok("new hunts are not paused");
  if (capacity < MIN_CAPACITY) bad(`the bank covers only ${capacity} more hunts: top it up with Outfitter.fundBank()`);
  else ok(`the bank covers ${capacity} more hunts; ${huntCount} played so far`);

  const meter = await client.readContract({ address: EXECUTOR, abi: meterAbi, functionName: "getHCULimitAddress", blockNumber: block });
  const version = await client.readContract({ address: meter, abi: meterAbi, functionName: "getVersion", blockNumber: block });
  try {
    const active = await client.readContract({ address: meter, abi: meterAbi, functionName: "isAllowlistActivated", blockNumber: block });
    const watched: [string, Address][] = [["the game", game], ["cUSDT", cusdt]];
    if (island !== undefined) watched.push(["the island", island]);
    const listed = await Promise.all(
      watched.map(([, account]) => client.readContract({ address: meter, abi: meterAbi, functionName: "isAllowlisted", args: [account], blockNumber: block })),
    );
    if (active && listed.includes(false)) {
      bad(`Zama's compute meter (${version}) has its allowlist ON and lists ${watched.map(([name], i) => `${name}: ${listed[i]}`).join(", ")}. Starts, entries and digs revert until all are listed`);
    } else {
      ok(`Zama's compute meter (${version}): allowlist ${active ? `on, with ${watched.map(([name]) => name).join(", ")} listed` : "off"}`);
    }
  } catch {
    // A meter without these functions has no allowlist to be refused by.
    ok(`Zama's compute meter (${version}) has no allowlist functions`);
  }

  const first = huntCount > LOOK_BACK ? huntCount - LOOK_BACK + 1n : 1n;
  const ids: bigint[] = [];
  for (let id = huntCount; id >= first && id >= 1n; id--) ids.push(id);
  const hunts = await client.multicall({
    contracts: ids.flatMap((id) => [
      { address: game, abi: gameAbi, functionName: "huntOf", args: [id] } as const,
      { address: game, abi: gameAbi, functionName: "handlesOf", args: [id] } as const,
    ]),
    allowFailure: false,
    blockNumber: block,
  });
  const sealed: { huntId: bigint; what: string; handle: Hex }[] = [];
  ids.forEach((huntId, i) => {
    const [, stage, digs, , , , published] = hunts[2 * i] as readonly [Address, number, number, bigint, bigint, boolean, boolean, number];
    const [treasure, , winnings, squares, clues] = hunts[2 * i + 1] as readonly [Hex, Hex, Hex, readonly Hex[], readonly Hex[]];
    // The treasure stays sealed until the reveal is requested (stage 3).
    if (stage < 3) sealed.push({ huntId, what: "treasure", handle: treasure });
    if (published) return;
    for (let k = 0; k < digs; k++) {
      sealed.push({ huntId, what: `square of dig ${k + 1}`, handle: squares[k]! }, { huntId, what: `clue of dig ${k + 1}`, handle: clues[k]! });
    }
    // Before the first dig the winnings are a plain encryption of zero that other contracts can share; after it they are this hunt's own.
    if (digs > 0) sealed.push({ huntId, what: "winnings", handle: winnings });
  });
  const checked = sealed.filter((entry) => entry.handle !== ZERO_HANDLE);
  const answers = await client.multicall({
    contracts: checked.map((entry) => ({ address: ACL, abi: aclAbi, functionName: "isAllowedForDecryption", args: [entry.handle] }) as const),
    allowFailure: false,
    blockNumber: block,
  });
  const leaked = checked.filter((_, i) => answers[i] === true);
  for (const entry of leaked) bad(`hunt ${entry.huntId}: the ${entry.what} is marked publicly decryptable while it must still be sealed`);
  if (leaked.length === 0) ok(`${checked.length} sealed values of the newest ${ids.length} hunts: none is publicly decryptable`);

  if (island !== undefined) await watchIsland(island, block);

  const site = process.env.SITE_URL?.trim().replace(/\/$/, "");
  if (site) {
    for (const path of ["/", "/play", "/hunt", "/peek", "/docs"]) {
      try {
        const response = await fetch(`${site}${path}`, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
        if (response.status === 200) ok(`${path} answers 200`);
        else bad(`${path} answers ${response.status}`);
      } catch {
        bad(`${path} did not answer`);
      }
    }
  }
}

/** The island: open for play, no pot left waiting, and every value that must still be sealed is sealed. */
async function watchIsland(address: Address, block: bigint): Promise<void> {
  const code = await client.getCode({ address, blockNumber: block });
  if (code === undefined || code.length <= 2) {
    bad("the island has no code at its address");
    return;
  }
  const read = { address, abi: islandAbi, blockNumber: block } as const;
  const [paused, openRound, roundCount, bookCount] = await Promise.all([
    client.readContract({ ...read, functionName: "paused" }),
    client.readContract({ ...read, functionName: "openRoundId" }),
    client.readContract({ ...read, functionName: "roundCount" }),
    client.readContract({ ...read, functionName: "bookCount" }),
  ]);
  if (paused) bad("new books and new rounds are paused on the island");
  else ok("the island takes new books");
  if (openRound === 0n) bad("no round is open on the island: anyone can open one with openRound()");
  else ok(`round ${openRound} is open on the island; ${roundCount} rounds and ${bookCount} books so far`);

  const roundIds: bigint[] = [];
  for (let id = roundCount; id >= 1n && id > roundCount - LOOK_BACK; id--) roundIds.push(id);
  const bookIds: number[] = [];
  for (let id = bookCount; id >= 1 && id > bookCount - Number(LOOK_BACK); id--) bookIds.push(id);
  const [rounds, books] = await Promise.all([
    client.multicall({
      contracts: roundIds.flatMap((id) => [
        { address, abi: islandAbi, functionName: "roundOf", args: [id] } as const,
        { address, abi: islandAbi, functionName: "roundHandlesOf", args: [id] } as const,
      ]),
      allowFailure: false,
      blockNumber: block,
    }),
    client.multicall({
      contracts: bookIds.flatMap((id) => [
        { address, abi: islandAbi, functionName: "bookOf", args: [id] } as const,
        { address, abi: islandAbi, functionName: "bookHandlesOf", args: [id] } as const,
      ]),
      allowFailure: false,
      blockNumber: block,
    }),
  ]);

  const sealed: { where: string; what: string; handle: Hex }[] = [];
  roundIds.forEach((roundId, i) => {
    const [stage, , , , , , payoutPending] = rounds[2 * i] as readonly [number, Address, number, number, bigint, bigint, boolean, number];
    const [treasure] = rounds[2 * i + 1] as readonly [Hex, Hex, Hex];
    if (payoutPending) bad(`island round ${roundId}: its pot is waiting for the winner; anyone can pay it with claimPayout(${roundId})`);
    // The treasure stays sealed until the reveal is requested (stage 3). The marker and the pot are public by design.
    if (stage < 3) sealed.push({ where: `round ${roundId}`, what: "treasure", handle: treasure });
  });
  bookIds.forEach((bookId, i) => {
    const [, , digs, published] = books[2 * i] as readonly [Address, bigint, number, boolean];
    const [counted, squares, clues] = books[2 * i + 1] as readonly [Hex, readonly Hex[], readonly Hex[], readonly Hex[]];
    // Only publish opens a book, whatever the stage of its round.
    if (published) return;
    sealed.push({ where: `book ${bookId}`, what: "counted flag", handle: counted });
    for (let k = 0; k < digs; k++) {
      sealed.push({ where: `book ${bookId}`, what: `square of dig ${k + 1}`, handle: squares[k]! }, { where: `book ${bookId}`, what: `clue of dig ${k + 1}`, handle: clues[k]! });
    }
  });
  const checked = sealed.filter((entry) => entry.handle !== ZERO_HANDLE);
  const answers = await client.multicall({
    contracts: checked.map((entry) => ({ address: ACL, abi: aclAbi, functionName: "isAllowedForDecryption", args: [entry.handle] }) as const),
    allowFailure: false,
    blockNumber: block,
  });
  const leaked = checked.filter((_, i) => answers[i] === true);
  for (const entry of leaked) bad(`island ${entry.where}: the ${entry.what} is marked publicly decryptable while it must still be sealed`);
  if (leaked.length === 0) ok(`${checked.length} sealed values of the island's newest ${roundIds.length} rounds and ${bookIds.length} books: none is publicly decryptable`);
}

main().then(
  () => {
    console.log(problems.length === 0 ? "ALL GOOD" : `${problems.length} PROBLEM(S)`);
    process.exit(problems.length === 0 ? 0 : 1);
  },
  (error: unknown) => {
    console.log(`The watch could not finish: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
    process.exit(2);
  },
);
