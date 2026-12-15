// The reveal and publish rules of an island round's page, driven event by event with scripted answers in place of
// the network. Not covered here: the hook in useRoundActions.ts, Privy's guest sign-in and the sends themselves,
// which talk to Sepolia, Privy and Zama's relayer; a reveal and a publish from a real browser show those.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, Hex } from "viem";
import type { RoundChain } from "./island.ts";
import type { GamePhase } from "./machine.ts";
import { type RoundAction, type RoundActionState, type RoundBook, type RoundEvent, type RoundFacts, type RoundPress, initialRoundState, nextAction, step, viewOf } from "./roundActions.ts";

const ALICE: Address = "0x00000000000000000000000000000000000000a1";
const BOB: Address = "0x00000000000000000000000000000000000000b2";
const GUEST: Address = "0x00000000000000000000000000000000000000cc";
const handle = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const TREASURE = handle(1);
const PROOF: Hex = "0x01abcdef";
const PHASES: GamePhase[] = ["loading", "signed-out", "signing-in", "ready", "starting", "digging", "busy", "padding", "needs-square", "finishing", "finished", "paused"];
const IDLE: GamePhase[] = ["ready", "finished", "paused", "digging", "needs-square"];

function roundAt(stage: 1 | 2 | 3 | 4, more: Partial<RoundChain> = {}): RoundChain {
  const open = stage === 1;
  return {
    roundId: 5n,
    stage,
    winner: open ? null : ALICE,
    winningBook: open ? 0 : 11,
    books: 3,
    openBlock: 900n,
    settleBlock: open ? null : 1_000n,
    payoutPending: false,
    clearTreasure: stage === 4 ? 9 : null,
    handles: { treasure: TREASURE, marker: handle(2), pot: handle(3) },
    readAt: 1_200n,
    revealAt: open ? null : 1_096n,
    ...more,
  };
}

/** Alice holds books 11 and 12, Bob book 13. Book 12 is already published. */
const BOOKS: RoundBook[] = [
  { bookId: 11, player: ALICE, published: false },
  { bookId: 12, player: ALICE, published: true },
  { bookId: 13, player: BOB, published: false },
];

const facts = (chain: RoundChain, more: Partial<RoundFacts> = {}): RoundFacts => ({ chain, books: BOOKS, engine: "ready", islandSending: false, wallet: GUEST, ...more });
const press = (s: RoundActionState, p: RoundPress, f: RoundFacts) => step(s, { type: "press", press: p, facts: f });
const REVEAL: RoundPress = { kind: "reveal" };
const RETRY: RoundPress = { kind: "retry" };
const publish = (bookId: number): RoundPress => ({ kind: "publish", bookId });

/** The chain's and the relayer's answer to each action, as the hook would dispatch it. */
function answer(action: RoundAction, verified = true): RoundEvent[] {
  switch (action.kind) {
    case "request":
      return [{ type: "sending" }, { type: "requested", treasureHandle: TREASURE }];
    case "open":
      return [{ type: "opened", square: 9, proof: PROOF, verified }];
    case "confirm":
      return [{ type: "sending" }, { type: "confirmed" }];
    case "publish":
      return [{ type: "sending" }, { type: "published" }];
    case "notify":
      return [{ type: "notified" }];
    case "sign-in":
      return [];
  }
}

/** Runs the state forward as the hook does, until it waits. Returns the actions carried out and the lines shown. */
function run(start: RoundActionState, f: RoundFacts, verified = true): { state: RoundActionState; did: string[]; lines: (string | null)[] } {
  let state = start;
  const did: string[] = [];
  const lines: (string | null)[] = [];
  for (let action = nextAction(state, f); action !== null; action = nextAction(state, f)) {
    did.push(action.kind);
    state = step(state, { type: "begin", action });
    lines.push(viewOf(state, f).step);
    for (const event of answer(action, verified)) state = step(state, event);
    if (action.kind === "sign-in") break;
  }
  return { state, did, lines };
}

test("nothing is sent on mount or on a re-render: only a press starts an action", () => {
  for (const stage of [1, 2, 3, 4] as const) {
    for (const engine of PHASES) {
      for (const wallet of [null, GUEST, ALICE]) {
        const f = facts(roundAt(stage), { engine, wallet });
        assert.equal(nextAction(initialRoundState, f), null);
        assert.deepEqual([viewOf(initialRoundState, f).phase, viewOf(initialRoundState, f).step, viewOf(initialRoundState, f).error], ["idle", null, null]);
      }
    }
  }
});

test("a reveal asks, opens, checks and saves, in that order, then tells the screen once", () => {
  const f = facts(roundAt(2));
  const pressed = press(initialRoundState, REVEAL, f);
  assert.equal(viewOf(pressed, f).phase, "revealing");
  const { state, did, lines } = run(pressed, f);
  assert.deepEqual(did, ["request", "open", "confirm", "notify"]);
  assert.deepEqual(lines, ["Asking for the reveal", "Opening the treasure", "Checking Zama's signatures", "Saving it on chain"]);
  assert.deepEqual([viewOf(state, f).phase, viewOf(state, f).step, nextAction(state, f)], ["done", null, null]);
  // A second press while one is working changes nothing.
  const working = step(pressed, { type: "begin", action: { kind: "request", roundId: 5n } });
  assert.equal(press(working, REVEAL, f), working);
  assert.equal(press(working, publish(11), facts(roundAt(3), { wallet: ALICE })), working);
});

test("the confirm carries exactly the square and proof the open returned, for this round", () => {
  const f = facts(roundAt(3));
  let state = press(initialRoundState, REVEAL, f);
  assert.deepEqual(nextAction(state, f), { kind: "open", roundId: 5n, treasureHandle: TREASURE });
  state = step(state, { type: "begin", action: nextAction(state, f)! });
  state = step(state, { type: "opened", square: 9, proof: PROOF, verified: true });
  assert.deepEqual(nextAction(state, f), { kind: "confirm", roundId: 5n, square: 9, proof: PROOF });
});

test("reveal while signed out makes one guest the engine's way, then reveals once both engines are between sends", () => {
  const signedOut = (engine: GamePhase) => facts(roundAt(2), { wallet: null, engine });
  let state = press(initialRoundState, REVEAL, signedOut("loading"));
  assert.deepEqual([viewOf(state, signedOut("loading")).phase, viewOf(state, signedOut("loading")).step], ["signing-in", "Making your guest wallet"]);
  assert.equal(nextAction(state, signedOut("loading")), null);
  assert.deepEqual(nextAction(state, signedOut("signed-out")), { kind: "sign-in" });
  state = step(state, { type: "begin", action: { kind: "sign-in" } });
  // Asked once: a re-render while the guest is being made does not ask again.
  assert.equal(nextAction(state, signedOut("signed-out")), null);
  state = step(state, { type: "engine", phase: "signing-in", signedIn: false });
  state = step(state, { type: "engine", phase: "busy", signedIn: true });

  for (const engine of PHASES) {
    const expected = IDLE.includes(engine) ? "request" : undefined;
    assert.equal(nextAction(state, facts(roundAt(2), { engine }))?.kind, expected, engine);
  }
  assert.equal(nextAction(state, facts(roundAt(2), { islandSending: true })), null);
  const { did, state: done } = run(state, facts(roundAt(2)));
  assert.deepEqual(did, ["request", "open", "confirm", "notify"]);
  assert.equal(viewOf(done, facts(roundAt(2))).phase, "done");
});

test("a guest that never arrives fails with a fixed line, and retry asks for a guest again", () => {
  const signedOut = facts(roundAt(2), { wallet: null, engine: "signed-out" });
  let state = press(initialRoundState, REVEAL, signedOut);
  state = step(state, { type: "begin", action: { kind: "sign-in" } });
  state = step(state, { type: "engine", phase: "signing-in", signedIn: false });
  state = step(state, { type: "engine", phase: "signed-out", signedIn: false });
  assert.deepEqual(viewOf(state, signedOut).error, { code: "guest-failed", message: "Signing in as a guest did not work. Try again." });
  assert.equal(nextAction(state, signedOut), null);
  state = press(state, RETRY, signedOut);
  assert.deepEqual([viewOf(state, signedOut).error, nextAction(state, signedOut)], [null, { kind: "sign-in" }]);
});

test("a reveal is refused without a send while the round is open or the wait is not over, and does nothing once revealed", () => {
  const open = press(initialRoundState, REVEAL, facts(roundAt(1)));
  assert.deepEqual([open.error, open.run], [{ code: "NotSettled", message: "This round is still being played." }, null]);

  const early = facts(roundAt(2, { readAt: 1_056n }));
  assert.equal(viewOf(initialRoundState, early).canReveal, false);
  assert.deepEqual(press(initialRoundState, REVEAL, early).error, { code: "too-early", message: "The treasure opens in about 8 minutes." });
  assert.deepEqual(press(initialRoundState, REVEAL, facts(roundAt(2, { readAt: 1_093n }))).error, { code: "too-early", message: "The treasure opens in about a minute." });
  // The wait ends at revealAt by the block the round was read at.
  assert.equal(viewOf(initialRoundState, facts(roundAt(2, { readAt: 1_096n }))).canReveal, true);
  assert.equal(viewOf(initialRoundState, facts(roundAt(3))).canReveal, true);
  assert.equal(viewOf(initialRoundState, facts(roundAt(4))).canReveal, false);
  assert.equal(press(initialRoundState, REVEAL, facts(roundAt(4))), initialRoundState);

  // A retry after the wait reads the round again and goes ahead.
  const later = press(press(initialRoundState, REVEAL, early), RETRY, facts(roundAt(2)));
  assert.deepEqual([later.error, nextAction(later, facts(roundAt(2)))?.kind], [null, "request"]);
});

test("an unverified open fails with unverified and no confirm is ever asked for", () => {
  const f = facts(roundAt(3));
  const { state, did } = run(press(initialRoundState, REVEAL, f), f, false);
  assert.deepEqual(did, ["open"]);
  assert.deepEqual(viewOf(state, f).error, { code: "unverified", message: "Zama's signatures did not check out, so the treasure was not saved." });
  assert.equal(viewOf(state, f).phase, "failed");
});

test("a publish names its book and is sent only by that book's player, once the reveal is asked for", () => {
  const alice = (stage: 1 | 2 | 3 | 4) => facts(roundAt(stage), { wallet: ALICE });
  assert.deepEqual(viewOf(initialRoundState, alice(3)).canPublish, [11]);
  assert.deepEqual(viewOf(initialRoundState, alice(4)).canPublish, [11]);
  assert.deepEqual(viewOf(initialRoundState, alice(2)).canPublish, []);
  assert.deepEqual(viewOf(initialRoundState, facts(roundAt(4), { wallet: BOB })).canPublish, [13]);
  assert.deepEqual(viewOf(initialRoundState, facts(roundAt(4))).canPublish, []);
  assert.deepEqual(viewOf(initialRoundState, facts(roundAt(4), { wallet: null })).canPublish, []);
  // Letter case never decides who the player is.
  assert.deepEqual(viewOf(initialRoundState, facts(roundAt(4), { wallet: ALICE.toUpperCase().replace("0X", "0x") as Address })).canPublish, [11]);

  const refused = (f: RoundFacts, bookId: number) => press(initialRoundState, publish(bookId), f);
  assert.deepEqual([refused(alice(4), 13).error, refused(alice(4), 13).run], [{ code: "not-player", message: "Only this book's player can publish it." }, null]);
  assert.deepEqual(refused(facts(roundAt(4), { wallet: null }), 11).error?.code, "not-player");
  assert.deepEqual(refused(alice(2), 11).error, { code: "NotRevealed", message: "You can publish once the round's treasure is being revealed." });
  assert.deepEqual(refused(alice(4), 99).error, { code: "UnknownBook", message: "That book is not in this round." });
  assert.equal(refused(alice(4), 12), initialRoundState);

  const pressed = press(initialRoundState, publish(11), alice(4));
  assert.deepEqual([viewOf(pressed, alice(4)).phase, viewOf(pressed, alice(4)).publishing, viewOf(pressed, alice(4)).step], ["publishing", 11, "Publishing your book"]);
  assert.deepEqual(nextAction(pressed, alice(4)), { kind: "publish", bookId: 11 });
  assert.equal(nextAction(pressed, { ...alice(4), islandSending: true }), null);
  assert.equal(nextAction(pressed, { ...alice(4), engine: "busy" }), null);
  const { state, did } = run(pressed, alice(4));
  assert.deepEqual(did, ["publish", "notify"]);
  assert.deepEqual([viewOf(state, alice(4)).phase, viewOf(state, alice(4)).publishing], ["done", null]);
});

test("a failed send keeps its fixed message, and retry repeats that step with what earlier steps already did", () => {
  const f = facts(roundAt(2));
  let state = press(initialRoundState, REVEAL, f);
  for (const kind of ["request", "open"] as const) {
    const action = nextAction(state, f)!;
    assert.equal(action.kind, kind);
    state = step(state, { type: "begin", action });
    for (const event of answer(action)) state = step(state, event);
  }
  const confirm = nextAction(state, f)!;
  state = step(state, { type: "begin", action: confirm });
  state = step(state, { type: "failed", action: confirm, code: "busy", message: "The network is busy right now." });
  assert.deepEqual([viewOf(state, f).phase, viewOf(state, f).error, nextAction(state, f)], ["failed", { code: "busy", message: "The network is busy right now." }, null]);
  state = press(state, RETRY, f);
  assert.deepEqual(nextAction(state, f), { kind: "confirm", roundId: 5n, square: 9, proof: PROOF });

  // A publish the chain refuses for the wrong player gets this page's own line, and retry asks for the same book.
  const alice = facts(roundAt(4), { wallet: ALICE });
  let publishing = press(initialRoundState, publish(11), alice);
  const action = nextAction(publishing, alice)!;
  publishing = step(publishing, { type: "begin", action });
  publishing = step(publishing, { type: "failed", action, code: "NotPlayer", message: "Only this book's player can do that." });
  assert.deepEqual(viewOf(publishing, alice).error, { code: "not-player", message: "Only this book's player can publish it." });
  assert.deepEqual(nextAction(press(publishing, RETRY, alice), alice), { kind: "publish", bookId: 11 });

  // A failure that answers nothing in flight changes nothing.
  assert.equal(step(initialRoundState, { type: "failed", action, code: "busy", message: "x" }), initialRoundState);
});
