// The landing page's hunt log: its counts, its statuses and its one-block read, against a scripted chain.
// Not covered here: the deployed game's real answers, which a separate browser check reads from Sepolia.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicClient } from "viem";
import { type LoggedHunt, readHuntLog, statusOf, summarize } from "./huntLog.ts";

const P = "0x00000000000000000000000000000000000000aa";
const hunt = (huntId: bigint, stage: number, digs: number, published = false): LoggedHunt => ({ huntId, player: P, stage, digs, published });

test("a hunt's status follows its stage, and published wins over everything", () => {
  assert.equal(statusOf({ stage: 1, published: false }), "open");
  assert.equal(statusOf({ stage: 2, published: false }), "sealed");
  assert.equal(statusOf({ stage: 3, published: false }), "revealed");
  assert.equal(statusOf({ stage: 4, published: false }), "revealed");
  assert.equal(statusOf({ stage: 3, published: true }), "published");
  assert.equal(statusOf({ stage: 4, published: true }), "published");
});

test("the log counts every hunt, shows the newest first, and features the newest published hunt that has digs", () => {
  const log = summarize([hunt(1n, 2, 6), hunt(4n, 4, 0, true), hunt(2n, 4, 6, true), hunt(3n, 1, 2), hunt(5n, 4, 1)], 77n, 3);
  assert.equal(log.block, 77n);
  assert.equal(log.total, 5);
  assert.equal(log.published, 2);
  assert.equal(log.sealed, 3);
  assert.equal(log.featured, 2n);
  assert.deepEqual(
    log.rows.map((row) => [row.huntId, row.status]),
    [
      [5n, "revealed"],
      [4n, "published"],
      [3n, "open"],
    ],
  );
});

test("outside hunts are finished hunts by players who are not on the team's list, whatever the letter case", () => {
  const stranger = "0x00000000000000000000000000000000000000Bb";
  const by = (huntId: bigint, player: string, stage: number): LoggedHunt => ({ huntId, player: player as LoggedHunt["player"], stage, digs: 6, published: false });
  const team = [P.toUpperCase().replace("0X", "0x")];
  const log = summarize([by(1n, P, 2), by(2n, stranger, 1), by(3n, stranger, 2), by(4n, stranger.toLowerCase(), 4), by(5n, P, 4)], 9n, 8, team);
  assert.equal(log.outside, 2);
  assert.equal(summarize([by(1n, P, 4), by(2n, P, 2)], 9n, 8, team).outside, 0);
  assert.equal(summarize([by(1n, stranger, 1)], 9n, 8, team).outside, 0);
});

test("the shipped team list holds every player of the first 23 hunts, so those count as ours", () => {
  const first = summarize([{ huntId: 23n, player: "0x6c9b61633e7b1445861361ad7cb86461ce7c6e18", stage: 4, digs: 6, published: true }], 1n, 8);
  assert.equal(first.outside, 0);
  const other = summarize([{ huntId: 24n, player: "0x00000000000000000000000000000000000000Bb", stage: 2, digs: 6, published: false }], 1n, 8);
  assert.equal(other.outside, 1);
});

test("an empty game has an empty log and nothing to feature", () => {
  const log = summarize([], 1n, 8);
  assert.deepEqual([log.total, log.published, log.sealed, log.featured, log.rows.length], [0, 0, 0, null, 0]);
  assert.equal(summarize([hunt(1n, 4, 0, true)], 1n, 8).featured, null);
});

test("the log is read at one block, in multicalls of at most 200 hunts, newest first", async () => {
  const blocks: (bigint | undefined)[] = [];
  const sizes: number[] = [];
  const client = {
    getBlockNumber: async () => 500n,
    readContract: async ({ blockNumber }: { blockNumber: bigint }) => {
      blocks.push(blockNumber);
      return 450n;
    },
    multicall: async ({ contracts, blockNumber }: { contracts: { args: readonly [bigint] }[]; blockNumber: bigint }) => {
      blocks.push(blockNumber);
      sizes.push(contracts.length);
      // Even ids are published at stage 4; odd ids are finished and unrevealed.
      return contracts.map(({ args: [id] }) => [P, id % 2n === 0n ? 4 : 2, 3, 0n, 0n, false, id % 2n === 0n, 0]);
    },
  } as unknown as PublicClient;
  const log = await readHuntLog(client, 4);
  assert.deepEqual(sizes, [200, 200, 50]);
  assert.equal(blocks.every((b) => b === 500n), true);
  assert.equal(log.total, 450);
  assert.equal(log.published, 225);
  assert.equal(log.sealed, 225);
  assert.equal(log.featured, 450n);
  assert.deepEqual(
    log.rows.map((row) => [row.huntId, row.status]),
    [
      [450n, "published"],
      [449n, "sealed"],
      [448n, "published"],
      [447n, "sealed"],
    ],
  );
});
