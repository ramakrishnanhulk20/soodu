// Adds a public deposit to the shared island's open pot through SharedIsland.sponsor: mock USDT from the
// sender, wrapped into cUSDT that the island holds. Mock USDT has a public mint, so the script mints what
// the sender is short of. Anyone may sponsor; the amount and the sender are public in the Sponsored event.
// With --check it also asks Zama to open the pot as it stood before and after, verifies the key holders'
// signatures on chain, and fails unless the pot grew by exactly the amount. That costs one public
// decryption, two requests to Zama's relayer.
//
// Run: npm run sponsor:island -- <whole cUSDT> [--check] --player-key-file <path>
//      (or set PLAYER_PRIVATE_KEY; --deployer uses DEPLOYER_PRIVATE_KEY from .env instead)
// The sender needs a little Sepolia ETH. Exit code 0 only when every check passed.
import { type Address, type Hex, formatEther, formatUnits, isAddressEqual, parseAbi } from "viem";
import {
  deployerKey,
  describe,
  eventArgs,
  loadAbi,
  loadIsland,
  parseArgs,
  playerKey,
  seconds,
  sender,
  sepoliaClient,
  settled,
  stop,
} from "./lib/chain.js";
import { Report } from "./lib/report.js";
import { clearOf, makeSdk, verifyOnChain, withRetry } from "./lib/zama.js";

const BASE_UNITS = 1_000_000n;
/** Mint, approve and the sponsor call together, with room to spare, to check the sender can pay first. */
const RUN_GAS_BUDGET = 3_000_000n;

const usdtAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
]);

const report = new Report();
const cusdt = (units: bigint): string => formatUnits(units, 6);

async function main(): Promise<void> {
  const { positional, options } = parseArgs(process.argv.slice(2), new Set(["--check", "--deployer"]));
  const raw = positional[0];
  if (raw === undefined || !/^[1-9][0-9]{0,5}$/.test(raw)) stop("Give the amount in whole cUSDT, from 1 to 100000: npm run sponsor:island -- <amount>. Nothing was sent.");
  const amount = BigInt(raw) * BASE_UNITS;
  const fromDeployer = options.get("--deployer") === true;
  const key = fromDeployer ? deployerKey() : playerKey(options).key;
  const island = loadIsland();
  const abi = loadAbi("SharedIsland");

  const publicClient = await sepoliaClient();
  const code = await publicClient.getCode({ address: island });
  if (!code || code === "0x") stop(`SharedIsland at ${island} has no code on Sepolia. Nothing was sent.`);
  const read = <T>(functionName: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> =>
    settled(functionName, () => publicClient.readContract({ address: island, abi, functionName, args, blockNumber }) as Promise<T>);

  const [roundId, cap, usdt] = await Promise.all([read<bigint>("openRoundId"), read<bigint>("MAX_SPONSOR_PER_CALL"), read<Address>("usdt")]);
  if (roundId === 0n) stop("No round is open. Anyone can open one with openRound(). Nothing was sent.");
  if (amount > cap) stop(`One call may add at most ${cusdt(cap)} cUSDT. Nothing was sent.`);

  const who = await sender(publicClient, key);
  console.log(`Island ${island} on Sepolia, round ${roundId}. Sponsor ${who.address} (${fromDeployer ? "the deployer key" : "the player key"}).`);
  const fees = await publicClient.estimateFeesPerGas();
  const eth = await publicClient.getBalance({ address: who.address });
  if (eth < RUN_GAS_BUDGET * fees.maxFeePerGas) stop(`The sponsor holds ${formatEther(eth)} Sepolia ETH and needs at least ${formatEther(RUN_GAS_BUDGET * fees.maxFeePerGas)}. Nothing was sent.`);

  const held = await settled("mock USDT balance", () => publicClient.readContract({ address: usdt, abi: usdtAbi, functionName: "balanceOf", args: [who.address] }));
  if (held < amount) {
    const mint = await who.mined("mint", (nonce) => who.walletClient.writeContract({ address: usdt, abi: usdtAbi, functionName: "mint", args: [who.address, amount - held], nonce }));
    report.pass(`minted ${cusdt(amount - held)} mock USDT to the sponsor`, mint.seconds, mint.receipt.transactionHash);
  }
  const allowed = await settled("allowance", () => publicClient.readContract({ address: usdt, abi: usdtAbi, functionName: "allowance", args: [who.address, island] }));
  if (allowed < amount) {
    const approve = await who.mined("approve", (nonce) => who.walletClient.writeContract({ address: usdt, abi: usdtAbi, functionName: "approve", args: [island, amount], nonce }));
    report.pass(`approved the island for ${cusdt(amount)} mock USDT`, approve.seconds, approve.receipt.transactionHash);
  }

  // Estimated against the state the mint and the approval left, so a revert is named here and nothing is sent.
  const gas = await settled("sponsor gas estimate", () => publicClient.estimateContractGas({ address: island, abi, functionName: "sponsor", args: [amount], account: who.address }));
  const mined = await who.mined("sponsor", (nonce) => who.walletClient.writeContract({ address: island, abi, functionName: "sponsor", args: [amount], nonce, gas: (gas * 12n) / 10n }));
  const block = mined.receipt.blockNumber;
  const event = eventArgs(abi, mined.receipt, island, "Sponsored")[0];
  if (event === undefined) throw new Error("the call emitted no Sponsored event");
  const potAfter = event.pot as Hex;
  report.check(
    event.roundId === roundId && isAddressEqual(event.sponsor as Address, who.address) && event.amount === amount,
    `sponsor: Sponsored names round ${roundId}, the sponsor and ${cusdt(amount)} cUSDT (gas used ${mined.receipt.gasUsed})`,
    mined.seconds,
    mined.receipt.transactionHash,
  );

  let startedAt = Date.now();
  const [[, , stored], [, , potBefore]] = await Promise.all([
    read<[Hex, Hex, Hex]>("roundHandlesOf", [roundId], block),
    read<[Hex, Hex, Hex]>("roundHandlesOf", [roundId], block - 1n),
  ]);
  report.check(stored === potAfter && potBefore !== potAfter, "the round's pot handle is the one the event carries, and a new one", seconds(startedAt));

  if (options.get("--check") !== true) {
    report.note("Run with --check to have Zama open the pot before and after (two relayer requests).");
  } else {
    startedAt = Date.now();
    const sdk = makeSdk(publicClient, who.walletClient);
    const opened = await withRetry("public decrypt of the pot before and after", (timeout) => sdk.decryption.decryptPublicValues([potBefore, potAfter], { timeout }));
    const before = clearOf(opened.clearValues, potBefore);
    const after = clearOf(opened.clearValues, potAfter);
    const verdict = await verifyOnChain(publicClient, [potBefore, potAfter], [before, after], opened.decryptionProof);
    if (!verdict.verified) throw new Error(`the key holders' signatures on the pot did not verify on chain (${verdict.detail})`);
    report.check(
      after - before === amount,
      `the pot went from ${cusdt(before)} to ${cusdt(after)} cUSDT, by exactly the deposit; anyone can open both, and the key holders' signatures verify on chain`,
      seconds(startedAt),
    );
  }

  console.log(`\n${report.passed} checks passed, ${report.surprises} surprises. Round ${roundId}.`);
  if (report.surprises > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.log(`FAILED: ${describe(error)}`);
  process.exit(1);
});
