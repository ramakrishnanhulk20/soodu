// How the site treats a shared chain endpoint, run against a scripted endpoint and a scripted clock. Not covered
// here: the real endpoints' limits and viem's fallback between them, which the pages show when they load.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type LogLimit, gently, isRangeRefusal, isRateLimit, logSpan, turns, withinLogLimit } from "./rpc.ts";

const rateLimited = () => Object.assign(new Error("HTTP request failed."), { status: 429 });

/** An endpoint whose answers the test releases one by one, counting how many requests it holds at once. */
function endpoint() {
  const open = new Map<number, { resolve: (value: string) => void; reject: (error: unknown) => void }>();
  const started: number[] = [];
  let most = 0;
  const request = (id: number) =>
    new Promise<string>((resolve, reject) => {
      started.push(id);
      open.set(id, { resolve, reject });
      most = Math.max(most, open.size);
    });
  const answer = (id: number) => {
    open.get(id)!.resolve(`answer ${id}`);
    open.delete(id);
  };
  const fail = (id: number, error: unknown) => {
    open.get(id)!.reject(error);
    open.delete(id);
  };
  return { request, answer, fail, started, most: () => most };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a rate-limit answer is known by its status, its code or its words, and nothing else is", () => {
  assert.equal(isRateLimit({ status: 429 }), true);
  assert.equal(isRateLimit({ code: -32005 }), true);
  assert.equal(isRateLimit({ code: -32000, message: "rate limit exceeded" }), true);
  assert.equal(isRateLimit({ details: "Too Many Requests" }), true);
  assert.equal(isRateLimit({ status: 500, message: "internal error" }), false);
  assert.equal(isRateLimit({ code: 3, message: "execution reverted" }), false);
  assert.equal(isRateLimit(null), false);
  assert.equal(isRateLimit("rate limit"), false);
});

test("an endpoint is given a few requests at a time, and the rest go in the order they were asked", async () => {
  const e = endpoint();
  const ask = gently(e.request, { atOnce: 2 });
  const answers = [1, 2, 3, 4, 5].map((id) => ask(id));
  await settle();
  assert.deepEqual(e.started, [1, 2]);

  e.answer(2);
  await settle();
  assert.deepEqual(e.started, [1, 2, 3]);
  e.answer(1);
  e.answer(3);
  await settle();
  assert.deepEqual(e.started, [1, 2, 3, 4, 5]);
  e.answer(4);
  e.answer(5);
  assert.deepEqual(await Promise.all(answers), ["answer 1", "answer 2", "answer 3", "answer 4", "answer 5"]);
  assert.equal(e.most(), 2);
});

test("a rate-limit answer is waited out and asked again, and it keeps its place while it waits", async () => {
  const waits: number[] = [];
  let calls = 0;
  const inFlight = { now: 0, most: 0 };
  const request = async (id: string) => {
    inFlight.now++;
    inFlight.most = Math.max(inFlight.most, inFlight.now);
    try {
      await settle();
      calls++;
      if (id === "limited" && calls <= 3) throw rateLimited();
      return `answer ${id}`;
    } finally {
      inFlight.now--;
    }
  };
  const ask = gently(request, { atOnce: 1, waitsMs: [10, 20, 40], sleep: async (ms) => void waits.push(ms) });
  const [first, second] = await Promise.all([ask("limited"), ask("next")]);
  assert.equal(first, "answer limited");
  assert.equal(second, "answer next");
  assert.deepEqual(waits, [10, 20, 40]);
  // Three refusals, the answer, then the request that waited behind them: never two at once.
  assert.equal(calls, 5);
  assert.equal(inFlight.most, 1);
});

test("a rate limit that outlasts every wait is thrown, so the next endpoint gets the read", async () => {
  const waits: number[] = [];
  let calls = 0;
  const ask = gently(
    async () => {
      calls++;
      throw rateLimited();
    },
    { waitsMs: [10, 20], sleep: async (ms) => void waits.push(ms) },
  );
  await assert.rejects(ask(1), { status: 429 });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);
});

test("any other failure is thrown at once, and its place goes to the next request", async () => {
  const e = endpoint();
  const waits: number[] = [];
  const ask = gently(e.request, { atOnce: 1, sleep: async (ms) => void waits.push(ms) });
  const failing = ask(1);
  const waiting = ask(2);
  await settle();
  e.fail(1, Object.assign(new Error("execution reverted"), { code: 3 }));
  await assert.rejects(failing, { code: 3 });
  await settle();
  assert.deepEqual(e.started, [1, 2]);
  e.answer(2);
  assert.equal(await waiting, "answer 2");
  assert.deepEqual(waits, []);
});

test("clients that share an endpoint's places never hold more than its limit between them", async () => {
  const e = endpoint();
  const places = turns(2);
  const watch = gently(e.request, { turns: places });
  const wallet = gently(e.request, { turns: places });
  const answers = [watch(1), wallet(2), watch(3), wallet(4)];
  await settle();
  assert.deepEqual(e.started, [1, 2]);
  e.answer(1);
  await settle();
  assert.deepEqual(e.started, [1, 2, 3]);
  e.answer(2);
  e.answer(3);
  await settle();
  e.answer(4);
  await Promise.all(answers);
  assert.equal(e.most(), 2);
});

// The words are the ones Alchemy's free plan answered with on 7 December 2026, HTTP 400 and code -32600.
const tooWide = () => Object.assign(new Error("HTTP request failed. Details: Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range."), { status: 400 });
const logs = (fromBlock: string, toBlock?: string) => ({ method: "eth_getLogs", params: [{ address: "0x99c4de5428523De28A268669B50BB8a431D7AD81", fromBlock, toBlock }] });

test("a refusal for the width of a log read is known by its words, and a rate limit is never one", () => {
  assert.equal(isRangeRefusal(tooWide()), true);
  assert.equal(isRangeRefusal({ status: 400, details: "you can make eth_getLogs requests with up to a 10 block range" }), true);
  assert.equal(isRangeRefusal({ code: -32000, message: "exceed maximum block range: 5000" }), true);
  assert.equal(isRangeRefusal({ status: 429, details: "block range" }), false);
  assert.equal(isRangeRefusal({ status: 500, message: "internal error" }), false);
  assert.equal(isRangeRefusal(null), false);
});

test("the blocks a log read asks over are counted only when both ends are numbers", () => {
  assert.equal(logSpan(logs("0x10", "0x19")), 10n);
  assert.equal(logSpan(logs("0xb94353", "0xb956da")), 5000n);
  assert.equal(logSpan(logs("0x10")), null);
  assert.equal(logSpan(logs("0x10", "latest")), null);
  assert.equal(logSpan({ method: "eth_getStorageAt", params: ["0x0", "0x0", "latest"] }), null);
  assert.equal(logSpan(undefined), null);
});

test("after an endpoint refuses a wide log read, one as wide is not sent, and narrower and other reads still are", async () => {
  const sent: unknown[] = [];
  const request = withinLogLimit(async (args: unknown) => {
    sent.push(args);
    const span = logSpan(args);
    if (span !== null && span > 10n) throw tooWide();
    return "answer";
  });
  await assert.rejects(request(logs("0x1", "0x1388")), /10 block range/);
  await assert.rejects(request(logs("0x1389", "0x2710")), /was not sent/);
  await assert.rejects(request(logs("0x1", "0x4e20")), /was not sent/);
  assert.equal(sent.length, 1);
  assert.equal(await request(logs("0x1", "0xa")), "answer");
  assert.equal(await request(logs("0x1", "latest")), "answer");
  assert.equal(await request({ method: "eth_getStorageAt", params: ["0x0", "0x0", "latest"] }), "answer");
  assert.equal(sent.length, 4);
});

test("a narrower refusal lowers the limit, any other failure teaches nothing, and clients share what one learned", async () => {
  const limit: LogLimit = { refusedFrom: null };
  let failure: () => unknown = tooWide;
  const endpointRequest = async (args: unknown) => {
    const span = logSpan(args);
    if (span !== null && span > 10n) throw failure();
    return "answer";
  };
  const one = withinLogLimit(endpointRequest, limit);
  const other = withinLogLimit(endpointRequest, limit);
  failure = () => Object.assign(new Error("HTTP request failed."), { status: 500 });
  await assert.rejects(one(logs("0x1", "0x1388")), /HTTP request failed/);
  assert.equal(limit.refusedFrom, null);
  failure = tooWide;
  await assert.rejects(one(logs("0x1", "0x1388")), /10 block range/);
  assert.equal(limit.refusedFrom, 5000n);
  await assert.rejects(other(logs("0x1", "0x1388")), /was not sent/);
  await assert.rejects(other(logs("0x1", "0x64")), /10 block range/);
  assert.equal(limit.refusedFrom, 100n);
  await assert.rejects(one(logs("0x1", "0x1f4")), /was not sent/);
});

test("log reads that queued behind the first refusal are not sent either", async () => {
  const e = endpoint();
  let asked = 0;
  const places = turns(1);
  const request = gently(
    withinLogLimit(() => e.request(asked++)),
    { turns: places },
  );
  const first = request(logs("0x1", "0x1388"));
  const second = request(logs("0x1389", "0x2710"));
  await settle();
  assert.deepEqual(e.started, [0]);
  e.fail(0, tooWide());
  await assert.rejects(first, /10 block range/);
  await assert.rejects(second, /was not sent/);
  assert.deepEqual(e.started, [0]);
});
