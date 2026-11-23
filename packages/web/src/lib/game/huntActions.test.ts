// The reveal and publish rules of the check page, driven event by event with scripted answers in place of the
// network. Not covered here: the hook in useHuntActions.ts, Privy's guest sign-in and the sends themselves, which
// talk to Sepolia, Privy and Zama's relayer; those were proven separately, in a real browser on the live chain.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Hex } from "viem";
import type { GamePhase } from "./machine.ts";
import type { HuntChain } from "./reveal.ts";
import { type HuntAction, type HuntActionState, type HuntEvent, type HuntFacts, initialHuntState, nextAction, step, viewOf } from "./huntActions.ts";

const PLAYER = "0x00000000000000000000000000000000000000aa";
const GUEST = "0x00000000000000000000000000000000000000bb";
const handle = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const TREASURE = handle(1);
const PROOF: Hex = "0x01abcdef";
const PHASES: GamePhase[] = ["loading", "signed-out", "signing-in", "ready", "starting", "digging", "busy", "padding", "needs-square", "finishing", "finished", "paused"];

const LINES = {
  guest: "Making your guest wallet",
  request: "Asking for the reveal",
  open: "Opening the treasure",
  check: "Checking Zama's signatures",
  save: "Saving it on chain",
  publish: "Publishing your hunt",
};

function chainAt(stage: 1 | 2 | 3 | 4, more: Partial<HuntChain> = {}): HuntChain {
  return {
    huntId: 17n,
    player: PLAYER,
    stage,
    digs: 1,
    finishBlock: stage === 1 ? 0n : 1_000n,
    published: false,
    clearTreasure: stage === 4 ? 9 : null,
    handles: { treasure: TREASURE, paid: handle(2), winnings: handle(3), squares: [handle(0x10)], clues: [handle(0x20)] },
    readAt: 1_200n,
    revealAt: stage === 1 ? null : 1_096n,
    dugTxs: [],
    ...more,
  };
}

const facts = (chain: HuntChain, engine: GamePhase = "ready", wallet: string | null = GUEST): HuntFacts => ({ chain, engine, wallet: wallet as HuntFacts["wallet"] });
const press = (s: HuntActionState, kind: "reveal" | "publish" | "retry", f: HuntFacts) => step(s, { type: "press", press: kind, facts: f });

/** The chain's and the relayer's answer to each action, as the hook would dispatch it. */
function answer(action: HuntAction, verified = true): HuntEvent[] {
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
      throw new Error("a sign-in is answered by the engine, not by drive()");
  }
}

/** Runs every action the reducer asks for until it waits, and returns the actions with the step line each one showed. */
function drive(start: HuntActionState, f: HuntFacts, verified = true) {
  let s = start;
  const actions: HuntAction[] = [];
  const lines: (string | null)[] = [];
  for (let n = 0; n < 20; n++) {
    const action = nextAction(s, f);
    if (action === null) break;
    actions.push(action);
    s = step(s, { type: "begin", action });
    lines.push(viewOf(s, f).step);
    for (const event of answer(action, verified)) {
      s = step(s, event);
      if (event.type === "sending") lines.push(viewOf(s, f).step);
    }
  }
  return { s, actions, kinds: actions.map((a) => a.kind), lines };
}

test("nothing is sent on mount or on a re-render: only a press starts an action", () => {
  for (const stage of [1, 2, 3, 4] as const) {
    for (const engine of PHASES) {
      for (const wallet of [null, GUEST, PLAYER]) {
        let s = initialHuntState;
        const f = facts(chainAt(stage), engine, wallet);
        assert.equal(nextAction(s, f), null);
        s = step(s, { type: "engine", phase: engine, signedIn: wallet !== null });
        assert.equal(nextAction(s, f), null);
        const view = viewOf(s, f);
        assert.equal(view.phase, "idle");
        assert.equal(view.step, null);
        assert.equal(view.error, null);
      }
    }
  }
});

test("reveal while signed out makes one guest the engine's way, then reveals once the engine is between sends", () => {
  const stage2 = chainAt(2);
  let s = press(initialHuntState, "reveal", facts(stage2, "loading", null));
  assert.equal(viewOf(s, facts(stage2, "loading", null)).phase, "signing-in");
  assert.equal(viewOf(s, facts(stage2, "loading", null)).step, LINES.guest);
  // The engine's playAsGuest does nothing until Privy can make the wallet, which the engine shows as signed-out.
  assert.equal(nextAction(s, facts(stage2, "loading", null)), null);

  const signedOut = facts(stage2, "signed-out", null);
  assert.deepEqual(nextAction(s, signedOut), { kind: "sign-in" });
  s = step(s, { type: "begin", action: { kind: "sign-in" } });
  assert.equal(nextAction(s, signedOut), null, "one guest only");
  s = step(s, { type: "engine", phase: "signed-out", signedIn: false });
  s = step(s, { type: "engine", phase: "signing-in", signedIn: false });
  assert.equal(nextAction(s, facts(stage2, "signing-in", null)), null);

  // The wallet exists but the engine is still loading the guest's game: it may claim or resume first.
  s = step(s, { type: "engine", phase: "loading", signedIn: true });
  assert.equal(nextAction(s, facts(stage2, "loading", GUEST)), null);
  assert.equal(viewOf(s, facts(stage2, "loading", GUEST)).phase, "signing-in");
  for (const busy of ["busy", "finishing", "padding", "starting"] as const) assert.equal(nextAction(s, facts(stage2, busy, GUEST)), null, busy);

  const ready = facts(stage2, "ready", GUEST);
  const first = nextAction(s, ready);
  assert.deepEqual(first, { kind: "request", huntId: 17n });
  s = step(s, { type: "begin", action: first! });
  assert.equal(viewOf(s, ready).phase, "revealing");
  assert.equal(viewOf(s, ready).step, LINES.request);
  assert.equal(nextAction(s, ready), null, "nothing else while the request is out");
  s = press(s, "reveal", ready);
  assert.equal(nextAction(s, ready), null, "a second press while working changes nothing");

  for (const event of answer(first!)) s = step(s, event);
  const rest = drive(s, ready);
  assert.deepEqual(rest.kinds, ["open", "confirm", "notify"]);
  assert.deepEqual(rest.actions[1], { kind: "confirm", huntId: 17n, square: 9, proof: PROOF });
  assert.deepEqual(rest.lines, [LINES.open, LINES.check, LINES.save, LINES.save]);
  const done = viewOf(rest.s, ready);
  assert.equal(done.phase, "done");
  assert.equal(done.step, null);
  assert.equal(done.isPlayer, false);
  assert.equal(nextAction(rest.s, ready), null);
});

test("a guest that never arrives fails with the engine's fixed line, and retry asks for a guest again", () => {
  const signedOut = facts(chainAt(2), "signed-out", null);
  let s = press(initialHuntState, "reveal", signedOut);
  s = step(s, { type: "begin", action: { kind: "sign-in" } });
  s = step(s, { type: "engine", phase: "signing-in", signedIn: false });
  s = step(s, { type: "engine", phase: "signed-out", signedIn: false });
  const view = viewOf(s, signedOut);
  assert.equal(view.phase, "failed");
  assert.deepEqual(view.error, { code: "guest-failed", message: "Signing in as a guest did not work. Try again." });
  assert.equal(nextAction(s, signedOut), null);
  s = press(s, "retry", signedOut);
  assert.equal(viewOf(s, signedOut).phase, "signing-in");
  assert.deepEqual(nextAction(s, signedOut), { kind: "sign-in" });
});

test("stage 3 skips the request and opens the treasure handle storage holds", () => {
  const stage3 = facts(chainAt(3), "ready", GUEST);
  const run = drive(press(initialHuntState, "reveal", stage3), stage3);
  assert.deepEqual(run.kinds, ["open", "confirm", "notify"]);
  assert.deepEqual(run.actions[0], { kind: "open", huntId: 17n, treasureHandle: TREASURE });
  assert.equal(viewOf(run.s, stage3).phase, "done");
});

test("an unverified open fails with unverified and no confirm is ever asked for", () => {
  const ready = facts(chainAt(2), "ready", GUEST);
  const run = drive(press(initialHuntState, "reveal", ready), ready, false);
  assert.deepEqual(run.kinds, ["request", "open"]);
  const view = viewOf(run.s, ready);
  assert.equal(view.phase, "failed");
  assert.deepEqual(view.error, { code: "unverified", message: "Zama's signatures did not check out, so the treasure was not saved." });
  assert.equal(nextAction(run.s, ready), null);
});

test("publish is refused without a send unless the wallet is the player, the stage is 3 or 4 and the hunt is unpublished", () => {
  const notPlayer = "Only the player who dug this hunt can publish it.";
  const guest = facts(chainAt(4), "ready", GUEST);
  assert.equal(viewOf(initialHuntState, guest).isPlayer, false);
  assert.equal(viewOf(initialHuntState, guest).canPublish, false);
  let s = press(initialHuntState, "publish", guest);
  assert.deepEqual(viewOf(s, guest).error, { code: "not-player", message: notPlayer });
  assert.equal(viewOf(s, guest).phase, "failed");
  assert.equal(nextAction(s, guest), null);

  const signedOut = facts(chainAt(4), "signed-out", null);
  assert.equal(viewOf(initialHuntState, signedOut).isPlayer, null);
  s = press(initialHuntState, "publish", signedOut);
  assert.equal(s.error?.code, "not-player");
  assert.equal(nextAction(s, signedOut), null);

  const tooSoon = facts(chainAt(2), "ready", PLAYER);
  assert.equal(viewOf(initialHuntState, tooSoon).canPublish, false);
  s = press(initialHuntState, "publish", tooSoon);
  assert.deepEqual(s.error, { code: "NotRevealed", message: "You can publish once the treasure is being revealed." });
  assert.equal(nextAction(s, tooSoon), null);

  const published = facts(chainAt(4, { published: true }), "ready", PLAYER);
  assert.equal(viewOf(initialHuntState, published).canPublish, false);
  assert.equal(press(initialHuntState, "publish", published), initialHuntState);

  for (const stage of [3, 4] as const) {
    const player = facts(chainAt(stage), "ready", PLAYER.toUpperCase().replace("0X", "0x"));
    assert.equal(viewOf(initialHuntState, player).isPlayer, true);
    assert.equal(viewOf(initialHuntState, player).canPublish, true);
    const run = drive(press(initialHuntState, "publish", player), player);
    assert.deepEqual(run.kinds, ["publish", "notify"]);
    assert.deepEqual(run.lines, [LINES.publish, LINES.publish, LINES.publish]);
    assert.equal(viewOf(run.s, player).phase, "done");
  }
});

test("RevealTooEarly and NotPlayer get their own lines, every other engine error keeps its fixed message", () => {
  const tooEarly = { code: "too-early", message: "The wait is not over yet. Try again in a minute." };
  const ready = facts(chainAt(2), "ready", GUEST);
  let s = press(initialHuntState, "reveal", ready);
  const request = nextAction(s, ready)!;
  s = step(step(s, { type: "begin", action: request }), { type: "failed", action: request, code: "too-early", message: "The treasure opens at block 1096, in about 1 minutes." });
  assert.deepEqual(viewOf(s, ready).error, tooEarly);

  const waiting = facts(chainAt(2, { readAt: 1_095n }), "signed-out", null);
  assert.equal(viewOf(initialHuntState, waiting).canReveal, false);
  s = press(initialHuntState, "reveal", waiting);
  assert.deepEqual(s.error, tooEarly);
  assert.equal(nextAction(s, waiting), null, "no guest is made for a reveal that cannot go yet");

  const player = facts(chainAt(4), "ready", PLAYER);
  s = press(initialHuntState, "publish", player);
  const publish = nextAction(s, player)!;
  s = step(step(s, { type: "begin", action: publish }), { type: "failed", action: publish, code: "not-player", message: "Only the player of this hunt can do that." });
  assert.deepEqual(s.error, { code: "not-player", message: "Only the player who dug this hunt can publish it." });

  s = press(initialHuntState, "reveal", ready);
  s = step(s, { type: "begin", action: nextAction(s, ready)! });
  s = step(s, { type: "failed", action: request, code: "relayer-slow", message: "Zama's relayer is slow right now." });
  assert.deepEqual(s.error, { code: "relayer-slow", message: "Zama's relayer is slow right now." });
});

test("retry repeats the last failed action and keeps what earlier steps already did", () => {
  const ready = facts(chainAt(2), "ready", GUEST);
  let s = press(initialHuntState, "reveal", ready);
  for (const kind of ["request", "open"] as const) {
    const action = nextAction(s, ready)!;
    assert.equal(action.kind, kind);
    s = step(s, { type: "begin", action });
    if (kind === "request") for (const event of answer(action)) s = step(s, event);
    else s = step(s, { type: "failed", action, code: "relayer-slow", message: "Zama's relayer is slow right now." });
  }
  assert.equal(nextAction(s, ready), null);
  s = press(s, "retry", ready);
  assert.deepEqual(nextAction(s, ready), { kind: "open", huntId: 17n, treasureHandle: TREASURE }, "the open again, not a second request");
  assert.deepEqual(drive(s, ready).kinds, ["open", "confirm", "notify"]);

  const player = facts(chainAt(3), "ready", PLAYER);
  s = press(initialHuntState, "publish", player);
  const publish = nextAction(s, player)!;
  s = step(step(s, { type: "begin", action: publish }), { type: "failed", action: publish, code: "send", message: "The send did not go through. Try again." });
  s = press(s, "retry", player);
  assert.deepEqual(nextAction(s, player), publish);

  // A refused press is repeated with what the chain says at the retry.
  s = press(initialHuntState, "reveal", facts(chainAt(2, { readAt: 1_000n }), "ready", GUEST));
  assert.equal(s.error?.code, "too-early");
  assert.equal(nextAction(press(s, "retry", facts(chainAt(2, { readAt: 1_050n }), "ready", GUEST)), ready), null);
  s = press(s, "retry", ready);
  assert.deepEqual(nextAction(s, ready), { kind: "request", huntId: 17n });

  assert.equal(press(initialHuntState, "retry", ready), initialHuntState, "nothing to retry");
});

test("canReveal opens at revealAt by the block the hunt was read at, and closes once revealed", () => {
  const canReveal = (chain: HuntChain) => viewOf(initialHuntState, facts(chain)).canReveal;
  assert.equal(canReveal(chainAt(1)), false);
  assert.equal(canReveal(chainAt(2, { readAt: 1_095n })), false);
  assert.equal(canReveal(chainAt(2, { readAt: 1_096n })), true);
  assert.equal(canReveal(chainAt(3)), true);
  assert.equal(canReveal(chainAt(4)), false);
  const stage1 = facts(chainAt(1));
  const s = press(initialHuntState, "reveal", stage1);
  assert.deepEqual(s.error, { code: "NotFinished", message: "This hunt is not finished yet." });
  assert.equal(nextAction(s, stage1), null);
  assert.equal(press(initialHuntState, "reveal", facts(chainAt(4))), initialHuntState, "nothing left to reveal");
});
