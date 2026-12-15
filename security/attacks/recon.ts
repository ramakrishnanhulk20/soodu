// Before any attack: is this Sepolia, are the targets the contracts in the deployment record, and is the
// code that is live the source this audit read? Sends nothing.
import { type Hex, formatEther, getAddress, isAddressEqual, toFunctionSelector } from "viem";
import { type Chain, cusdtAbi, gameArtifact, islandArtifact, openChain, outfitterArtifact } from "./lib/chain.js";
import { rpcIsDefault } from "./lib/env.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("RECON", "recon", "the targets are the deployed contracts, on Sepolia, built from the audited source");

/** Opcode walk that skips PUSH data, so a data byte is never read as an instruction. */
function opcodes(code: Buffer): { op: number; at: number; push?: Buffer }[] {
  const out: { op: number; at: number; push?: Buffer }[] = [];
  for (let i = 0; i < code.length; ) {
    const op = code[i]!;
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      out.push({ op, at: i, push: code.subarray(i + 1, i + 1 + n) });
      i += 1 + n;
    } else {
      out.push({ op, at: i });
      i++;
    }
  }
  return out;
}

function masked(code: Hex, refs: Record<string, { start: number; length: number }[]> | undefined): Buffer {
  const bytes = Buffer.from(code.slice(2), "hex");
  for (const list of Object.values(refs ?? {})) for (const { start, length } of list) bytes.fill(0, start, start + length);
  return bytes;
}

async function sameAsSource(chain: Chain, name: string, address: Hex, built: ReturnType<typeof gameArtifact>): Promise<Buffer> {
  const live = await chain.publicClient.getCode({ address });
  if (!live) throw new Error(`${name} has no code`);
  const liveMasked = masked(live, built.deployedBytecode.immutableReferences);
  const builtMasked = masked(built.deployedBytecode.object, built.deployedBytecode.immutableReferences);
  const same = liveMasked.equals(builtMasked);
  let detail = `${liveMasked.length} bytes live, ${builtMasked.length} bytes built`;
  if (!same) {
    let at = 0;
    while (at < Math.min(liveMasked.length, builtMasked.length) && liveMasked[at] === builtMasked[at]) at++;
    detail += `, first difference at byte ${at}`;
  }
  attack.check(same, `${name} at ${address}: the live runtime bytecode equals this folder's build of packages/contracts source (solc 0.8.27, 800 runs, cancun, no metadata hash), immutables masked`, detail);
  return Buffer.from(live.slice(2), "hex");
}

async function main(): Promise<void> {
  const chain = await openChain();
  const { scope, publicClient } = chain;
  attack.held(`the RPC answers chain id ${scope.chainId}, the chain in the deployment record`, rpcIsDefault ? "public default endpoint" : "endpoint from SEPOLIA_RPC_URL, not printed");
  const head = await chain.head();
  attack.note(`head block ${head}`);
  attack.note(`Zama host contracts read from the game's own storage: ACL ${scope.hosts.acl}, executor ${scope.hosts.executor}, KMS verifier ${scope.hosts.kmsVerifier}, input verifier ${scope.hosts.inputVerifier}, compute meter ${scope.hosts.hcuLimit}`);

  const gameCode = await sameAsSource(chain, "SoloHunt", scope.game, gameArtifact());
  const outfitterCode = await sameAsSource(chain, "Outfitter", scope.outfitter, outfitterArtifact());
  const islandCode = await sameAsSource(chain, "SharedIsland", scope.island, islandArtifact());

  // C3.7 says there is no withdrawal: every selector the live dispatcher answers must be in the audited ABI.
  for (const [name, code, abi] of [["SoloHunt", gameCode, chain.gameAbi], ["Outfitter", outfitterCode, chain.outfitterAbi], ["SharedIsland", islandCode, chain.islandAbi]] as const) {
    const expected = new Set(abi.filter((item) => item.type === "function").map((item) => toFunctionSelector(item).slice(2)));
    const ops = opcodes(code);
    const live = new Set<string>();
    for (let i = 0; i + 1 < ops.length; i++) {
      const current = ops[i]!;
      if (current.op === 0x63 && current.push && ops[i + 1]!.op === 0x14) live.add(current.push.toString("hex"));
    }
    const unknown = [...live].filter((selector) => !expected.has(selector));
    const missing = [...expected].filter((selector) => !live.has(selector));
    attack.check(unknown.length === 0 && missing.length === 0, `${name}: the live dispatcher answers exactly the ${expected.size} functions of the audited ABI, no hidden function`, `unknown [${unknown.join(",")}] missing [${missing.join(",")}]`);
    const origin = ops.filter((o) => o.op === 0x32).length;
    attack.check(origin === 0, `${name}: no ORIGIN opcode anywhere in the live bytecode (C3.9, tx.origin)`, `${origin} found`);
  }

  const read = <T>(name: string, args: readonly unknown[] = []): Promise<T> => chain.read<T>(scope.game, chain.gameAbi, name, args);
  const [owner, paused, digWindow, revealDelay, minDelay, fee, maxPrize, unpaidClue, payoutGas, huntCount, deposits, capacity, cusdt, usdt] = await Promise.all([
    read<Hex>("owner"), read<boolean>("paused"), read<bigint>("digWindow"), read<bigint>("revealDelay"), read<bigint>("MIN_REVEAL_DELAY"),
    read<bigint>("ENTRY_FEE"), read<bigint>("MAX_PRIZE"), read<number>("UNPAID_CLUE"), read<bigint>("PAYOUT_GAS"),
    read<bigint>("huntCount"), read<bigint>("depositsTotal"), read<bigint>("capacityLeft"), read<Hex>("cusdt"), read<Hex>("usdt"),
  ]);
  attack.check(isAddressEqual(cusdt, scope.cusdt) && isAddressEqual(usdt, scope.usdt), "the game's cUSDT and mock USDT are the two tokens in the deployment record", `${getAddress(cusdt)}, ${getAddress(usdt)}`);
  attack.check(isAddressEqual(owner, scope.deployer), "the owner is the deployer in the deployment record", owner);
  attack.check(revealDelay >= 96n && minDelay === 96n, "revealDelay is at least 96 blocks and MIN_REVEAL_DELAY is 96", `revealDelay ${revealDelay}`);
  const underlying = await chain.read<Hex>(scope.cusdt, cusdtAbi, "underlying");
  const [decimals, rate] = await Promise.all([chain.read<number>(scope.cusdt, cusdtAbi, "decimals"), chain.read<bigint>(scope.cusdt, cusdtAbi, "rate")]);
  attack.check(isAddressEqual(underlying, scope.usdt) && decimals === 6 && rate === 1n, "cUSDT still wraps the mock USDT, with 6 decimals at a rate of 1 (C3.2's deploy-time checks hold today)", `underlying ${underlying}, decimals ${decimals}, rate ${rate}`);
  attack.note(`state: paused ${paused}, digWindow ${digWindow}, ENTRY_FEE ${fee}, MAX_PRIZE ${maxPrize}, UNPAID_CLUE ${unpaidClue}, PAYOUT_GAS ${payoutGas}, huntCount ${huntCount}, depositsTotal ${deposits}, capacityLeft ${capacity}`);

  const readIsland = <T>(name: string, args: readonly unknown[] = []): Promise<T> => chain.read<T>(scope.island, chain.islandAbi, name, args);
  const [islandOwner, islandPaused, islandDelay, islandMinDelay, islandFee, potShare, nextShare, islandPayoutGas, rounds, openRound, books, islandCusdt, islandUsdt] = await Promise.all([
    readIsland<Hex>("owner"), readIsland<boolean>("paused"), readIsland<bigint>("revealDelay"), readIsland<bigint>("MIN_REVEAL_DELAY"),
    readIsland<bigint>("ENTRY_FEE"), readIsland<bigint>("POT_SHARE"), readIsland<bigint>("NEXT_SHARE"), readIsland<bigint>("PAYOUT_GAS"),
    readIsland<bigint>("roundCount"), readIsland<bigint>("openRoundId"), readIsland<number>("bookCount"), readIsland<Hex>("cusdt"), readIsland<Hex>("usdt"),
  ]);
  attack.check(isAddressEqual(islandCusdt, scope.cusdt) && isAddressEqual(islandUsdt, scope.usdt), "the island's cUSDT and mock USDT are the two tokens in the deployment record", `${getAddress(islandCusdt)}, ${getAddress(islandUsdt)}`);
  attack.check(isAddressEqual(islandOwner, scope.deployer), "the island's owner is the deployer in the deployment record", islandOwner);
  attack.check(islandDelay >= 96n && islandMinDelay === 96n, "the island's revealDelay is at least 96 blocks and its MIN_REVEAL_DELAY is 96", `revealDelay ${islandDelay}`);
  attack.check(potShare + nextShare === islandFee, "the island keeps nothing of a fee: the pot's share and the next pot's share add up to the whole fee", `${potShare} + ${nextShare} = ${islandFee}`);
  attack.note(`island state: paused ${islandPaused}, ENTRY_FEE ${islandFee}, PAYOUT_GAS ${islandPayoutGas}, rounds opened ${rounds}, open round ${openRound}, books bought ${books}`);

  const balance = await publicClient.getBalance({ address: chain.wallet.address });
  const nonce = await publicClient.getTransactionCount({ address: chain.wallet.address });
  const gasPrice = await publicClient.getGasPrice();
  attack.note(`security wallet ${chain.wallet.address}: ${formatEther(balance)} ETH, nonce ${nonce}; gas price ${gasPrice} wei`);
  attack.check(!isAddressEqual(chain.wallet.address, scope.deployer), "the signing wallet is not the deployer");
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
