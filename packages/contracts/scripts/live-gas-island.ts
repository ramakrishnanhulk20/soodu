// Prints, read only, the gas every kind of island transaction used on Sepolia. Each transaction is found from
// the island's own events, starting at its deploy block in deployments/sepolia.json, then measured from its
// receipt. Sends nothing, needs no key and never asks Zama's relayer. No .env value or RPC URL is printed.
// Run from packages/contracts: npm run measure:island-gas
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { type Address, type Hex, createPublicClient, decodeEventLog, getAddress, http, isAddressEqual, parseAbi } from "viem";
import { sepolia } from "viem/chains";
import { historyFirst } from "./lib/rpc.js";

const SEPOLIA_CHAIN_ID = 11_155_111;
/** The history endpoint serves ranges up to 100,000 blocks; half of that leaves room. */
const LOG_RANGE = 50_000n;
const ENTRY_POINT: Address = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";

const env: Record<string, string> = {};
loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true, processEnv: env });
const customRpc = process.env.SEPOLIA_RPC_URL?.trim() || env.SEPOLIA_RPC_URL?.trim() || undefined;
const chain = createPublicClient({ chain: sepolia, transport: customRpc ? http(customRpc) : historyFirst() });

const islandAbi = parseAbi([
  "event RoundOpened(uint256 indexed roundId, bytes32 pot)",
  "event BookBought(uint256 indexed roundId, uint32 indexed bookId, address indexed player, bytes32 pot)",
  "event Dug(uint256 indexed roundId, uint32 indexed bookId, uint8 digIndex, bytes32 clue, bytes32 marker)",
  "event RoundWon(uint256 indexed roundId, uint32 indexed winningBook, address indexed winner, bool payoutDeferred)",
  "event PayoutClaimed(uint256 indexed roundId)",
  "event RevealRequested(uint256 indexed roundId, bytes32 treasure)",
  "event TreasureRevealed(uint256 indexed roundId, uint8 square)",
  "event BookPublished(uint32 indexed bookId)",
  "event Sponsored(uint256 indexed roundId, address indexed sponsor, uint256 amount, bytes32 pot)",
  "function bookOf(uint32 bookId) view returns (address player, uint256 roundId, uint8 digs, bool published)",
]);

function stop(reason: string): never {
  console.log(`measure:island-gas stopped: ${reason}`);
  process.exit(1);
}

const record = JSON.parse(readFileSync(fileURLToPath(new URL("../deployments/sepolia.json", import.meta.url)), "utf8")) as {
  chainId?: number;
  contracts?: { SharedIsland?: { address?: string; block?: number; txHash?: Hex } };
};
if (record.chainId !== SEPOLIA_CHAIN_ID) stop("deployments/sepolia.json is not a Sepolia record");
const deployed = record.contracts?.SharedIsland;
if (deployed?.address === undefined || deployed.block === undefined || deployed.txHash === undefined) stop("deployments/sepolia.json has no SharedIsland");
const island = getAddress(deployed.address);

if ((await chain.getChainId()) !== SEPOLIA_CHAIN_ID) stop("the endpoint is not Sepolia");
const head = await chain.getBlockNumber();
console.log(`Sepolia, head block ${head}`);
console.log(`SharedIsland ${island}, deployed in block ${deployed.block}\n`);

type Seen = { names: Set<string>; detail: string[] };
const byTx = new Map<Hex, Seen>();
for (let from = BigInt(deployed.block); from <= head; from += LOG_RANGE) {
  const to = from + LOG_RANGE - 1n < head ? from + LOG_RANGE - 1n : head;
  for (const log of await chain.getLogs({ address: island, fromBlock: from, toBlock: to })) {
    let decoded: { eventName: string; args: Record<string, unknown> };
    try {
      decoded = decodeEventLog({ abi: islandAbi, data: log.data, topics: log.topics }) as unknown as typeof decoded;
    } catch {
      // Ownership and pause events: not a player action.
      continue;
    }
    const seen = byTx.get(log.transactionHash) ?? { names: new Set<string>(), detail: [] };
    seen.names.add(decoded.eventName);
    const a = decoded.args;
    if (decoded.eventName === "BookBought") seen.detail.push(`round ${a.roundId}, book ${a.bookId}`);
    if (decoded.eventName === "Dug") seen.detail.push(`book ${a.bookId}, dig ${Number(a.digIndex) + 1}`);
    if (decoded.eventName === "RoundWon") seen.detail.push(`round ${a.roundId}, book ${a.winningBook}${a.payoutDeferred === true ? ", payout deferred" : ""}`);
    if (decoded.eventName === "RoundOpened") seen.detail.push(`opens round ${a.roundId}`);
    if (decoded.eventName === "BookPublished") seen.detail.push(`book ${a.bookId}`);
    if (decoded.eventName === "Sponsored") seen.detail.push(`round ${a.roundId}, ${a.amount} base units`);
    if (decoded.eventName === "PayoutClaimed" || decoded.eventName === "RevealRequested" || decoded.eventName === "TreasureRevealed") {
      seen.detail.push(`round ${a.roundId}`);
    }
    byTx.set(log.transactionHash, seen);
  }
}

/** One name per transaction, by the event only that action emits. A settle also emits RoundOpened. */
function actionOf(names: Set<string>): string {
  if (names.has("RoundWon")) return names.has("RoundOpened") ? "settle, opening the next round" : "settle, no next round";
  if (names.has("BookBought")) return "entry (cUSDT transfer and call)";
  if (names.has("Dug")) return "dig";
  if (names.has("PayoutClaimed")) return "claimPayout";
  if (names.has("RevealRequested")) return "requestReveal";
  if (names.has("TreasureRevealed")) return "confirmReveal";
  if (names.has("BookPublished")) return "publish";
  if (names.has("Sponsored")) return "sponsor";
  if (names.has("RoundOpened")) return "openRound";
  return "other";
}

type Row = { action: string; hash: Hex; block: bigint; gasUsed: bigint; gasLimit: bigint; price: bigint; via: string; detail: string };
const rows: Row[] = await Promise.all(
  [...byTx.entries()].map(async ([hash, seen]) => {
    const [receipt, tx] = await Promise.all([chain.getTransactionReceipt({ hash }), chain.getTransaction({ hash })]);
    if (receipt.status !== "success") stop(`transaction ${hash} emitted island events and did not succeed`);
    let action = actionOf(seen.names);
    if (action === "publish") {
      const bookId = Number(seen.detail[0]!.replace("book ", ""));
      const [, , digs] = await chain.readContract({ address: island, abi: islandAbi, functionName: "bookOf", args: [bookId] });
      action = `publish, ${digs} dig${digs === 1 ? "" : "s"}`;
    }
    const via = tx.to !== null && isAddressEqual(tx.to, ENTRY_POINT) ? "bundle" : "plain wallet";
    return { action, hash, block: receipt.blockNumber, gasUsed: receipt.gasUsed, gasLimit: tx.gas, price: receipt.effectiveGasPrice, via, detail: seen.detail.join("; ") };
  }),
);
rows.sort((a, b) => (a.block === b.block ? a.hash.localeCompare(b.hash) : Number(a.block - b.block)));

const deployReceipt = await chain.getTransactionReceipt({ hash: deployed.txHash });
console.log(`deploy SharedIsland: ${deployReceipt.gasUsed} gas at ${deployReceipt.effectiveGasPrice} wei, ${deployed.txHash}\n`);

const range = (values: bigint[]): string => {
  const low = values.reduce((m, v) => (v < m ? v : m));
  const high = values.reduce((m, v) => (v > m ? v : m));
  return low === high ? `${low}` : `${low} to ${high}`;
};

console.log("By action (gas used; gas limit the sender set; price paid in wei):");
const actions = [...new Set(rows.map((row) => `${row.action} | ${row.via}`))].sort();
for (const key of actions) {
  const group = rows.filter((row) => `${row.action} | ${row.via}` === key);
  console.log(`  ${key}: ${group.length} sent; used ${range(group.map((r) => r.gasUsed))}; limit ${range(group.map((r) => r.gasLimit))}; price ${range(group.map((r) => r.price))}`);
}

console.log("\nEvery transaction, oldest first:");
for (const row of rows) {
  console.log(`  block ${row.block} ${row.action} [${row.detail}] used ${row.gasUsed} of ${row.gasLimit} ${row.hash}`);
}

const total = rows.reduce((sum, row) => sum + row.gasUsed, 0n);
console.log(`\n${rows.length} island transactions, ${total} gas in all, not counting the deploy.`);
console.log("What this does not show: compute (npm run measure:island), and the gas a settle needs as a limit, which is");
console.log("higher than what it uses (test_settleGasBoundaryWithARealProof in packages/contracts-forge).");
