// The game machine's rules, driven event by event with a scripted chain in place of the network.
// Not covered here: actions.ts and the hook, which talk to Sepolia, Privy and Zama's relayer; full hunts played
// from a real browser prove those on the live chain.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Action,
  type GameEvent,
  type GameState,
  type Loaded,
  type LoadedHunt,
  type Press,
  PAD_WAIT_MAX_MS,
  PAD_WAIT_MIN_MS,
  initialState,
  nextAction,
  padWaitFrom,
  phaseOf,
  step,
  viewOf,
} from "./machine.ts";
import * as machine from "./machine.ts";

const PLAYER = "0x00000000000000000000000000000000000000aa";
const PRIZES = [100_000_000n, 25_000_000n, 10_000_000n, 6_000_000n, 3_000_000n, 1_000_000n] as const;
const handle = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as `0x${string}`;

function signedIn(loaded: Partial<Loaded> = {}): GameState {
  let s = step(initialState, { type: "auth", status: "signed-in", player: PLAYER, isGuest: true });
  s = step(s, { type: "sdk", ready: true });
  s = step(s, { type: "permit-known", has: true });
  const load = nextAction(s);
  assert.deepEqual(load, { kind: "load" });
  s = step(s, { type: "begin", action: load! });
  return step(s, {
    type: "loaded",
    loaded: { paused: false, startCount: 1, outfittedSinceLastStart: false, prizes: PRIZES, digWindow: 300n, latestBlock: 1_000n, pendingClaims: [], hunt: null, ...loaded },
  });
}

type Chain = {
  clues: number[];
  paid?: boolean;
  deferred?: boolean;
  finishErrors?: { code: string; resend: boolean }[];
  digErrors?: Record<number, string>;
  payout?: bigint;
};

type Log = { action: Action; at: bigint }[];

/**
 * Answers every action the engine asks for, the way the chain and the relayer would, until it waits, or for at
 * most `actions` actions when that is given.
 */
function drive(start: GameState, chain: Chain, log: Log = [], actions?: number): GameState {
  let s = start;
  for (let n = 0; n < (actions ?? 200); n++) {
    const action = nextAction(s);
    if (action === null) return s;
    log.push({ action, at: s.latestBlock ?? 0n });
    s = step(s, { type: "begin", action });
    s = step(s, answer(s, action, chain));
  }
  if (actions !== undefined) return s;
  throw new Error("the engine never settled");
}

function answer(s: GameState, action: Action, chain: Chain): GameEvent {
  const block = (s.latestBlock ?? 1_000n) + 1n;
  switch (action.kind) {
    case "load":
      return { type: "loaded", loaded: { paused: false, startCount: s.startCount ?? 0, outfittedSinceLastStart: s.outfittedSinceLastStart, prizes: PRIZES, digWindow: 300n, latestBlock: block, pendingClaims: [], hunt: null } };
    case "permit":
      return { type: "permit-granted" };
    case "outfit":
      return { type: "outfitted", block };
    case "start":
      return { type: "started", huntId: 7n, paid: chain.paid ?? true, block };
    case "dig": {
      const index = s.hunt!.digs.length;
      const code = chain.digErrors?.[index];
      if (code !== undefined) {
        delete chain.digErrors![index];
        return { type: "failed", action, code, message: "fixed", resend: false };
      }
      return { type: "dug", index, square: action.square, squareHandle: handle(100 + index), clueHandle: handle(200 + index), hash: handle(300 + index), block };
    }
    case "draw-wait":
      return { type: "wait-drawn", ms: padWaitFrom(123_456_789) };
    case "wait":
      return { type: "waited" };
    case "finish": {
      const failure = chain.finishErrors?.shift();
      if (failure !== undefined) return { type: "failed", action, code: failure.code, message: "fixed", resend: failure.resend };
      return { type: "finished", huntId: action.huntId, deferred: chain.deferred ?? false, payoutHandle: chain.deferred ? null : handle(900), block };
    }
    case "claim":
      return { type: "claimed", huntId: action.huntId, alreadyPaid: false, payoutHandle: handle(901), block };
    case "open":
      if (action.value.kind === "clue") return { type: "opened", value: action.value, amount: BigInt(chain.clues[action.value.index]!) };
      if (action.value.kind === "payout") return { type: "opened", value: action.value, amount: chain.payout ?? s.result!.prize };
      return { type: "opened", value: action.value, amount: 100_000_000n };
  }
}

function press(s: GameState, p: Press): GameState {
  return step(s, { type: "press", press: p });
}

/** Starts a hunt and plays `played` squares, answering the chain from `chain`. */
function playHunt(chain: Chain, played: number[], log: Log = [], from = signedIn()): GameState {
  let s = drive(press(from, { kind: "start" }), chain, log);
  for (const square of played) {
    if (viewOf(s).phase !== "digging" && viewOf(s).phase !== "needs-square") break;
    s = drive(press(s, { kind: "dig", square }), chain, log);
  }
  return s;
}

const digs = (log: Log) => log.filter((entry) => entry.action.kind === "dig").map((entry) => entry.action as Extract<Action, { kind: "dig" }>);
const kinds = (log: Log) => log.map((entry) => entry.action.kind);

for (const hitAt of [0, 2, 5]) {
  test(`a hit on dig ${hitAt + 1} pads the rest with the hit square, finishes alone and pays prizeForDig(${hitAt})`, () => {
    const clues = [1, 2, 3, 4, 2, 1].map((clue, index) => (index === hitAt ? 5 : clue));
    const log: Log = [];
    const played = [10, 20, 30, 40, 50, 60].slice(0, hitAt + 1);
    const s = playHunt({ clues }, played, log);
    const all = digs(log);
    assert.equal(all.length, 6);
    assert.deepEqual(all.slice(0, hitAt + 1).map((d) => d.padding), played.map(() => false));
    for (const pad of all.slice(hitAt + 1)) {
      assert.equal(pad.padding, true);
      assert.equal(pad.square, played[hitAt]);
    }
    const order = kinds(log);
    assert.equal(order.filter((k) => k === "finish").length, 1);
    assert.equal(order.lastIndexOf("dig") < order.indexOf("finish"), true, "no dig after the finish");
    assert.equal(order.filter((k) => k === "wait").length, 5 - hitAt, "one random wait before each padding dig");
    const view = viewOf(s);
    assert.equal(view.phase, "finished");
    assert.deepEqual(view.result, { huntId: 7n, paid: true, prize: PRIZES[hitAt], payout: PRIZES[hitAt] });
    assert.equal(view.balance, 100_000_000n, "the balance is opened again after the result");
  });
}

for (const stopAfter of [1, 5]) {
  test(`a stop after dig ${stopAfter} re-digs the last square until six digs, then finishes with prize 0`, () => {
    const log: Log = [];
    const played = [11, 22, 33, 44, 55].slice(0, stopAfter);
    let s = playHunt({ clues: [0, 1, 2, 1, 0, 1] }, played, log);
    assert.equal(viewOf(s).phase, "digging");
    assert.equal(viewOf(s).hunt!.canStop, true);
    s = drive(press(s, { kind: "stop" }), { clues: [0, 1, 2, 1, 0, 1] }, log);
    const all = digs(log);
    assert.equal(all.length, 6);
    for (const pad of all.slice(stopAfter)) {
      assert.equal(pad.padding, true);
      assert.equal(pad.square, played[stopAfter - 1]);
    }
    assert.deepEqual(viewOf(s).result, { huntId: 7n, paid: true, prize: 0n, payout: 0n });
  });
}

test("stop is offered only after the first dig and never after a hit", () => {
  let s = drive(press(signedIn(), { kind: "start" }), { clues: [5] });
  assert.equal(viewOf(s).hunt!.canStop, false);
  const unchanged = press(s, { kind: "stop" });
  assert.equal(unchanged.hunt!.stopped, false);
  s = step(s, { type: "press", press: { kind: "dig", square: 3 } });
  const action = nextAction(s)!;
  s = step(step(s, { type: "begin", action }), { type: "dug", index: 0, square: 3, squareHandle: handle(1), clueHandle: handle(2), hash: handle(3), block: 1_010n });
  s = step(step(s, { type: "begin", action: nextAction(s)! }), { type: "opened", value: { kind: "clue", index: 0, handle: handle(2) }, amount: 5n });
  assert.equal(viewOf(s).hunt!.canStop, false);
  assert.equal(viewOf(s).phase, "padding");
});

test("padding waits 4 to 12 seconds before each padding dig, drawn outside the machine", () => {
  for (const word of [0, 1, 8_000, 8_001, 4_294_967_295]) {
    const ms = padWaitFrom(word);
    assert.ok(ms >= PAD_WAIT_MIN_MS && ms <= PAD_WAIT_MAX_MS, `${ms}`);
  }
  const log: Log = [];
  playHunt({ clues: [5, 0, 0, 0, 0, 0] }, [9], log);
  const actions = log.map((entry) => entry.action);
  let pads = 0;
  actions.forEach((action, i) => {
    if (action.kind !== "dig" || !action.padding) return;
    pads++;
    const wait = actions[i - 1]!;
    assert.equal(wait.kind, "wait");
    assert.equal(actions[i - 2]!.kind, "draw-wait");
    assert.ok(wait.kind === "wait" && wait.ms >= PAD_WAIT_MIN_MS && wait.ms <= PAD_WAIT_MAX_MS);
  });
  assert.equal(pads, 5);
});

test("the dig window closing mid-padding stops the padding and finishes with fewer digs", () => {
  const chain = { clues: [1, 1, 1, 1, 1, 1] };
  let s = playHunt(chain, [5, 6]);
  s = press(s, { kind: "stop" });
  let a = nextAction(s)!;
  assert.equal(a.kind, "draw-wait");
  s = step(step(s, { type: "begin", action: a }), answer(s, a, chain));
  s = step(s, { type: "block", number: s.hunt!.deadlineBlock - 1n });
  a = nextAction(s)!;
  assert.deepEqual(a, { kind: "finish", huntId: 7n, resend: false });
  s = drive(s, chain);
  assert.equal(viewOf(s).phase, "finished");
  assert.equal(viewOf(s).hunt!.digs.length, 2);
});

test("a dig that reverts DigWindowClosed during padding goes straight to the finish", () => {
  const chain: Chain = { clues: [1, 1, 1, 1, 1, 1], digErrors: { 2: "DigWindowClosed" } };
  const log: Log = [];
  let s = playHunt(chain, [5, 6], log);
  s = drive(press(s, { kind: "stop" }), chain, log);
  const order = kinds(log);
  assert.equal(order.at(-3), "finish");
  assert.equal(viewOf(s).phase, "finished");
  assert.equal(viewOf(s).hunt!.digs.length, 2);
  assert.equal(viewOf(s).error, null);
});

test("a stopped hunt whose last square this device never kept waits in needs-square and pads nothing", () => {
  const hunt: LoadedHunt = {
    id: 7n,
    stage: 1,
    startBlock: 990n,
    deadlineBlock: 1_290n,
    digs: [
      { square: 4, squareHandle: handle(1), clueHandle: handle(2) },
      { square: null, squareHandle: handle(3), clueHandle: handle(4) },
    ],
    stopped: true,
  };
  const chain = { clues: [1, 2, 0, 0, 0, 0] };
  const log: Log = [];
  let s = drive(signedIn({ hunt }), chain, log);
  assert.equal(viewOf(s).phase, "needs-square");
  assert.equal(nextAction(s), null);
  assert.equal(digs(log).length, 0);
  s = drive(press(s, { kind: "dig", square: 77 }), chain, log);
  const all = digs(log);
  assert.equal(all[0]!.padding, false);
  assert.deepEqual(all.slice(1).map((d) => [d.padding, d.square]), [[true, 77], [true, 77], [true, 77]]);
  assert.equal(viewOf(s).phase, "finished");
});

test("an unpaid hunt reads clue 7 on every dig and wins nothing", () => {
  const chain: Chain = { clues: [7, 7, 7, 7, 7, 7], paid: false };
  let s = playHunt(chain, [1, 2]);
  assert.equal(viewOf(s).hunt!.paid, false);
  s = drive(press(s, { kind: "stop" }), chain);
  assert.deepEqual(viewOf(s).result, { huntId: 7n, paid: false, prize: 0n, payout: 0n });
  assert.equal(viewOf(s).status, "This hunt was not paid, so it could not win");
});

test("a deferred payout is claimed by itself after the finish, then opened", () => {
  const chain: Chain = { clues: [5, 0, 0, 0, 0, 0], deferred: true };
  const log: Log = [];
  const s = playHunt(chain, [42], log);
  const order = kinds(log);
  const finishAt = order.indexOf("finish");
  assert.equal(order[finishAt + 1], "claim");
  assert.deepEqual(viewOf(s).pendingClaims, []);
  assert.deepEqual(viewOf(s).result, { huntId: 7n, paid: true, prize: PRIZES[0], payout: PRIZES[0] });
});

test("a payout left waiting by an earlier hunt is claimed on load, before any start", () => {
  const log: Log = [];
  let s = drive(signedIn({ pendingClaims: [3n] }), { clues: [] }, log);
  assert.deepEqual(kinds(log), ["claim"]);
  assert.deepEqual(viewOf(s).pendingClaims, []);
  s = drive(s, { clues: [] }, log);
  assert.equal(kinds(log).length, 1, "a claim is sent once per visit");
});

test("a finish that reverts PayoutOutOfGas is sent again on its own once, then succeeds", () => {
  const chain: Chain = { clues: [5, 0, 0, 0, 0, 0], finishErrors: [{ code: "PayoutOutOfGas", resend: true }] };
  const log: Log = [];
  const s = playHunt(chain, [8], log);
  const finishes = log.filter((entry) => entry.action.kind === "finish").map((entry) => entry.action);
  assert.deepEqual(finishes, [
    { kind: "finish", huntId: 7n, resend: false },
    { kind: "finish", huntId: 7n, resend: true },
  ]);
  assert.equal(viewOf(s).phase, "finished");
});

test("a finish that fails twice waits for the player, then retry sends it again", () => {
  const chain: Chain = {
    clues: [5, 0, 0, 0, 0, 0],
    finishErrors: [
      { code: "PayoutOutOfCompute", resend: true },
      { code: "PayoutOutOfCompute", resend: true },
    ],
  };
  let s = playHunt(chain, [8]);
  assert.equal(viewOf(s).phase, "finishing");
  assert.equal(nextAction(s), null);
  assert.deepEqual(viewOf(s).error, { code: "PayoutOutOfCompute", message: "Closing your hunt did not go through. Try again in a minute." });
  s = drive(press(s, { kind: "retry" }), chain);
  assert.equal(viewOf(s).phase, "finished");
});

test("the start-count rule sends the outfit before a start only at a multiple of 20", () => {
  for (const [count, expected] of [
    [0, ["outfit", "start"]],
    [5, ["start"]],
    [20, ["outfit", "start"]],
    [21, ["start"]],
  ] as const) {
    const log: Log = [];
    drive(press(signedIn({ startCount: count }), { kind: "start" }), { clues: [] }, log);
    assert.deepEqual(kinds(log), expected, `count ${count}`);
  }
});

test("a reload after the rule's outfit does not outfit again", () => {
  const log: Log = [];
  let s = signedIn({ startCount: 0, outfittedSinceLastStart: false });
  s = press(s, { kind: "start" });
  const outfit = nextAction(s)!;
  assert.equal(outfit.kind, "outfit");
  s = step(step(s, { type: "begin", action: outfit }), { type: "outfitted", block: 1_001n });
  // The page reloads before the start goes out: the chain now shows an Outfitted log after the last start.
  const reloaded = signedIn({ startCount: 0, outfittedSinceLastStart: true });
  drive(press(reloaded, { kind: "start" }), { clues: [] }, log);
  assert.deepEqual(kinds(log), ["start"]);
});

test("count 20 with an outfit after hunt 20's start does not outfit, and without one it does", () => {
  const withOutfit: Log = [];
  drive(press(signedIn({ startCount: 20, outfittedSinceLastStart: true }), { kind: "start" }), { clues: [] }, withOutfit);
  assert.deepEqual(kinds(withOutfit), ["start"]);
  const without: Log = [];
  drive(press(signedIn({ startCount: 20, outfittedSinceLastStart: false }), { kind: "start" }), { clues: [] }, without);
  assert.deepEqual(kinds(without), ["outfit", "start"]);
});

test("after a start the next multiple of 20 needs a fresh outfit again", () => {
  const log: Log = [];
  let s = drive(press(signedIn({ startCount: 19, outfittedSinceLastStart: true }), { kind: "start" }), { clues: [] }, log);
  assert.deepEqual(kinds(log), ["start"]);
  assert.equal(s.startCount, 20);
  s = { ...s, hunt: null, result: { huntId: 7n, paid: true, prize: 0n, deferred: false, payoutHandle: null, payoutBlock: null, payout: 0n } };
  const next: Log = [];
  drive(press(s, { kind: "start" }), { clues: [] }, next);
  assert.equal(kinds(next)[0], "outfit");
});

test("claims come only from deferred finishes without a claim", () => {
  const waiting = machine.waitingPayouts(
    [
      { huntId: 1n, deferred: false },
      { huntId: 2n, deferred: true },
      { huntId: 3n, deferred: true },
      { huntId: 4n, deferred: true },
    ],
    [3n, 9n],
  );
  assert.deepEqual(waiting, [2n, 4n]);
  assert.deepEqual(machine.waitingPayouts([], [1n]), []);
});

test("a balance that runs low never triggers an outfit by itself", () => {
  let s = signedIn({ startCount: 3 });
  s = step(s, { type: "begin", action: { kind: "open", value: { kind: "balance", afterBlock: null } } });
  s = step(s, { type: "opened", value: { kind: "balance", afterBlock: null }, amount: 0n });
  assert.equal(nextAction(s), null);
});

test("try again after a failed balance open asks for the balance again, and only then", () => {
  const open = { kind: "open", value: { kind: "balance", afterBlock: null } } as const;
  let s = signedIn({ startCount: 3 });
  s = press(s, { kind: "show-private" });
  s = step(step(s, { type: "begin", action: open }), { type: "failed", action: open, code: "sealed", message: "fixed", resend: false });
  assert.equal(nextAction(s), null);
  s = press(s, { kind: "retry" });
  assert.equal(s.error, null);
  assert.deepEqual(nextAction(s), open);
  s = step(step(s, { type: "begin", action: open }), { type: "opened", value: open.value, amount: 5n });
  s = press(s, { kind: "retry" });
  assert.equal(nextAction(s), null);
});

test("after a hit every moment until the finish reads as padding, so the screen never offers a dig", () => {
  const chain: Chain = { clues: [2, 5, 0, 0, 0, 0] };
  let s = playHunt(chain, [10]);
  s = press(s, { kind: "dig", square: 11 });
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const action = nextAction(s);
    if (action === null) break;
    s = step(s, { type: "begin", action });
    if (viewOf(s).hunt?.hitIndex != null) seen.add(phaseOf(s));
    s = step(s, answer(s, action, chain));
    if (viewOf(s).hunt?.hitIndex != null) seen.add(phaseOf(s));
  }
  assert.equal(viewOf(s).hunt?.digs.length, 6);
  assert.deepEqual([...seen].filter((p) => p !== "padding" && p !== "finishing" && p !== "finished"), []);
});

test("a landed dig's view carries what the chain holds: its square and clue handles and its transaction", () => {
  const s = playHunt({ clues: [2, 2, 2, 2, 2, 2] }, [9]);
  const dig = viewOf(s).hunt!.digs[0]!;
  assert.equal(dig.squareHandle, handle(100));
  assert.equal(dig.clueHandle, handle(200));
  assert.equal(dig.txHash, handle(300));
});

test("every played and padding dig is its own action, and a new one waits for the last clue to open", () => {
  const log: Log = [];
  playHunt({ clues: [1, 5, 0, 0, 0, 0] }, [1, 2], log);
  const order = kinds(log).filter((k) => k === "dig" || k === "open");
  for (let i = 0; i < order.length - 1; i++) {
    if (order[i] === "dig") assert.equal(order[i + 1], "open", "each dig's clue opens before the next action");
  }
});

test("resume after a reload, at every phase", () => {
  const base = { id: 7n, stage: 1, startBlock: 990n, deadlineBlock: 1_290n, stopped: false };
  const dug = (squares: (number | null)[]) => squares.map((square, i) => ({ square, squareHandle: handle(10 + i), clueHandle: handle(20 + i) }));

  assert.equal(phaseOf(signedIn()), "ready");
  assert.equal(phaseOf(signedIn({ paused: true })), "paused");

  let s = drive(signedIn({ hunt: { ...base, digs: [] } }), { clues: [] });
  assert.equal(phaseOf(s), "digging");

  s = drive(signedIn({ hunt: { ...base, digs: dug([3, 4]) } }), { clues: [1, 2] });
  assert.equal(phaseOf(s), "digging");
  assert.deepEqual(viewOf(s).hunt!.digs.map((d) => [d.square, d.clue, d.status]), [[3, 1, "done"], [4, 2, "done"]]);

  const afterHit: Log = [];
  s = drive(signedIn({ hunt: { ...base, digs: dug([3, 4]) } }), { clues: [5, 1, 0, 0, 0, 0] }, afterHit);
  assert.deepEqual(digs(afterHit).map((d) => [d.padding, d.square]), [[true, 3], [true, 3], [true, 3], [true, 3]]);

  const afterStop: Log = [];
  s = drive(signedIn({ hunt: { ...base, digs: dug([3, 4, 9]), stopped: true } }), { clues: [1, 1, 1, 0, 0, 0] }, afterStop);
  assert.deepEqual(digs(afterStop).map((d) => d.square), [9, 9, 9]);

  s = drive(signedIn({ hunt: { ...base, digs: dug([3, null]), stopped: true } }), { clues: [1, 1] });
  assert.equal(phaseOf(s), "needs-square");

  const full: Log = [];
  s = drive(signedIn({ hunt: { ...base, digs: dug([1, 1, 1, 1, 1, 1]) } }), { clues: [5, 0, 0, 0, 0, 0] }, full);
  assert.equal(kinds(full).filter((k) => k === "finish").length, 1);
  assert.equal(digs(full).length, 0);

  const late: Log = [];
  s = drive(signedIn({ latestBlock: 1_289n, hunt: { ...base, digs: dug([2]) } }), { clues: [3] }, late);
  assert.equal(kinds(late).includes("finish"), true);
  assert.equal(digs(late).length, 0);

  const waiting: Log = [];
  s = drive(signedIn({ pendingClaims: [2n, 5n] }), { clues: [] }, waiting);
  assert.deepEqual(kinds(waiting), ["claim", "claim"]);
});

test("sealed clues wait for the player's retry before padding or finishing", () => {
  let s = drive(press(signedIn(), { kind: "start" }), { clues: [5] });
  s = drive(press(s, { kind: "dig", square: 1 }), { clues: [5] }, [], 1);
  const open = nextAction(s)!;
  assert.equal(open.kind, "open");
  s = step(step(s, { type: "begin", action: open }), { type: "failed", action: open, code: "sealed", message: "Your clue is sealed on chain. Try opening it again.", resend: false });
  assert.equal(nextAction(s), null);
  assert.equal(viewOf(s).hunt!.digs[0]!.status, "sealed");
  s = press(s, { kind: "retry" });
  assert.deepEqual(nextAction(s), open);
});

test("a different account drops every opened value and the hunt", () => {
  let s = playHunt({ clues: [1, 1, 1, 1, 1, 1] }, [1]);
  s = step(s, { type: "auth", status: "signed-in", player: "0x00000000000000000000000000000000000000bb", isGuest: true });
  assert.equal(s.hunt, null);
  assert.equal(s.balance, null);
  assert.equal(s.hasPermit, false);
  assert.equal(phaseOf(s), "loading");
});
