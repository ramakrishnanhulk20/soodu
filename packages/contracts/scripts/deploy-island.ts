// Puts the shared island live on Sepolia in one repeatable run: SharedIsland deployed by the same deployer
// as SoloHunt, a check of the code on chain against this build, the first round opened, and the result added
// to the public record in deployments/sepolia.json. A second run finds the recorded contract and sends
// nothing. Run: npm run deploy:island
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
  createPublicClient,
  createWalletClient,
  encodeDeployData,
  formatEther,
  getAddress,
  getContractAddress,
  http,
  isAddress,
  isAddressEqual,
  parseAbi,
  parseEther,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const SEPOLIA_CHAIN_ID = 11_155_111;
const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
const REVEAL_DELAY = 96n;
const MIN_BALANCE = parseEther("0.001");
// EIP-7825's per-transaction cap. Sepolia accepted larger transactions in November 2026, so crossing it is
// reported, not refused.
const TX_GAS_CAP = 16_777_216n;
const MAX_DEPLOY_GAS = 30_000_000n;
const CONFIRMATIONS = 2;
const RECEIPT_TIMEOUT_MS = 300_000;
const READ_ATTEMPTS = 10;
const READ_RETRY_MS = 2_000;
const EXPECTED_BUILD = { solc: "0.8.27", optimizerRuns: 800, evmVersion: "cancun", bytecodeHash: "none" } as const;
const NOT_CHECKED = "not checked: run npm run verify:sepolia";
const NAME = "SharedIsland";

// Parsed into a private object: only the keys below are read, and none of their values is ever printed.
const env: Record<string, string> = {};
loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true, processEnv: env });
const rpcUrl = env.SEPOLIA_RPC_URL?.trim() || DEFAULT_RPC_URL;
const recordPath = fileURLToPath(new URL("../deployments/sepolia.json", import.meta.url));

type ImmutableRefs = Record<string, { start: number; length: number }[]>;
type Artifact = {
  abi: Abi;
  bytecode: Hex;
  deployedBytecode: Hex;
  immutableReferences?: ImmutableRefs;
  deployedLinkReferences?: Record<string, unknown>;
  buildInfoId: string;
};
type ContractRecord = { address: Address; txHash: Hex; block: number; gasUsed: string; constructorArgs: string[] };
type Compiler = { solc: string; optimizerRuns: number; evmVersion: string; bytecodeHash: string };
type Deployment = {
  chainId: number;
  deployer: Address;
  tokens: { cusdt: Address; usdt: Address };
  contracts: Record<string, ContractRecord | undefined>;
  compiler: Compiler;
  island?: { deployedAt: string; firstRoundTx: Hex; firstRoundBlock: number };
  verification: Record<string, Record<string, string>>;
};
type Row = { step: string; hash: string; gas: string; seconds: string };
const rows: Row[] = [];

function stop(message: string, code = 1): never {
  console.log(message);
  process.exit(code);
}

/** Error text safe to print: viem messages can carry the RPC URL, which may hold an API key. */
function describe(error: unknown): string {
  const e = error as { constructor?: { name?: string }; code?: unknown; shortMessage?: string; message?: string };
  const text = (e?.shortMessage ?? e?.message ?? String(error)).split("\n")[0].split(rpcUrl).join("<rpc>");
  return `${e?.constructor?.name ?? typeof error} (code ${String(e?.code ?? "none")}): ${text.slice(0, 200)}`;
}

function seconds(since: number): string {
  return ((Date.now() - since) / 1000).toFixed(1);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A load-balanced RPC can answer from a node a block or two behind, which has no state yet for a fresh block. */
async function settled<T>(label: string, read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === READ_ATTEMPTS) throw new Error(`${label}: ${describe(error)}`);
      await sleep(READ_RETRY_MS);
    }
  }
}

function loadArtifact(): Artifact {
  const path = fileURLToPath(new URL(`../artifacts/contracts/${NAME}.sol/${NAME}.json`, import.meta.url));
  if (!existsSync(path)) stop(`No ${NAME} build found. Run npm run deploy:island, which builds first.`);
  const artifact = JSON.parse(readFileSync(path, "utf8")) as Artifact;
  if (Object.keys(artifact.deployedLinkReferences ?? {}).length > 0) stop(`${NAME} needs linked libraries; this script does not link.`);
  return artifact;
}

/** The settings the artifact was really built with, read from its build info rather than assumed. */
function compilerOf(artifact: Artifact): Compiler {
  const path = fileURLToPath(new URL(`../artifacts/build-info/${artifact.buildInfoId}.json`, import.meta.url));
  const info = JSON.parse(readFileSync(path, "utf8")) as {
    solcVersion: string;
    input: { settings: { optimizer?: { enabled?: boolean; runs?: number }; evmVersion?: string; metadata?: { bytecodeHash?: string } } };
  };
  const { optimizer, evmVersion, metadata } = info.input.settings;
  return {
    solc: info.solcVersion,
    optimizerRuns: optimizer?.enabled ? (optimizer.runs ?? 200) : 0,
    evmVersion: evmVersion ?? "compiler default",
    bytecodeHash: metadata?.bytecodeHash ?? "ipfs",
  };
}

function sameBuild(a: Compiler, b: Compiler): boolean {
  return a.solc === b.solc && a.optimizerRuns === b.optimizerRuns && a.evmVersion === b.evmVersion && a.bytecodeHash === b.bytecodeHash;
}

/** Zeroes the immutable slots, which hold the constructor's values on chain and zeros in the artifact. */
function masked(code: string, refs: ImmutableRefs = {}): string {
  const chars = code.split("");
  for (const ranges of Object.values(refs)) {
    for (const { start, length } of ranges) chars.fill("0", start * 2, (start + length) * 2);
  }
  return chars.join("");
}

function sameCode(onChain: Hex | undefined, artifact: Artifact): boolean {
  if (!onChain || onChain === "0x") return false;
  const live = onChain.slice(2).toLowerCase();
  const built = artifact.deployedBytecode.slice(2).toLowerCase();
  return live.length === built.length && masked(live, artifact.immutableReferences) === masked(built, artifact.immutableReferences);
}

function save(record: Deployment): void {
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
}

async function main(): Promise<void> {
  const artifact = loadArtifact();
  const compiler = compilerOf(artifact);
  if (!sameBuild(compiler, EXPECTED_BUILD)) {
    stop(`${NAME} was built with ${JSON.stringify(compiler)}, not ${JSON.stringify(EXPECTED_BUILD)}. Run npm run deploy:island, which builds with the default profile.`);
  }

  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
  const chainId = await publicClient.getChainId();
  if (chainId !== SEPOLIA_CHAIN_ID) stop(`Connected to chain ${chainId}, not Sepolia (${SEPOLIA_CHAIN_ID}). Nothing was sent.`);

  const rawKey = env.DEPLOYER_PRIVATE_KEY?.trim() ?? "";
  const key = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) stop("DEPLOYER_PRIVATE_KEY in the root .env is missing or is not a 32-byte hex key.");
  const account = privateKeyToAccount(key);
  const deployer = account.address;

  if (!existsSync(recordPath)) stop("No deployments/sepolia.json. The island is added to the solo hunt's record: run npm run deploy:sepolia first. Nothing was sent.");
  const record = JSON.parse(readFileSync(recordPath, "utf8")) as Deployment;
  if (record.chainId !== SEPOLIA_CHAIN_ID) stop("deployments/sepolia.json is not a Sepolia record. Nothing was sent.");
  if (!isAddress(record.deployer) || !isAddressEqual(record.deployer, deployer)) {
    stop("deployments/sepolia.json was made by another deployer. Nothing was sent.");
  }
  if (!sameBuild(record.compiler, compiler)) stop("deployments/sepolia.json records a different build than artifacts/. Nothing was sent.");
  const cusdt = getAddress(record.tokens.cusdt);
  const usdt = getAddress(record.tokens.usdt);

  const balance = await publicClient.getBalance({ address: deployer });
  console.log(`Deployer ${deployer} holds ${formatEther(balance)} Sepolia ETH.`);
  if (balance <= MIN_BALANCE) stop(`${deployer} needs more than ${formatEther(MIN_BALANCE)} Sepolia ETH. Nothing was sent.`);

  const tokenAbi = parseAbi([
    "function underlying() view returns (address)",
    "function rate() view returns (uint256)",
    "function decimals() view returns (uint8)",
  ]);
  const [underlying, rate, cusdtDecimals, usdtDecimals] = await Promise.all([
    publicClient.readContract({ address: cusdt, abi: tokenAbi, functionName: "underlying" }),
    publicClient.readContract({ address: cusdt, abi: tokenAbi, functionName: "rate" }),
    publicClient.readContract({ address: cusdt, abi: tokenAbi, functionName: "decimals" }),
    publicClient.readContract({ address: usdt, abi: tokenAbi, functionName: "decimals" }),
  ]);
  if (!isAddressEqual(underlying, usdt)) stop(`cUSDT wraps ${underlying}, not mock USDT ${usdt}. Nothing was sent.`);
  if (cusdtDecimals !== 6 || usdtDecimals !== 6) stop(`Token decimals are cUSDT ${cusdtDecimals}, USDT ${usdtDecimals}, not 6 and 6. Nothing was sent.`);
  if (rate !== 1n) stop(`cUSDT's wrap rate is ${rate}, not 1. Nothing was sent.`);
  console.log("Tokens: the recorded cUSDT wraps the recorded mock USDT, both have 6 decimals, wrap rate 1.");

  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) });
  // One local nonce counter: a load-balanced RPC can briefly report a stale count right after a receipt.
  let nonce = await publicClient.getTransactionCount({ address: deployer, blockTag: "pending" });

  async function mined(step: string, send: () => Promise<Hex>, confirmations = 1): Promise<TransactionReceipt> {
    const startedAt = Date.now();
    const hash = await send();
    nonce++;
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2_000 });
    rows.push({ step, hash, gas: receipt.gasUsed.toString(), seconds: seconds(startedAt) });
    if (receipt.status !== "success") throw new Error(`${step} was mined but reverted (transaction ${hash})`);
    return receipt;
  }

  const args = [cusdt, usdt, REVEAL_DELAY, deployer] as const;
  const constructorArgs = args.map(String);
  let found = record.contracts[NAME];
  let island: Address;

  if (found && found.block > 0) {
    if (found.constructorArgs.join().toLowerCase() !== constructorArgs.join().toLowerCase()) {
      stop(`deployments/sepolia.json lists other constructor arguments for ${NAME}. Nothing was sent.`);
    }
    const code = await publicClient.getCode({ address: found.address });
    if (!sameCode(code, artifact)) {
      stop(`${NAME} at ${found.address} is missing or differs from this build. Remove ${NAME} from deployments/sepolia.json to deploy a fresh copy.`);
    }
    console.log(`${NAME} found at ${found.address}, code matches this build. Not sent again.`);
    rows.push({ step: `${NAME} (found, not sent)`, hash: found.txHash, gas: found.gasUsed, seconds: "0.0" });
    island = found.address;
  } else {
    let receipt: TransactionReceipt;
    if (found) {
      // A run that stopped after broadcasting: finish that transaction rather than send a second copy.
      const startedAt = Date.now();
      try {
        receipt = await publicClient.waitForTransactionReceipt({ hash: found.txHash, confirmations: CONFIRMATIONS, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2_000 });
      } catch (error) {
        throw new Error(`the earlier ${NAME} deploy ${found.txHash} has no receipt (${describe(error)}). If it was dropped, remove ${NAME} from deployments/sepolia.json and run again.`);
      }
      rows.push({ step: `${NAME} (earlier broadcast)`, hash: found.txHash, gas: receipt.gasUsed.toString(), seconds: seconds(startedAt) });
      if (receipt.status !== "success") throw new Error(`the earlier ${NAME} deploy ${found.txHash} reverted`);
    } else {
      const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args });
      const estimate = await publicClient.estimateGas({ account: deployer, data });
      console.log(`${NAME} deploy estimate ${estimate.toLocaleString("en-US")} gas, ${estimate > TX_GAS_CAP ? "above" : "within"} 2^24 (16,777,216).`);
      if (estimate > MAX_DEPLOY_GAS) stop(`${NAME} deploy estimate is above ${MAX_DEPLOY_GAS.toLocaleString("en-US")} gas. Nothing was sent.`);
      const fees = await publicClient.estimateFeesPerGas();
      console.log(`Fee cap ${fees.maxFeePerGas} wei per gas: the deploy costs at most ${formatEther(((estimate * 11n) / 10n) * fees.maxFeePerGas)} ETH.`);
      const address = getContractAddress({ from: deployer, nonce: BigInt(nonce) });
      receipt = await mined(
        `deploy ${NAME}`,
        async () => {
          const hash = await walletClient.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args, account, nonce, gas: (estimate * 11n) / 10n });
          record.contracts[NAME] = { address, txHash: hash, block: 0, gasUsed: "0", constructorArgs };
          save(record);
          return hash;
        },
        CONFIRMATIONS,
      );
    }
    if (!receipt.contractAddress) throw new Error(`the ${NAME} deploy receipt has no contract address`);
    island = getAddress(receipt.contractAddress);
    found = { address: island, txHash: receipt.transactionHash, block: Number(receipt.blockNumber), gasUsed: receipt.gasUsed.toString(), constructorArgs };
    record.contracts[NAME] = found;
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    record.island = { deployedAt: new Date(Number(block.timestamp) * 1000).toISOString(), firstRoundTx: "0x", firstRoundBlock: 0 };
    for (const explorer of ["etherscan", "blockscout", "sourcify"]) (record.verification[explorer] ??= {})[NAME] = NOT_CHECKED;
    save(record);
    console.log(`${NAME} deployed at ${island} (tx ${receipt.transactionHash}, block ${receipt.blockNumber}, ${receipt.gasUsed} gas).`);
  }

  let lastBlock = BigInt(found.block);
  const code = await settled(`code of ${NAME}`, () => publicClient.getCode({ address: island, blockNumber: lastBlock }));
  if (!sameCode(code, artifact)) stop(`${NAME} at ${island}: the code on chain differs from this build. Stopped before opening a round.`);
  console.log(`${NAME}: runtime code on chain equals this build, immutables masked.`);

  const read = <T>(functionName: string, blockNumber: bigint, fnArgs: readonly unknown[] = []): Promise<T> =>
    settled(`island.${functionName}`, () => publicClient.readContract({ address: island, abi: artifact.abi, functionName, args: fnArgs, blockNumber }) as Promise<T>);

  const head = await publicClient.getBlockNumber();
  if (head > lastBlock) lastBlock = head;
  if ((await read<bigint>("roundCount", lastBlock)) === 0n) {
    const receipt = await mined("openRound (the first round)", () =>
      walletClient.writeContract({ address: island, abi: artifact.abi, functionName: "openRound", args: [], account, nonce }),
    );
    lastBlock = receipt.blockNumber;
    record.island = { deployedAt: record.island?.deployedAt ?? "", firstRoundTx: receipt.transactionHash, firstRoundBlock: Number(receipt.blockNumber) };
    save(record);
  } else {
    console.log("A round has been opened before. Not sent again.");
  }

  const latest = await publicClient.getBlockNumber();
  const at = latest > lastBlock ? latest : lastBlock;
  const [islandCusdt, islandUsdt, revealDelay, owner, paused, fee, potShare, nextShare, payoutGas, rounds] = await Promise.all([
    read<Address>("cusdt", at),
    read<Address>("usdt", at),
    read<bigint>("revealDelay", at),
    read<Address>("owner", at),
    read<boolean>("paused", at),
    read<bigint>("ENTRY_FEE", at),
    read<bigint>("POT_SHARE", at),
    read<bigint>("NEXT_SHARE", at),
    read<bigint>("PAYOUT_GAS", at),
    read<bigint>("roundCount", at),
  ]);
  const checks: [string, boolean][] = [
    ["island.cusdt() is the recorded cUSDT", isAddressEqual(islandCusdt, cusdt)],
    ["island.usdt() is the recorded mock USDT", isAddressEqual(islandUsdt, usdt)],
    [`island.revealDelay() is 96 (reads ${revealDelay})`, revealDelay === REVEAL_DELAY],
    ["island.owner() is the deployer", isAddressEqual(owner, deployer)],
    ["island.paused() is false", paused === false],
    [`a book costs 5 cUSDT: 4.5 to the pot and 0.5 to the next (reads ${fee}, ${potShare}, ${nextShare})`, fee === 5_000_000n && potShare === 4_500_000n && nextShare === 500_000n],
    [`island.PAYOUT_GAS() is 3,000,000 (reads ${payoutGas})`, payoutGas === 3_000_000n],
    [`at least one round has been opened (reads ${rounds})`, rounds >= 1n],
  ];

  console.log("");
  console.table(rows);
  console.log(`Read at block ${at}:`);
  for (const [label, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  console.log(`${NAME} ${island}`);
  console.log("Record written to deployments/sepolia.json.");
  if (checks.some(([, ok]) => !ok)) stop("Deploy FAILED its on-chain checks.");
  console.log(rows.every((row) => row.step.endsWith("(found, not sent)")) ? "Deploy PASSED: existing deployment found, nothing sent." : "Deploy PASSED.");
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    if (rows.length > 0) console.table(rows);
    console.log(`Deploy stopped: ${describe(error)}`);
    process.exit(1);
  });
