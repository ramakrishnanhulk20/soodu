// Opens a settled island round once its reveal delay has passed, and checks the island did not cheat: the
// treasure is proven on chain with Zama's signed public decryption, the player publishes their books of that
// round, every clue they were given must equal the contract's own clue rule for the revealed treasure, and
// the public marker must have named the winning book from the first counted dig on the treasure, not before.
// Nothing the relayer returns is trusted as is: before any public value is used, an eth_call asks Zama's
// KMSVerifier whether the key holders signed exactly those handles and values.
//
// Run: npm run prove-island-reveal -- <roundId> [--wait] --player-key-file <path>    (or set PLAYER_PRIVATE_KEY)
// The player key is needed because only a book's player may publish it.
// Exit codes: 0 when every check passed; 1 on any surprise or failure; 2 when it is too early and
// --wait was not given (nothing was sent).
import { type Address, type Hex, formatUnits, isAddressEqual } from "viem";
import { describe, eventArgs, loadAbi, loadIsland, parseArgs, playerKey, seconds, sender, sepoliaClient, settled, sleep, stop } from "./lib/chain.js";
import { HIT, squareName } from "./lib/hunt.js";
import { Report } from "./lib/report.js";
import { clearOf, makeSdk, verifyOnChain, withRetry } from "./lib/zama.js";

const STAGE = ["None", "Open", "Won", "RevealRequested", "Revealed"] as const;
const UNCOUNTED_CLUE = 7;
const SECONDS_PER_BLOCK = 12;
const PROGRESS_EVERY_MS = 60_000;
/** How long --wait may take per block still to come before it gives up, well above Sepolia's 12 s. */
const WAIT_MS_PER_BLOCK = 30_000;

type Round = { stage: (typeof STAGE)[number]; winner: Address; winningBook: number; settleBlock: bigint; clearTreasure: number };
type BookHandles = { counted: Hex; squares: Hex[]; clues: Hex[]; markers: Hex[] };

const report = new Report();

async function main(): Promise<void> {
  const { positional, options } = parseArgs(process.argv.slice(2), new Set(["--wait"]));
  const raw = positional[0];
  if (raw === undefined || !/^[1-9][0-9]*$/.test(raw)) stop("Give the round id: npm run prove-island-reveal -- <roundId> [--wait]. Nothing was sent.");
  const roundId = BigInt(raw);
  const wait = options.get("--wait") === true;
  const { key } = playerKey(options);
  const island = loadIsland();
  const abi = loadAbi("SharedIsland");

  const publicClient = await sepoliaClient();
  const player = await sender(publicClient, key);
  const read = <T>(functionName: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> =>
    settled(functionName, () => publicClient.readContract({ address: island, abi, functionName, args, blockNumber }) as Promise<T>);
  const roundOf = async (blockNumber?: bigint): Promise<Round> => {
    const [stage, winner, winningBook, , , settleBlock, , clearTreasure] = await read<[number, Address, number, number, bigint, bigint, boolean, number]>(
      "roundOf",
      [roundId],
      blockNumber,
    );
    return { stage: STAGE[stage] ?? "None", winner, winningBook: Number(winningBook), settleBlock, clearTreasure: Number(clearTreasure) };
  };

  let round = await roundOf().catch((error: unknown) => stop(`Round ${roundId} could not be read from the island at ${island} (${describe(error)}). Nothing was sent.`));
  console.log(`Island ${island} on Sepolia, round ${roundId}, stage ${round.stage}, winner ${round.winner}, winning book ${round.winningBook}.`);
  if (round.stage === "Open") stop(`Round ${roundId} is still open. Nothing was sent.`);

  const revealDelay = await read<bigint>("revealDelay");
  const target = round.settleBlock + revealDelay;
  let startedAt = Date.now();
  let head = await settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 }));
  if (round.stage === "Won" && head < target) {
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
      // A public RPC can drop out for longer than one read's retries. The wait has its own time limit, so a
      // failed read here is tried again on the next pass.
      head = await settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 })).catch(() => head);
      if (Date.now() - lastProgress >= PROGRESS_EVERY_MS) {
        console.log(`  block ${head} of ${target}`);
        lastProgress = Date.now();
      }
    }
  }
  report.check(head >= target, `the block: head ${head} is at or past settle ${round.settleBlock} + revealDelay ${revealDelay} = ${target}`, seconds(startedAt));

  const sdk = makeSdk(publicClient, player.walletClient);
  const openPublicly = async (label: string, handles: Hex[]): Promise<{ values: bigint[]; proof: Hex }> => {
    const opened = await withRetry(label, (timeout) => sdk.decryption.decryptPublicValues(handles, { timeout }));
    const values = handles.map((handle) => clearOf(opened.clearValues, handle));
    const verdict = await verifyOnChain(publicClient, handles, values, opened.decryptionProof);
    if (!verdict.verified) throw new Error(`${label}: the key holders' signatures did not verify on chain (${verdict.detail})`);
    return { values, proof: opened.decryptionProof };
  };

  try {
    // Read again after any wait: anyone may request the reveal once the delay has passed.
    round = await roundOf(await publicClient.getBlockNumber({ cacheTime: 0 }));
    const [treasureHandle, , potHandle] = await read<[Hex, Hex, Hex]>("roundHandlesOf", [roundId]);

    if (round.stage === "Won") {
      const sent = await player.mined("requestReveal", (nonce) => player.walletClient.writeContract({ address: island, abi, functionName: "requestReveal", args: [roundId], nonce }));
      const requested = eventArgs(abi, sent.receipt, island, "RevealRequested");
      report.check(
        requested.length === 1 && (requested[0]!.treasure as Hex).toLowerCase() === treasureHandle.toLowerCase(),
        "requestReveal: RevealRequested carries the stored treasure handle, which anyone may now decrypt",
        sent.seconds,
        sent.receipt.transactionHash,
      );
      round = await roundOf(sent.receipt.blockNumber);
    } else {
      report.note(`the reveal of round ${roundId} was already requested`);
    }

    startedAt = Date.now();
    const opened = await openPublicly("public decrypt of the treasure", [treasureHandle]);
    const treasure = Number(opened.values[0]);
    report.pass(`the treasure is ${squareName(treasure)}: Zama's key holders signed it, checked on chain before use`, seconds(startedAt));

    if (round.stage === "RevealRequested") {
      const sent = await player.mined("confirmReveal", (nonce) =>
        player.walletClient.writeContract({ address: island, abi, functionName: "confirmReveal", args: [roundId, treasure, opened.proof], nonce }),
      );
      const revealed = eventArgs(abi, sent.receipt, island, "TreasureRevealed");
      round = await roundOf(sent.receipt.blockNumber);
      report.check(
        revealed.length === 1 && Number(revealed[0]!.square) === treasure && round.stage === "Revealed" && round.clearTreasure === treasure,
        `confirmReveal: the island checked the same signatures itself and recorded ${squareName(treasure)}`,
        sent.seconds,
        sent.receipt.transactionHash,
      );
    } else {
      report.check(round.clearTreasure === treasure, `the island had already recorded ${squareName(round.clearTreasure)}, the same square`, "0.0");
    }

    startedAt = Date.now();
    const [winnerOfBook] = await read<[Address, bigint, number, boolean]>("bookOf", [round.winningBook]);
    const pot = await openPublicly("public decrypt of the pot that was paid", [potHandle]);
    report.check(
      isAddressEqual(winnerOfBook, round.winner),
      `the recorded winner ${round.winner} is the player of winning book ${round.winningBook}; the pot paid was ${formatUnits(pot.values[0]!, 6)} cUSDT`,
      seconds(startedAt),
    );

    // The player's books of this round, newest first. Book numbers rise with time, so the walk stops at
    // the first book of an earlier round.
    const mine: number[] = [];
    for (let bookId = Number(await read<number>("bookCount")); bookId >= 1; bookId--) {
      const [bookPlayer, bookRound] = await read<[Address, bigint, number, boolean]>("bookOf", [bookId]);
      if (bookRound < roundId) break;
      if (bookRound === roundId && isAddressEqual(bookPlayer, player.address)) mine.push(bookId);
    }
    if (mine.length === 0) report.note(`${player.address} holds no book in round ${roundId}: nothing to publish`);

    for (const bookId of mine.reverse()) {
      const [, , digs, published] = await read<[Address, bigint, number, boolean]>("bookOf", [bookId]);
      if (!published) {
        const sent = await player.mined(`publish book ${bookId}`, (nonce) => player.walletClient.writeContract({ address: island, abi, functionName: "publish", args: [bookId], nonce }));
        report.check(eventArgs(abi, sent.receipt, island, "BookPublished").length === 1, `publish: book ${bookId} is open for anyone to check`, sent.seconds, sent.receipt.transactionHash);
      }
      const [counted, squares, clues, markers] = await read<[Hex, Hex[], Hex[], Hex[]]>("bookHandlesOf", [bookId]);
      await checkBook({ bookId, digs: Number(digs), handles: { counted, squares, clues, markers }, treasure, round, read, openPublicly });
    }

    console.log("");
    if (player.rows.length > 0) console.table(player.rows);
    const verdict = report.surprises === 0 ? ` Round ${roundId} is revealed and its clues, marker and winner follow the contract's own rules.` : "";
    console.log(`${report.summary()}.${verdict}`);
  } finally {
    sdk.terminate();
  }
  process.exit(report.surprises > 0 ? 1 : 0);
}

type BookCheck = {
  bookId: number;
  digs: number;
  handles: BookHandles;
  treasure: number;
  round: Round;
  read: <T>(functionName: string, args?: readonly unknown[], blockNumber?: bigint) => Promise<T>;
  openPublicly: (label: string, handles: Hex[]) => Promise<{ values: bigint[]; proof: Hex }>;
};

/** Every published value of one book against the revealed treasure and the contract's own clue rule. */
async function checkBook(c: BookCheck): Promise<void> {
  const { bookId, digs, handles, treasure, round, read, openPublicly } = c;
  const startedAt = Date.now();
  const list = [handles.counted, ...handles.squares.slice(0, digs), ...handles.clues.slice(0, digs), ...handles.markers.slice(0, digs)];
  const { values } = await openPublicly(`public decrypt of book ${bookId}`, list);
  const counted = values[0] === 1n;
  const squares = values.slice(1, 1 + digs).map(Number);
  const clues = values.slice(1 + digs, 1 + 2 * digs).map(Number);
  const markers = values.slice(1 + 2 * digs).map(Number);
  report.pass(`book ${bookId}: ${list.length} published values, each signed by Zama's key holders and checked on chain; the book was ${counted ? "counted" : "not counted"}`, seconds(startedAt));

  let firstHit = -1;
  for (let i = 0; i < digs; i++) {
    const rule = counted ? Number(await read<number>("clueOf", [treasure, squares[i]])) : UNCOUNTED_CLUE;
    if (counted && squares[i] === treasure && firstHit < 0) firstHit = i;
    report.check(clues[i] === rule, `book ${bookId} dig ${i + 1} on ${squareName(squares[i]!)}: clue ${clues[i]} is the contract's rule for that square and the treasure`, "0.0");
  }

  const isWinner = round.winningBook === bookId;
  if (isWinner) {
    report.check(firstHit >= 0 && clues[firstHit] === HIT, `book ${bookId} won: its dig ${firstHit + 1} is on the treasure square`, "0.0");
    const before = markers.slice(0, Math.max(firstHit, 0));
    const from = markers.slice(Math.max(firstHit, 0));
    report.check(
      before.every((marker) => marker === 0 || marker !== bookId) && from.length > 0 && from.every((marker) => marker === bookId),
      `book ${bookId}'s markers: none named it before its dig on the treasure, and every one from that dig on does`,
      "0.0",
    );
  } else {
    report.check(markers.every((marker) => marker !== bookId), `book ${bookId} did not win, and no marker ever named it (they read ${[...new Set(markers)].join(", ") || "nothing"})`, "0.0");
    if (counted && firstHit >= 0) {
      report.check(markers[firstHit] === round.winningBook, `book ${bookId} reached the treasure on dig ${firstHit + 1}, after book ${round.winningBook} already had`, "0.0");
    }
  }
}

main().catch((error: unknown) => {
  console.log("");
  console.log(`prove-island-reveal stopped: ${describe(error)}`);
  console.log(report.summary());
  process.exit(1);
});
