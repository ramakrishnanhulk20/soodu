// Puts Soodu live on Sepolia in one repeatable run: SoloHunt, then Outfitter, a check of the code on chain
// against this build, the bank funded for 10,000 hunts, and a public record in deployments/sepolia.json.
// A second run finds the recorded contracts and sends nothing. Run: npm run deploy:sepolia
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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
const CUSDT: Address = "0x4E7B06D78965594eB5EF5414c357ca21E1554491";
const USDT: Address = "0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0";
const DIG_WINDOW = 300n;
const REVEAL_DELAY = 96n;
const BANK_HUNTS = 10_000n;
const MIN_BALANCE = parseEther("0.001");
// EIP-7825's per-transaction cap. Sepolia accepted larger transactions on 15 Nov 2026, so crossing it is
// reported, not refused.
const TX_GAS_CAP = 16_777_216n;
const MAX_DEPLOY_GAS = 30_000_000n;
const CONFIRMATIONS = 2;
const RECEIPT_TIMEOUT_MS = 300_000;
const READ_ATTEMPTS = 10;
const READ_RETRY_MS = 2_000;
const EXPECTED_BUILD = { solc: "0.8.27", optimizerRuns: 800, evmVersion: "cancun", bytecodeHash: "none" } as const;
const NOT_CHECKED = "not checked: run npm run verify:sepolia";

// Parsed into a private object: only the keys below are read, and none of their values is ever printed.
const env: Record<string, string> = {};
loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true, processEnv: env });
const rpcUrl = env.SEPOLIA_RPC_URL?.trim() || DEFAULT_RPC_URL;
const recordPath = fileURLToPath(new URL("../deployments/sepolia.json", import.meta.url));

type Name = "SoloHunt" | "Outfitter";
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
type PerContract = Record<Name, string>;
type Compiler = { solc: string; optimizerRuns: number; evmVersion: string; bytecodeHash: string };
type Deployment = {
  chainId: number;
  network: "sepolia";
  deployedAt: string;
  deployer: Address;
  tokens: { cusdt: Address; usdt: Address };
  contracts: Partial<Record<Name, ContractRecord>>;
  compiler: Compiler;
  bank: { fundBankCalls: number; depositsTotal: string; capacityLeft: string };
  verification: { etherscan: PerContract; blockscout: PerContract; sourcify: PerContract };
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

function loadArtifact(name: Name): Artifact {
  const path = fileURLToPath(new URL(`../artifacts/contracts/${name}.sol/${name}.json`, import.meta.url));
  if (!existsSync(path)) stop(`No ${name} build found. Run npm run deploy:sepolia, which builds first.`);
  const artifact = JSON.parse(readFileSync(path, "utf8")) as Artifact;
  if (Object.keys(artifact.deployedLinkReferences ?? {}).length > 0) stop(`${name} needs linked libraries; this script does not link.`);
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

function loadRecord(deployer: Address): Deployment | undefined {
  if (!existsSync(recordPath)) return undefined;
  const record = JSON.parse(readFileSync(recordPath, "utf8")) as Deployment;
  if (record.chainId !== SEPOLIA_CHAIN_ID) stop("deployments/sepolia.json is not a Sepolia record. Nothing was sent.");
  if (!isAddress(record.deployer) || !isAddressEqual(record.deployer, deployer)) {
    stop("deployments/sepolia.json was made by another deployer. Nothing was sent.");
  }
  for (const [name, entry] of Object.entries(record.contracts)) {
    if (!entry || !isAddress(entry.address)) stop(`deployments/sepolia.json has no valid address for ${name}. Nothing was sent.`);
  }
  return record;
}

function save(record: Deployment): void {
  mkdirSync(dirname(recordPath), { recursive: true });
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
}

function gasLine(name: string, estimate: bigint): string {
  const side = estimate > TX_GAS_CAP ? "above" : "within";
  return `${name} deploy estimate ${estimate.toLocaleString("en-US")} gas, ${side} 2^24 (16,777,216).`;
}

async function main(): Promise<void> {
  const artifacts: Record<Name, Artifact> = { SoloHunt: loadArtifact("SoloHunt"), Outfitter: loadArtifact("Outfitter") };
  const compiler = compilerOf(artifacts.SoloHunt);
  for (const name of ["SoloHunt", "Outfitter"] as const) {
    const built = compilerOf(artifacts[name]);
    if (!sameBuild(built, EXPECTED_BUILD)) {
      stop(`${name} was built with ${JSON.stringify(built)}, not ${JSON.stringify(EXPECTED_BUILD)}. Run npm run deploy:sepolia, which builds with the default profile.`);
    }
  }

  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
  const chainId = await publicClient.getChainId();
  if (chainId !== SEPOLIA_CHAIN_ID) stop(`Connected to chain ${chainId}, not Sepolia (${SEPOLIA_CHAIN_ID}). Nothing was sent.`);

  const rawKey = env.DEPLOYER_PRIVATE_KEY?.trim() ?? "";
  const key = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) stop("DEPLOYER_PRIVATE_KEY in the root .env is missing or is not a 32-byte hex key.");
  const account = privateKeyToAccount(key);
  const deployer = account.address;
  const listed = env.DEPLOYER_ADDRESS?.trim();
  if (!listed || !isAddress(listed) || !isAddressEqual(listed, deployer)) {
    stop("DEPLOYER_ADDRESS in the root .env is missing or does not belong to DEPLOYER_PRIVATE_KEY. Nothing was sent.");
  }

  const balance = await publicClient.getBalance({ address: deployer });
  console.log(`Deployer ${deployer} holds ${formatEther(balance)} Sepolia ETH.`);
  if (balance <= MIN_BALANCE) stop(`${deployer} needs more than ${formatEther(MIN_BALANCE)} Sepolia ETH. Nothing was sent.`);

  const tokenAbi = parseAbi([
    "function underlying() view returns (address)",
    "function rate() view returns (uint256)",
    "function decimals() view returns (uint8)",
  ]);
  const [underlying, rate, cusdtDecimals, usdtDecimals] = await Promise.all([
    publicClient.readContract({ address: CUSDT, abi: tokenAbi, functionName: "underlying" }),
    publicClient.readContract({ address: CUSDT, abi: tokenAbi, functionName: "rate" }),
    publicClient.readContract({ address: CUSDT, abi: tokenAbi, functionName: "decimals" }),
    publicClient.readContract({ address: USDT, abi: tokenAbi, functionName: "decimals" }),
  ]);
  if (!isAddressEqual(underlying, USDT)) stop(`cUSDT wraps ${underlying}, not mock USDT ${USDT}. Nothing was sent.`);
  if (cusdtDecimals !== 6 || usdtDecimals !== 6) stop(`Token decimals are cUSDT ${cusdtDecimals}, USDT ${usdtDecimals}, not 6 and 6. Nothing was sent.`);
  if (rate !== 1n) stop(`cUSDT's wrap rate is ${rate}, not 1. Nothing was sent.`);
  console.log("Tokens: cUSDT wraps mock USDT, both have 6 decimals, wrap rate 1.");

  const record: Deployment = loadRecord(deployer) ?? {
    chainId: SEPOLIA_CHAIN_ID,
    network: "sepolia",
    deployedAt: "",
    deployer,
    tokens: { cusdt: CUSDT, usdt: USDT },
    contracts: {},
    compiler,
    bank: { fundBankCalls: 0, depositsTotal: "0", capacityLeft: "0" },
    verification: {
      etherscan: { SoloHunt: NOT_CHECKED, Outfitter: NOT_CHECKED },
      blockscout: { SoloHunt: NOT_CHECKED, Outfitter: NOT_CHECKED },
      sourcify: { SoloHunt: NOT_CHECKED, Outfitter: NOT_CHECKED },
    },
  };
  if (!sameBuild(record.compiler, compiler)) stop("deployments/sepolia.json records a different build than artifacts/. Nothing was sent.");

  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) });
  // One local nonce counter: a load-balanced RPC can briefly report a stale count right after a receipt.
  let nonce = await publicClient.getTransactionCount({ address: deployer, blockTag: "pending" });

  const gameArgs = [CUSDT, USDT, DIG_WINDOW, REVEAL_DELAY, deployer] as const;
  const gameData = encodeDeployData({ abi: artifacts.SoloHunt.abi, bytecode: artifacts.SoloHunt.bytecode, args: gameArgs });
  const gameEstimate = await publicClient.estimateGas({ account: deployer, data: gameData });

  const futureGame = record.contracts.SoloHunt?.address ?? getContractAddress({ from: deployer, nonce: BigInt(nonce) });
  const futureGameCode = await publicClient.getCode({ address: futureGame });
  const outfitterData = (game: Address): Hex =>
    encodeDeployData({ abi: artifacts.Outfitter.abi, bytecode: artifacts.Outfitter.bytecode, args: [USDT, CUSDT, game] });
  // Outfitter's constructor asks the game which cUSDT it uses. Before the game exists, its deploy is
  // estimated against a stand-in at the game's future address that answers any call with the cUSDT
  // address, with the deployer's nonce one ahead, as it will be once the game is deployed.
  const standIn: Hex = `0x73${CUSDT.slice(2).toLowerCase()}60005260206000f3`;
  const outfitterEstimate = futureGameCode && futureGameCode !== "0x"
    ? await publicClient.estimateGas({ account: deployer, data: outfitterData(futureGame) })
    : await publicClient.estimateGas({
        account: deployer,
        data: outfitterData(futureGame),
        stateOverride: [
          { address: futureGame, code: standIn },
          { address: deployer, nonce: nonce + 1 },
        ],
      });

  console.log(gasLine("SoloHunt", gameEstimate));
  console.log(gasLine("Outfitter", outfitterEstimate));
  for (const [name, estimate] of [["SoloHunt", gameEstimate], ["Outfitter", outfitterEstimate]] as const) {
    if (estimate > MAX_DEPLOY_GAS) stop(`${name} deploy estimate is above ${MAX_DEPLOY_GAS.toLocaleString("en-US")} gas. Nothing was sent.`);
  }
  const fees = await publicClient.estimateFeesPerGas();
  console.log(`Fee cap ${fees.maxFeePerGas} wei per gas: both deploys together cost at most ${formatEther((gameEstimate + outfitterEstimate) * 11n / 10n * fees.maxFeePerGas)} ETH.`);

  async function mined(step: string, send: () => Promise<Hex>, confirmations = 1): Promise<TransactionReceipt> {
    const startedAt = Date.now();
    const hash = await send();
    nonce++;
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2_000 });
    rows.push({ step, hash, gas: receipt.gasUsed.toString(), seconds: seconds(startedAt) });
    if (receipt.status !== "success") throw new Error(`${step} was mined but reverted (transaction ${hash})`);
    return receipt;
  }

  async function ensureDeployed(name: Name, args: readonly unknown[], estimate: bigint): Promise<Address> {
    const artifact = artifacts[name];
    const constructorArgs = args.map(String);
    const found = record.contracts[name];
    if (found && found.block > 0) {
      if (found.constructorArgs.join().toLowerCase() !== constructorArgs.join().toLowerCase()) {
        stop(`deployments/sepolia.json lists other constructor arguments for ${name}. Nothing was sent.`);
      }
      const code = await publicClient.getCode({ address: found.address });
      if (!sameCode(code, artifact)) {
        stop(`${name} at ${found.address} is missing or differs from this build. Move deployments/sepolia.json aside to deploy a fresh copy.`);
      }
      console.log(`${name} found at ${found.address}, code matches this build. Not sent again.`);
      rows.push({ step: `${name} (found, not sent)`, hash: found.txHash, gas: found.gasUsed, seconds: "0.0" });
      return found.address;
    }

    let receipt: TransactionReceipt;
    if (found) {
      // A run that stopped after broadcasting: finish that transaction rather than send a second copy.
      const startedAt = Date.now();
      try {
        receipt = await publicClient.waitForTransactionReceipt({ hash: found.txHash, confirmations: CONFIRMATIONS, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2_000 });
      } catch (error) {
        throw new Error(`the earlier ${name} deploy ${found.txHash} has no receipt (${describe(error)}). If it was dropped, remove ${name} from deployments/sepolia.json and run again.`);
      }
      rows.push({ step: `${name} (earlier broadcast)`, hash: found.txHash, gas: receipt.gasUsed.toString(), seconds: seconds(startedAt) });
      if (receipt.status !== "success") throw new Error(`the earlier ${name} deploy ${found.txHash} reverted`);
    } else {
      const address = getContractAddress({ from: deployer, nonce: BigInt(nonce) });
      receipt = await mined(
        `deploy ${name}`,
        async () => {
          const hash = await walletClient.deployContract({
            abi: artifact.abi,
            bytecode: artifact.bytecode,
            args,
            account,
            nonce,
            gas: (estimate * 11n) / 10n,
          });
          record.contracts[name] = { address, txHash: hash, block: 0, gasUsed: "0", constructorArgs };
          save(record);
          return hash;
        },
        CONFIRMATIONS,
      );
    }
    if (!receipt.contractAddress) throw new Error(`the ${name} deploy receipt has no contract address`);
    const address = getAddress(receipt.contractAddress);
    record.contracts[name] = {
      address,
      txHash: receipt.transactionHash,
      block: Number(receipt.blockNumber),
      gasUsed: receipt.gasUsed.toString(),
      constructorArgs,
    };
    if (name === "SoloHunt") {
      const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      record.deployedAt = new Date(Number(block.timestamp) * 1000).toISOString();
    }
    save(record);
    console.log(`${name} deployed at ${address} (tx ${receipt.transactionHash}, block ${receipt.blockNumber}, ${receipt.gasUsed} gas).`);
    return address;
  }

  const game = await ensureDeployed("SoloHunt", gameArgs, gameEstimate);
  const outfitter = await ensureDeployed("Outfitter", [USDT, CUSDT, game], outfitterEstimate);
  let lastBlock = BigInt(Math.max(record.contracts.SoloHunt?.block ?? 0, record.contracts.Outfitter?.block ?? 0));

  for (const [name, address] of [["SoloHunt", game], ["Outfitter", outfitter]] as const) {
    const code = await settled(`code of ${name}`, () => publicClient.getCode({ address, blockNumber: lastBlock }));
    if (!sameCode(code, artifacts[name])) stop(`${name} at ${address}: the code on chain differs from this build. Stopped before funding.`);
    console.log(`${name}: runtime code on chain equals this build, immutables masked.`);
  }

  const gameAbi = artifacts.SoloHunt.abi;
  const outfitterAbi = artifacts.Outfitter.abi;
  const readGame = <T>(functionName: string, blockNumber: bigint): Promise<T> =>
    settled(`game.${functionName}`, () => publicClient.readContract({ address: game, abi: gameAbi, functionName, args: [], blockNumber }) as Promise<T>);
  const readOutfitter = <T>(functionName: string, blockNumber: bigint): Promise<T> =>
    settled(`outfitter.${functionName}`, () => publicClient.readContract({ address: outfitter, abi: outfitterAbi, functionName, args: [], blockNumber }) as Promise<T>);

  const head = await publicClient.getBlockNumber();
  if (head > lastBlock) lastBlock = head;
  const bankAmount = await readOutfitter<bigint>("BANK_AMOUNT", lastBlock);
  const maxPrize = await readGame<bigint>("MAX_PRIZE", lastBlock);
  const target = BANK_HUNTS * maxPrize;
  // depositsTotal never goes down, so the recorded value is a floor that a lagging node cannot undercut.
  const onChainDeposits = await readGame<bigint>("depositsTotal", lastBlock);
  const recordedDeposits = BigInt(record.bank.depositsTotal);
  let deposits = onChainDeposits > recordedDeposits ? onChainDeposits : recordedDeposits;
  const calls = deposits >= target ? 0n : (target - deposits + bankAmount - 1n) / bankAmount;
  console.log(`Bank: ${deposits} of ${target} base units deposited, ${calls} fundBank call(s) needed.`);

  for (let i = 1n; i <= calls; i++) {
    const receipt = await mined(`fundBank ${i} of ${calls}`, () =>
      walletClient.writeContract({ address: outfitter, abi: outfitterAbi, functionName: "fundBank", args: [], account, nonce }),
    );
    const after = await readGame<bigint>("depositsTotal", receipt.blockNumber);
    if (after < deposits + bankAmount) throw new Error(`depositsTotal is ${after} after fundBank ${i}, expected at least ${deposits + bankAmount}`);
    deposits = after;
    lastBlock = receipt.blockNumber;
    record.bank.fundBankCalls += 1;
    record.bank.depositsTotal = deposits.toString();
    save(record);
    console.log(`  fundBank ${i}: depositsTotal now ${deposits} (${deposits / 1_000_000n} cUSDT).`);
  }

  const latest = await publicClient.getBlockNumber();
  const at = latest > lastBlock ? latest : lastBlock;
  const [gameCusdt, gameUsdt, digWindow, revealDelay, owner, minRevealDelay, payoutGas, capacity, hunts, finalDeposits] = await Promise.all([
    readGame<Address>("cusdt", at),
    readGame<Address>("usdt", at),
    readGame<bigint>("digWindow", at),
    readGame<bigint>("revealDelay", at),
    readGame<Address>("owner", at),
    readGame<bigint>("MIN_REVEAL_DELAY", at),
    readGame<bigint>("PAYOUT_GAS", at),
    readGame<bigint>("capacityLeft", at),
    readGame<bigint>("huntCount", at),
    readGame<bigint>("depositsTotal", at),
  ]);
  const [outfitterGame, outfitterUsdt, outfitterCusdt] = await Promise.all([
    readOutfitter<Address>("game", at),
    readOutfitter<Address>("usdt", at),
    readOutfitter<Address>("cusdt", at),
  ]);
  record.bank.depositsTotal = finalDeposits.toString();
  record.bank.capacityLeft = capacity.toString();
  save(record);

  // Hunts started since funding use up cover for good, so on a later run a lower capacity with the full
  // deposit in place is expected, not a failed deploy.
  const capacityOk = capacity >= BANK_HUNTS || (hunts > 0n && finalDeposits >= target);
  const checks: [string, boolean][] = [
    ["game.cusdt() is cUSDT", isAddressEqual(gameCusdt, CUSDT)],
    ["game.usdt() is mock USDT", isAddressEqual(gameUsdt, USDT)],
    [`game.digWindow() is 300 (reads ${digWindow})`, digWindow === DIG_WINDOW],
    [`game.revealDelay() is 96 (reads ${revealDelay})`, revealDelay === REVEAL_DELAY],
    ["game.owner() is the deployer", isAddressEqual(owner, deployer)],
    [`game.MIN_REVEAL_DELAY() is 96 (reads ${minRevealDelay})`, minRevealDelay === 96n],
    [`game.PAYOUT_GAS() is 3,000,000 (reads ${payoutGas})`, payoutGas === 3_000_000n],
    [`game.capacityLeft() is at least 10,000 (reads ${capacity}, ${hunts} hunts started)`, capacityOk],
    ["outfitter.game() is the game", isAddressEqual(outfitterGame, game)],
    ["outfitter.usdt() and outfitter.cusdt() are the two tokens", isAddressEqual(outfitterUsdt, USDT) && isAddressEqual(outfitterCusdt, CUSDT)],
  ];

  console.log("");
  console.table(rows);
  console.log(`Read at block ${at}:`);
  for (const [label, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  console.log(`SoloHunt  ${game}`);
  console.log(`Outfitter ${outfitter}`);
  console.log(`Record written to deployments/sepolia.json (${record.bank.fundBankCalls} fundBank calls in total).`);
  if (checks.some(([, ok]) => !ok)) stop("Deploy FAILED its on-chain checks.");
  console.log(sentNothing() ? "Deploy PASSED: existing deployment found, nothing sent." : "Deploy PASSED.");
}

function sentNothing(): boolean {
  return rows.every((row) => row.step.endsWith("(found, not sent)"));
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    if (rows.length > 0) console.table(rows);
    console.log(`Deploy stopped: ${describe(error)}`);
    process.exit(1);
  });
