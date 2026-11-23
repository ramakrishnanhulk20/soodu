// A daily look at the live game, read only: it sends nothing, holds no key and never asks Zama's relayer.
// It fails (exit code 1) when something a player relies on has changed:
//   - the game is paused, or its bank has little room left;
//   - Zama's compute meter has switched its allowlist on without the game or cUSDT on it, which would make
//     every start and dig revert;
//   - a value that must still be sealed is marked publicly decryptable on Zama's access list.
// Run from packages/contracts: npm run watch:live      (optional: SEPOLIA_RPC_URL, SITE_URL)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Address, type Hex, createPublicClient, getAddress, http, parseAbi } from "viem";
import { sepolia } from "viem/chains";

const SEPOLIA_CHAIN_ID = 11_155_111;
const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
/** Zama's host contracts on Sepolia, as ZamaConfig in @fhevm/solidity 0.13.4 names them. */
const ACL: Address = "0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D";
const EXECUTOR: Address = "0x92C920834Ec8941d2C77D188936E1f7A6f49c127";
/** How many of the newest hunts are checked for sealed values. */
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
  contracts: { SoloHunt: { address: string } };
};
const game = getAddress(deployment.contracts.SoloHunt.address);
const cusdt = getAddress(deployment.tokens.cusdt);
const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL?.trim() || DEFAULT_RPC_URL, { timeout: 30_000, retryCount: 3 }) });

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
    const [gameListed, tokenListed] = await Promise.all(
      [game, cusdt].map((account) => client.readContract({ address: meter, abi: meterAbi, functionName: "isAllowlisted", args: [account], blockNumber: block })),
    );
    if (active && !(gameListed && tokenListed)) {
      bad(`Zama's compute meter (${version}) has its allowlist ON and lists the game: ${gameListed}, cUSDT: ${tokenListed}. Starts and digs revert until both are listed`);
    } else {
      ok(`Zama's compute meter (${version}): allowlist ${active ? "on, with the game and cUSDT listed" : "off"}`);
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
