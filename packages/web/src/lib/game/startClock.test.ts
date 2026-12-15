// The measured wait before a first dig. The first test runs the clock over the saved real session the lab
// replays (hunt 22, a fresh guest, 18 November 2026), so its figure is a measurement and not a made-up one.
// Not covered here: the banner that shows the line, which the lab page shows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type ClockView, type StartMeasure, emptyStartClock, startLine, tickStartClock } from "./startClock.ts";

type Step = { t: number; view: ClockView };

function run(steps: readonly Step[]): StartMeasure[] {
  const measures: StartMeasure[] = [];
  let clock = emptyStartClock;
  let before: ClockView | null = null;
  for (const step of steps) {
    const next = tickStartClock(clock, before, step.view, step.t);
    clock = next.clock;
    if (next.measure !== null) measures.push(next.measure);
    before = step.view;
  }
  return measures;
}

function at(t: number, phase: ClockView["phase"], more: { hunt?: boolean; isGuest?: boolean } = {}): Step {
  return { t, view: { phase, isGuest: more.isGuest ?? true, hunt: more.hunt === true ? {} : null } };
}

test("the saved real session of a fresh guest measures 72 seconds from one tap to a live hunt", () => {
  const saved = JSON.parse(readFileSync(new URL("../../data/lab/play-views.json", import.meta.url), "utf8")) as { t: number; phase: ClockView["phase"]; isGuest: boolean; hunt: unknown }[];
  const measures = run(saved.map((item) => ({ t: item.t, view: { phase: item.phase, isGuest: item.isGuest, hunt: item.hunt } })));
  assert.deepEqual(measures, [{ seconds: 72, fromFirstTap: true }]);
});

test("a player who already has a wallet is measured from Start a hunt alone", () => {
  const measures = run([at(0, "loading"), at(900, "ready"), at(20_000, "starting"), at(58_400, "digging", { hunt: true })]);
  assert.deepEqual(measures, [{ seconds: 38, fromFirstTap: false }]);
});

test("the time spent reading between the wallet and the start is left out", () => {
  const quick = run([at(0, "signed-out"), at(1_000, "signing-in"), at(5_000, "ready"), at(5_000, "starting"), at(65_000, "digging", { hunt: true })]);
  const slow = run([at(0, "signed-out"), at(1_000, "signing-in"), at(5_000, "ready"), at(95_000, "starting"), at(155_000, "digging", { hunt: true })]);
  assert.deepEqual(quick, [{ seconds: 64, fromFirstTap: true }]);
  assert.deepEqual(slow, quick);
});

test("a sign-in with Google or email does not count as wallet time", () => {
  const measures = run([at(0, "signed-out"), at(1_000, "signing-in"), at(41_000, "ready", { isGuest: false }), at(42_000, "starting", { isGuest: false }), at(80_000, "digging", { hunt: true, isGuest: false })]);
  assert.deepEqual(measures, [{ seconds: 38, fromFirstTap: false }]);
});

test("a start that fails is not measured, and the one after it stands on its own", () => {
  const measures = run([
    at(0, "signed-out"),
    at(1_000, "signing-in"),
    at(5_000, "ready"),
    at(6_000, "starting"),
    at(30_000, "ready"),
    at(40_000, "starting"),
    at(90_000, "digging", { hunt: true }),
  ]);
  assert.deepEqual(measures, [{ seconds: 50, fromFirstTap: false }]);
});

test("only the first start after the tap carries the wallet's time", () => {
  const measures = run([
    at(0, "signed-out"),
    at(1_000, "signing-in"),
    at(5_000, "ready"),
    at(5_000, "starting"),
    at(65_000, "digging", { hunt: true }),
    at(300_000, "finished", { hunt: true }),
    at(310_000, "ready"),
    at(311_000, "starting"),
    at(350_000, "digging", { hunt: true }),
  ]);
  assert.deepEqual(measures, [
    { seconds: 64, fromFirstTap: true },
    { seconds: 39, fromFirstTap: false },
  ]);
});

test("a hunt found on load, or a start already running when the screen opens, is not measured", () => {
  assert.deepEqual(run([at(0, "loading"), at(900, "digging", { hunt: true })]), []);
  assert.deepEqual(run([at(0, "starting"), at(30_000, "digging", { hunt: true })]), []);
});

test("signing out clears a wallet time that was never used", () => {
  const measures = run([at(0, "signed-out"), at(1_000, "signing-in"), at(5_000, "ready"), at(9_000, "signed-out"), at(10_000, "loading"), at(11_000, "ready"), at(12_000, "starting"), at(52_000, "digging", { hunt: true })]);
  assert.deepEqual(measures, [{ seconds: 40, fromFirstTap: false }]);
});

test("the line says what was measured", () => {
  assert.equal(startLine({ seconds: 72, fromFirstTap: true }), "A wallet and a sealed treasure in 72 seconds, measured in your browser. No wallet app, no faucet, no fee.");
  assert.equal(startLine({ seconds: 38, fromFirstTap: false }), "This hunt took 38 seconds to start, measured in your browser.");
  assert.equal(startLine({ seconds: 1, fromFirstTap: false }), "This hunt took 1 second to start, measured in your browser.");
});
