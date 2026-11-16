// Opens a finished prove-it hunt once its reveal delay has passed, and checks the game did not cheat:
// the treasure is proven on chain with Zama's signed public decryption, the player publishes the hunt,
// and every clue the player was given must equal the contract's own clue rule for the revealed treasure.
// Nothing the relayer returns is trusted as is: before any public value is used, an eth_call asks Zama's
// KMSVerifier whether the key holders signed exactly those handles and values.
//
// Run: npm run prove-reveal -- <huntId> [--wait] --player-key-file <path>    (or set PLAYER_PRIVATE_KEY)
// The player key is needed because only the player may publish and open their own clues.
// Exit codes: 0 when every check passed; 1 on any surprise or failure; 2 when it is too early and
// --wait was not given (nothing was sent).
import { type Abi, type Address, type Hex, formatUnits, isAddressEqual } from "viem";
import {
  describe,
  eventArgs,
  loadAbi,
  loadDeployment,
  parseArgs,
  playerKey,
  seconds,
  sender,
  sepoliaClient,
  settled,
  sleep,
  stop,
} from "./lib/chain.js";
import { HIT, type HuntState, STAGE, handlesOf, huntOf, squareName } from "./lib/hunt.js";
import { Report } from "./lib/report.js";
import { KMS_VERIFIER, clearOf, makeSdk, verifyOnChain, withRetry } from "./lib/zama.js";

const SECONDS_PER_BLOCK = 12;
const PROGRESS_EVERY_MS = 60_000;
/** How long --wait may take per block still to come before it gives up, well above Sepolia's 12 s. */
const WAIT_MS_PER_BLOCK = 30_000;

const report = new Report();

function stageAtLeast(state: HuntState, stage: (typeof STAGE)[number]): boolean {
  return STAGE.indexOf(state.stage) >= STAGE.indexOf(stage);
}

async function main(): Promise<void> {
  const { positional, options } = parseArgs(process.argv.slice(2), new Set(["--wait"]));
  const raw = positional[0];
  if (raw === undefined || !/^[1-9][0-9]*$/.test(raw)) stop("Give the hunt id: npm run prove-reveal -- <huntId> [--wait]. Nothing was sent.");
  const huntId = BigInt(raw);
  const wait = options.get("--wait") === true;
  const { key } = playerKey(options);
  const { game } = loadDeployment();
  const gameAbi = loadAbi("SoloHunt");

  const publicClient = await sepoliaClient();
  const player = await sender(publicClient, key);
  const read = <T>(functionName: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> =>
    settled(functionName, () => publicClient.readContract({ address: game, abi: gameAbi, functionName, args, blockNumber }) as Promise<T>);

  const hunt = await huntOf(publicClient, game, gameAbi, huntId).catch((error: unknown) => {
    stop(`Hunt ${huntId} could not be read from the game at ${game} (${describe(error)}). Nothing was sent.`);
  });
  console.log(`Game ${game} on Sepolia, hunt ${huntId}, stage ${hunt.stage}, ${hunt.digs} digs, player ${hunt.player}.`);
  if (!isAddressEqual(hunt.player, player.address)) {
    stop(`The key given belongs to ${player.address}, not to hunt ${huntId}'s player. Only the player may publish. Nothing was sent.`);
  }
  if (hunt.stage === "Live") stop(`Hunt ${huntId} is still live. Finish it first. Nothing was sent.`);

  const revealDelay = await read<bigint>("revealDelay");
  const target = hunt.finishBlock + revealDelay;
  let startedAt = Date.now();
  let head = await settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 }));
  if (hunt.stage === "Finished" && head < target) {
    const minutes = Math.ceil((Number(target - head) * SECONDS_PER_BLOCK) / 60);
    if (!wait) {
      console.log(`Too early: the reveal opens at block ${target} and the head is ${head}. Come back then (about ${minutes} minutes), or add --wait. Nothing was sent.`);
      process.exit(2);
    }
    console.log(`Waiting for block ${target}: the head is ${head}, about ${minutes} minutes to go.`);
    const giveUpAt = Date.now() + Number(target - head) * WAIT_MS_PER_BLOCK + 600_000;
    let lastProgress = Date.now();
    while (head < target) {
      if (Date.now() > giveUpAt) throw new Error(`block ${target} did not arrive in time (head ${head})`);
      await sleep(6_000);
      head = await settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 }));
      if (Date.now() - lastProgress >= PROGRESS_EVERY_MS) {
        console.log(`  block ${head} of ${target}`);
        lastProgress = Date.now();
      }
    }
  }
  report.check(
    head >= target,
    `the block: head ${head} is at or past finish ${hunt.finishBlock} + revealDelay ${revealDelay} = ${target}`,
    seconds(startedAt),
  );

  const sdk = makeSdk(publicClient, player.walletClient);
  try {
    await reveal({ publicClient, player, sdk, game, gameAbi, read, huntId });
  } finally {
    sdk.terminate();
  }
  console.log("");
  if (player.rows.length > 0) console.table(player.rows);
  const verdict = report.surprises === 0 ? ` Hunt ${huntId} is revealed, published, and its clues and winnings follow the contract's own rules.` : "";
  console.log(`${report.summary()}.${verdict}`);
  process.exit(report.surprises > 0 ? 1 : 0);
}

type Context = {
  publicClient: Awaited<ReturnType<typeof sepoliaClient>>;
  player: Awaited<ReturnType<typeof sender>>;
  sdk: ReturnType<typeof makeSdk>;
  game: Address;
  gameAbi: Abi;
  read: <T>(functionName: string, args?: readonly unknown[], blockNumber?: bigint) => Promise<T>;
  huntId: bigint;
};

async function reveal(c: Context): Promise<void> {
  const { publicClient, player, sdk, game, gameAbi, read, huntId } = c;
  // Read again after any wait: anyone may request the reveal once the delay has passed.
  const hunt = await huntOf(publicClient, game, gameAbi, huntId, await publicClient.getBlockNumber({ cacheTime: 0 }));
  const handles = await handlesOf(publicClient, game, gameAbi, huntId);

  let startedAt = Date.now();
  if (hunt.stage === "Finished") {
    const sent = await player.mined("requestReveal", (nonce) =>
      player.walletClient.writeContract({ address: game, abi: gameAbi, functionName: "requestReveal", args: [huntId], nonce }),
    );
    const requested = eventArgs(gameAbi, sent.receipt, game, "RevealRequested");
    report.check(
      requested.length === 1 && (requested[0]!.treasure as Hex).toLowerCase() === handles.treasure.toLowerCase(),
      "requestReveal: RevealRequested carries the stored treasure handle, which anyone may now decrypt",
      sent.seconds,
      sent.receipt.transactionHash,
    );
  } else {
    report.note(`the reveal was already requested (stage ${hunt.stage}); not sent again`);
  }

  startedAt = Date.now();
  const opened = await withRetry("public decrypt of the treasure", (timeout) => sdk.decryption.decryptPublicValues([handles.treasure], { timeout }));
  const treasure = Number(clearOf(opened.clearValues, handles.treasure));
  report.note(`Zama's relayer decrypted the treasure publicly: ${squareName(treasure)} (${seconds(startedAt)} s)`);

  startedAt = Date.now();
  const treasureProof = await verifyOnChain(publicClient, [handles.treasure], [BigInt(treasure)], opened.decryptionProof);
  const treasureProofTook = seconds(startedAt);
  if (!treasureProof.verified) {
    report.surprise(`the treasure's decryption proof failed Zama's KMSVerifier by eth_call (${treasureProof.detail}); confirmReveal not sent`, treasureProofTook);
    return;
  }

  const now = await huntOf(publicClient, game, gameAbi, huntId);
  startedAt = Date.now();
  let confirmed: boolean;
  let confirmedBy: string;
  if (!stageAtLeast(now, "Revealed")) {
    const sent = await player.mined("confirmReveal", (nonce) =>
      player.walletClient.writeContract({
        address: game,
        abi: gameAbi,
        functionName: "confirmReveal",
        args: [huntId, treasure, opened.decryptionProof],
        nonce,
      }),
    );
    const revealed = eventArgs(gameAbi, sent.receipt, game, "TreasureRevealed");
    confirmed = report.check(
      revealed.length === 1 && Number(revealed[0]!.square) === treasure,
      `confirmReveal: the game checked Zama's signatures on chain and emitted TreasureRevealed ${squareName(treasure)}`,
      sent.seconds,
      sent.receipt.transactionHash,
    );
    confirmedBy = "confirmReveal's FHE.checkSignatures accepted this same proof on chain in this run";
  } else {
    report.note("the treasure was already confirmed on chain; not sent again");
    confirmed = true;
    confirmedBy = "confirmReveal's FHE.checkSignatures accepted the key holders' proof for it in an earlier run";
  }

  startedAt = Date.now();
  const stored = await huntOf(publicClient, game, gameAbi, huntId, await publicClient.getBlockNumber({ cacheTime: 0 }));
  report.check(
    stored.stage === "Revealed" && stored.clearTreasure === treasure,
    `the stored clear treasure is set (stage ${stored.stage}) and equals the decrypted square ${squareName(stored.clearTreasure)}`,
    seconds(startedAt),
  );
  report.check(
    confirmed && stored.stage === "Revealed" && stored.clearTreasure === treasure,
    `public value, the treasure ${squareName(treasure)}: key-holder signatures verified on chain. ${confirmedBy}; as a second check, an eth_call to Zama's KMSVerifier ${KMS_VERIFIER} returned true for this exact handle and value`,
    treasureProofTook,
  );

  startedAt = Date.now();
  if (!stored.published) {
    const sent = await player.mined("publish", (nonce) =>
      player.walletClient.writeContract({ address: game, abi: gameAbi, functionName: "publish", args: [huntId], nonce }),
    );
    report.check(
      eventArgs(gameAbi, sent.receipt, game, "HuntPublished").length === 1,
      "publish: the player made every dug square and clue, the paid flag and the winnings decryptable by anyone",
      sent.seconds,
      sent.receipt.transactionHash,
    );
  } else {
    report.note("the hunt was already published; not sent again");
  }

  const squares = handles.squares.slice(0, stored.digs);
  const clues = handles.clues.slice(0, stored.digs);
  const published = [...squares, ...clues, handles.paid, handles.winnings];
  startedAt = Date.now();
  const everything = await withRetry("public decrypt of the published hunt", (timeout) =>
    sdk.decryption.decryptPublicValues(published, { timeout }),
  );
  report.note(`Zama's relayer decrypted ${squares.length} squares, ${clues.length} clues, the paid flag and the winnings publicly (${seconds(startedAt)} s)`);

  // One proof covers the whole batch: the key holders sign the handle list and the values together.
  startedAt = Date.now();
  const publicValues = published.map((handle) => clearOf(everything.clearValues, handle));
  const batchProof = await verifyOnChain(publicClient, published, publicValues, everything.decryptionProof);
  const batchProofTook = seconds(startedAt);
  const named = (index: number, value: bigint): string => {
    if (index < squares.length) return `dig ${index + 1}'s square ${squareName(Number(value))}`;
    if (index < squares.length + clues.length) return `dig ${index - squares.length + 1}'s clue ${value}`;
    return index === published.length - 2 ? `the paid flag ${value === 1n}` : `the winnings ${formatUnits(value, 6)} cUSDT`;
  };
  const verdict = batchProof.verified
    ? `key-holder signatures verified on chain; one eth_call to Zama's KMSVerifier returned true for all ${published.length} handles and clear values of the published hunt`
    : `key-holder signatures NOT verified on chain (${batchProof.detail}) for the ${published.length} handles and clear values of the published hunt`;
  published.forEach((handle, index) => {
    report.check(
      batchProof.verified,
      `public value, ${named(index, publicValues[index]!)}: ${verdict}, this one (${handle.slice(0, 6)}..${handle.slice(-4)}) included`,
      index === 0 ? batchProofTook : "0.0",
    );
  });
  startedAt = Date.now();
  const privately = await withRetry("the player's own clues", (timeout) =>
    sdk.decryption.decryptValues(clues.map((handle) => ({ encryptedValue: handle, contractAddress: game })), { timeout }),
  );
  report.note(`the player opened their ${clues.length} clues privately (${seconds(startedAt)} s)`);

  const paid = clearOf(everything.clearValues, handles.paid) === 1n;
  report.check(paid, `the paid flag, decrypted publicly, is ${paid}${paid ? ": the entry fee was kept" : ""}`, "0.0");

  let firstHit = -1;
  for (let index = 0; index < squares.length; index++) {
    startedAt = Date.now();
    const square = Number(clearOf(everything.clearValues, squares[index]!));
    const publicClue = Number(clearOf(everything.clearValues, clues[index]!));
    const privateClue = Number(clearOf(privately, clues[index]!));
    const rule = await read<number>("clueOf", [treasure, square]);
    if (firstHit < 0 && square === treasure) firstHit = index;
    report.check(
      rule === privateClue && publicClue === privateClue,
      `fairness, dig ${index + 1}: square ${squareName(square)}, clueOf(treasure, square) = ${rule}, the player's clue = ${privateClue}, the public clue = ${publicClue}`,
      seconds(startedAt),
    );
  }
  if (firstHit >= 0) {
    const hitClue = Number(clearOf(privately, clues[firstHit]!));
    report.note(`first hit on dig ${firstHit + 1} (clue ${hitClue}${hitClue === HIT ? ", a hit" : ""})`);
  }

  startedAt = Date.now();
  const winnings = clearOf(everything.clearValues, handles.winnings);
  const prize = paid && firstHit >= 0 ? await read<bigint>("prizeForDig", [BigInt(firstHit)]) : 0n;
  const rule = !paid ? "0 (unpaid hunt)" : firstHit >= 0 ? `prizeForDig(${firstHit}) = ${formatUnits(prize, 6)}` : "0 (no hit)";
  report.check(winnings === prize, `the winnings, decrypted publicly, are ${formatUnits(winnings, 6)} cUSDT and equal ${rule}`, seconds(startedAt));
}

main().catch((error: unknown) => {
  console.log("");
  console.log(`prove-reveal stopped: ${describe(error)}`);
  console.log(report.summary());
  process.exit(1);
});
