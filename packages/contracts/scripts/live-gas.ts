// Prints, read only, every Sepolia gas number in docs/compute-costs.md and the compute limits of Zama's live
// meter. Each transaction is found on chain from the addresses in deployments/sepolia.json and the events the
// game and the Outfitter emit, then measured from its receipt. Sends nothing and needs no key. No .env value
// or RPC URL is printed. Run from packages/contracts: npm run measure:gas
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  decodeEventLog,
  decodeFunctionData,
  formatEther,
  getAddress,
  http,
  isAddress,
  isAddressEqual,
  parseAbi,
  parseAbiItem,
  toHex,
  zeroAddress,
} from "viem";
import { sepolia } from "viem/chains";

const SEPOLIA_CHAIN_ID = 11_155_111;
const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
// publicnode keeps state for only about the last 128 blocks. The reads at past blocks below go to this keyless
// public endpoint, which keeps old state, unless SEPOLIA_RPC_URL is set: then that endpoint serves everything.
const OLD_STATE_RPC_URL = "https://sepolia.gateway.tenderly.co";

// The hunts and the block the page describes: hunt 2 was played from a plain wallet by npm run prove-it and
// prove-reveal, hunt 1 from a Privy smart wallet whose gas Privy paid, and the limits were read at this block.
const PLAIN_HUNT = 2n;
const PRIVY_HUNT = 1n;
const PAGE_BLOCK = 12_145_342n;

// @fhevm/solidity's Impl.sol keeps a contract's Zama addresses from this slot on: the ACL, then the executor.
const ZAMA_CONFIG_SLOT = 0x9e7b61f58c47dc699ac88507c4f5bb9f121c03808c5676a8078fe583e4649700n;
// ERC-4337 EntryPoint v0.7, which Privy's bundles call.
const ENTRY_POINT = getAddress("0x0000000071727De22E5E9d8BAF0edAc6f37da032");

const env: Record<string, string> = {};
loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true, processEnv: env });
const customRpc = process.env.SEPOLIA_RPC_URL?.trim() || env.SEPOLIA_RPC_URL?.trim() || undefined;

const chain = createPublicClient({ chain: sepolia, transport: http(customRpc ?? DEFAULT_RPC_URL) });
const oldState = customRpc ? chain : createPublicClient({ chain: sepolia, transport: http(OLD_STATE_RPC_URL) });

const gameAbi = parseAbi([
  "function huntOf(uint256 huntId) view returns (address player, uint8 stage, uint8 digs, uint64 startBlock, uint64 finishBlock, bool payoutPending, bool published, uint8 clearTreasure)",
]);
const meterAbi = parseAbi([
  "function getHCULimitAddress() view returns (address)",
  "function getMaxHCUPerTx() view returns (uint48)",
  "function getMaxHCUDepthPerTx() view returns (uint48)",
  "function getGlobalHCUCapPerBlock() view returns (uint48)",
  "function getVersion() pure returns (string)",
]);
const handleOpsAbi = parseAbi([
  "function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)",
]);
const userOperationEvent = parseAbiItem(
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
);
const events = {
  huntStarted: parseAbiItem("event HuntStarted(uint256 indexed huntId, address indexed player)"),
  dug: parseAbiItem("event Dug(uint256 indexed huntId, uint8 digIndex, bytes32 clue)"),
  huntFinished: parseAbiItem("event HuntFinished(uint256 indexed huntId, address indexed player, bool payoutDeferred)"),
  revealRequested: parseAbiItem("event RevealRequested(uint256 indexed huntId, bytes32 treasure)"),
  treasureRevealed: parseAbiItem("event TreasureRevealed(uint256 indexed huntId, uint8 square)"),
  huntPublished: parseAbiItem("event HuntPublished(uint256 indexed huntId)"),
  outfitted: parseAbiItem("event Outfitted(address indexed player)"),
  bankFunded: parseAbiItem("event BankFunded(address indexed funder)"),
};

type Step = { step: string; hash: Hex };
type Totals = { count: number; gas: bigint; wei: bigint };

let failures = 0;

function stop(message: string): never {
  console.log(message);
  process.exit(1);
}

/** Error text safe to print: a viem message can carry the RPC URL, which may hold an API key. */
function describe(error: unknown): string {
  const e = error as { shortMessage?: string; message?: string };
  const text = (e?.shortMessage ?? e?.message ?? String(error)).split("\n")[0]!;
  return (customRpc ? text.split(customRpc).join("<rpc>") : text).slice(0, 200);
}

const n = (value: bigint | number) => value.toLocaleString("en-US");

function readDeployment() {
  const raw = JSON.parse(readFileSync(new URL("../deployments/sepolia.json", import.meta.url), "utf8")) as {
    chainId?: unknown;
    deployer?: unknown;
    contracts?: Record<string, { address?: unknown; txHash?: unknown; block?: unknown } | undefined>;
    bank?: { fundBankCalls?: unknown };
  };
  const contract = (name: string) => {
    const c = raw.contracts?.[name];
    if (typeof c?.address !== "string" || !isAddress(c.address)) stop(`deployments/sepolia.json: no address for ${name}`);
    if (typeof c.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(c.txHash)) stop(`deployments/sepolia.json: no txHash for ${name}`);
    if (typeof c.block !== "number" || !Number.isSafeInteger(c.block)) stop(`deployments/sepolia.json: no block for ${name}`);
    return { address: getAddress(c.address), txHash: c.txHash as Hex, block: BigInt(c.block) };
  };
  if (raw.chainId !== SEPOLIA_CHAIN_ID) stop("deployments/sepolia.json is not a Sepolia deployment");
  if (typeof raw.deployer !== "string" || !isAddress(raw.deployer)) stop("deployments/sepolia.json: no deployer");
  const bankCalls = raw.bank?.fundBankCalls;
  if (typeof bankCalls !== "number" || !Number.isSafeInteger(bankCalls) || bankCalls < 1) stop("deployments/sepolia.json: no bank.fundBankCalls");
  return { deployer: getAddress(raw.deployer), game: contract("SoloHunt"), outfitter: contract("Outfitter"), bankCalls };
}

/** Public endpoints refuse a wide log range (publicnode stops at 50,000 blocks), so logs are read in windows. */
const LOG_RANGE = 5_000n;
const LOG_READS_AT_ONCE = 6;

/** The transactions that emitted `event` from `address` with these indexed arguments, in chain order. */
async function emitted(address: Address, event: AbiEvent, args: Record<string, unknown>, fromBlock: bigint) {
  const head = await chain.getBlockNumber();
  const windows: [bigint, bigint][] = [];
  for (let start = fromBlock; start <= head; start += LOG_RANGE) {
    windows.push([start, start + LOG_RANGE - 1n < head ? start + LOG_RANGE - 1n : head]);
  }
  const logs: Awaited<ReturnType<PublicClient["getLogs"]>> = [];
  for (let i = 0; i < windows.length; i += LOG_READS_AT_ONCE) {
    const parts = await Promise.all(
      windows
        .slice(i, i + LOG_READS_AT_ONCE)
        .map(([from, to]) => chain.getLogs({ address, event, args, fromBlock: from, toBlock: to } as Parameters<PublicClient["getLogs"]>[0])),
    );
    for (const part of parts) logs.push(...part);
  }
  return logs.map((log) => ({ hash: log.transactionHash as Hex, block: log.blockNumber as bigint, data: log.data, topics: log.topics }));
}

async function exactlyOne(label: string, address: Address, event: AbiEvent, args: Record<string, unknown>, fromBlock: bigint) {
  const found = await emitted(address, event, args, fromBlock);
  if (found.length !== 1) stop(`${label}: expected one ${event.name} log, found ${found.length}`);
  return found[0]!.hash;
}

async function huntSteps(game: Address, outfitter: Address, huntId: bigint, fromBlock: bigint): Promise<{ player: Address; steps: Step[] }> {
  const [player, , digs, startBlock] = await chain.readContract({ address: game, abi: gameAbi, functionName: "huntOf", args: [huntId] });
  const outfits = (await emitted(outfitter, events.outfitted, { player }, fromBlock)).filter((log) => log.block <= startBlock);
  if (outfits.length === 0) stop(`hunt ${huntId}: no Outfitted log for ${player} before the start`);
  const dugLogs = await emitted(game, events.dug, { huntId }, fromBlock);
  if (dugLogs.length !== digs) stop(`hunt ${huntId}: ${digs} digs but ${dugLogs.length} Dug logs`);
  const dugSteps = dugLogs
    .map((log) => ({ hash: log.hash, index: decodeEventLog({ abi: [events.dug], data: log.data, topics: log.topics as [Hex, ...Hex[]] }).args.digIndex }))
    .sort((a, b) => a.index - b.index)
    .map(({ hash, index }) => ({ step: `dig ${index + 1}`, hash }));
  return {
    player,
    steps: [
      { step: "outfit", hash: outfits.at(-1)!.hash },
      { step: "start", hash: await exactlyOne(`hunt ${huntId}`, game, events.huntStarted, { huntId }, fromBlock) },
      ...dugSteps,
      { step: "finish", hash: await exactlyOne(`hunt ${huntId}`, game, events.huntFinished, { huntId }, fromBlock) },
    ],
  };
}

/** The user operation's call gas limit and what the EntryPoint charged for it, for `sender`'s operation. */
async function userOperation(hash: Hex, sender: Address) {
  const [tx, receipt] = await Promise.all([chain.getTransaction({ hash }), chain.getTransactionReceipt({ hash })]);
  if (tx.to === null || !isAddressEqual(tx.to, ENTRY_POINT)) stop(`${hash} is not a call to EntryPoint v0.7`);
  const { args } = decodeFunctionData({ abi: handleOpsAbi, data: tx.input });
  const op = args[0].find((o) => isAddressEqual(o.sender, sender));
  if (op === undefined) stop(`${hash} carries no operation from ${sender}`);
  const callGasLimit = BigInt(op.accountGasLimits) & ((1n << 128n) - 1n);
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, ENTRY_POINT)) continue;
    try {
      const event = decodeEventLog({ abi: [userOperationEvent], data: log.data, topics: log.topics });
      if (isAddressEqual(event.args.sender, sender)) return { callGasLimit, charged: event.args.actualGasCost, paymaster: event.args.paymaster };
    } catch {
      // Other EntryPoint events share the address; only UserOperationEvent is read.
    }
  }
  stop(`${hash} has no UserOperationEvent for ${sender}`);
}

async function measure(title: string, steps: Step[], extra?: (step: Step) => Promise<string>): Promise<Totals> {
  console.log(title);
  let gas = 0n;
  let wei = 0n;
  for (const s of steps) {
    const [receipt, tx] = await Promise.all([chain.getTransactionReceipt({ hash: s.hash }), chain.getTransaction({ hash: s.hash })]);
    const cost = receipt.gasUsed * receipt.effectiveGasPrice;
    if (receipt.status !== "success") failures++;
    gas += receipt.gasUsed;
    wei += cost;
    const more = extra ? `  ${await extra(s)}` : "";
    console.log(
      `  ${s.step.padEnd(17)} ${receipt.status.padEnd(8)} block ${receipt.blockNumber}  gas limit ${n(tx.gas).padStart(10)}  gas used ${n(receipt.gasUsed).padStart(10)}  price ${n(receipt.effectiveGasPrice)} wei  cost ${n(cost)} wei${more}  ${s.hash}`,
    );
  }
  console.log(`  total: ${steps.length} transactions, ${n(gas)} gas, ${n(wei)} wei (${formatEther(wei)} ETH)\n`);
  return { count: steps.length, gas, wei };
}

/** A read that some endpoints cannot serve, such as state at a past block. A refusal is printed and fails the run. */
async function readOrReport<T>(label: string, read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    failures++;
    console.log(`  ${label}: not served by this endpoint, which may keep no old state (${describe(error)})`);
    return undefined;
  }
}

const deployment = readDeployment();
for (const client of new Set([chain, oldState])) {
  const id = await client.getChainId().catch((error: unknown) => stop(`could not reach Sepolia: ${describe(error)}`));
  if (id !== SEPOLIA_CHAIN_ID) stop(`chain ${id} is not Sepolia`);
}
const head = await chain.getBlockNumber();
console.log(`Sepolia, head block ${head}`);
console.log(customRpc ? "endpoint: SEPOLIA_RPC_URL from the environment or .env, for every read" : `endpoint: ${DEFAULT_RPC_URL}; reads at past blocks: ${OLD_STATE_RPC_URL}`);
console.log(`deployment record: SoloHunt ${deployment.game.address}, Outfitter ${deployment.outfitter.address}\n`);

const executorWord = await chain.getStorageAt({ address: deployment.game.address, slot: toHex(ZAMA_CONFIG_SLOT + 1n, { size: 32 }) });
if (executorWord === undefined) stop("could not read the game's Zama settings");
const executor = getAddress(`0x${executorWord.slice(-40)}`);
const meter = await chain.readContract({ address: executor, abi: meterAbi, functionName: "getHCULimitAddress" });
const version = await chain.readContract({ address: meter, abi: meterAbi, functionName: "getVersion" });
console.log(`compute meter: the game's executor ${executor} names HCULimit ${meter} (${version})`);
for (const [label, client, blockNumber] of [
  [`block ${PAGE_BLOCK}, the block the page cites`, oldState, PAGE_BLOCK],
  [`block ${head}, the head`, chain, head],
] as const) {
  const limits = await readOrReport(label, () =>
    Promise.all(
      (["getMaxHCUPerTx", "getMaxHCUDepthPerTx", "getGlobalHCUCapPerBlock"] as const).map((functionName) =>
        client.readContract({ address: meter, abi: meterAbi, functionName, blockNumber }),
      ),
    ),
  );
  if (limits) console.log(`  ${label}: getMaxHCUPerTx ${n(limits[0]!)}, getMaxHCUDepthPerTx ${n(limits[1]!)}, getGlobalHCUCapPerBlock ${n(limits[2]!)}`);
}
console.log("");

const from = deployment.game.block;
const plain = await huntSteps(deployment.game.address, deployment.outfitter.address, PLAIN_HUNT, from);
const privy = await huntSteps(deployment.game.address, deployment.outfitter.address, PRIVY_HUNT, from);
const revealSteps: Step[] = [
  { step: "requestReveal", hash: await exactlyOne(`hunt ${PLAIN_HUNT}`, deployment.game.address, events.revealRequested, { huntId: PLAIN_HUNT }, from) },
  { step: "confirmReveal", hash: await exactlyOne(`hunt ${PLAIN_HUNT}`, deployment.game.address, events.treasureRevealed, { huntId: PLAIN_HUNT }, from) },
  { step: "publish", hash: await exactlyOne(`hunt ${PLAIN_HUNT}`, deployment.game.address, events.huntPublished, { huntId: PLAIN_HUNT }, from) },
];
const banks = await emitted(deployment.outfitter.address, events.bankFunded, { funder: deployment.deployer }, deployment.outfitter.block);
if (banks.length < deployment.bankCalls) stop(`expected ${deployment.bankCalls} BankFunded logs from the deployer, found ${banks.length}`);
const deploySteps: Step[] = [
  { step: "deploy SoloHunt", hash: deployment.game.txHash },
  { step: "deploy Outfitter", hash: deployment.outfitter.txHash },
  ...banks.slice(0, deployment.bankCalls).map((log, i) => ({ step: `fundBank ${i + 1}`, hash: log.hash })),
];

const hunt = await measure(`hunt ${PLAIN_HUNT}, plain wallet ${plain.player} (npm run prove-it)`, plain.steps);
const reveal = await measure(`hunt ${PLAIN_HUNT}, reveal and publish (npm run prove-reveal)`, revealSteps);
const bundles = await measure(`hunt ${PRIVY_HUNT}, Privy smart wallet ${privy.player}, sponsored bundles`, privy.steps, async (s) => {
  const op = await userOperation(s.hash, privy.player);
  const payer = isAddressEqual(op.paymaster, zeroAddress) ? "the wallet" : `paymaster ${op.paymaster}`;
  return `call limit ${n(op.callGasLimit)}  EntryPoint charged ${payer} ${n(op.charged)} wei`;
});
const firstBundle = await chain.getTransactionReceipt({ hash: privy.steps[0]!.hash });
const lastBundle = await chain.getTransactionReceipt({ hash: privy.steps.at(-1)!.hash });
for (const [label, blockNumber] of [
  [`before the first bundle, block ${firstBundle.blockNumber - 1n}`, firstBundle.blockNumber - 1n],
  [`after the last bundle, block ${lastBundle.blockNumber}`, lastBundle.blockNumber],
] as const) {
  const balance = await readOrReport(`wallet balance ${label}`, () => oldState.getBalance({ address: privy.player, blockNumber }));
  if (balance !== undefined) console.log(`  wallet balance ${label}: ${formatEther(balance)} ETH`);
}
console.log("");
const deploy = await measure("deploy (npm run deploy:sepolia) and the deployer's bank deposits", deploySteps);

const average = (t: Totals) => (Number(t.wei) / Number(t.gas)).toFixed(2);
console.log(`whole hunt (outfit, start, 6 digs, finish): ${hunt.count} transactions, ${n(hunt.gas)} gas, ${n(hunt.wei)} wei (${formatEther(hunt.wei)} ETH), average ${average(hunt)} wei per gas`);
console.log(`reveal and publish: ${reveal.count} transactions, ${n(reveal.gas)} gas, ${n(reveal.wei)} wei`);
console.log(`with reveal and publish: ${hunt.count + reveal.count} transactions, ${n(hunt.gas + reveal.gas)} gas, ${n(hunt.wei + reveal.wei)} wei`);
console.log(
  `Privy bundles: ${bundles.count} transactions, ${n(bundles.gas)} gas (${((100 * Number(bundles.gas - hunt.gas)) / Number(hunt.gas)).toFixed(2)}% more than the plain wallet), ${n(bundles.wei)} wei (${formatEther(bundles.wei)} ETH)`,
);
console.log(`deploy and deposits: ${deploy.count} transactions, ${n(deploy.gas)} gas, ${n(deploy.wei)} wei`);
if (failures > 0) stop(`\n${failures} read(s) or receipt(s) failed; the numbers above are incomplete`);
