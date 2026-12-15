import { type Transport, fallback, http } from "viem";
import { rpcUrls } from "./rpcUrls.ts";

/** The first endpoint, for the Zama SDK, which takes one URL. Kept apart from zama.ts so a page can read the chain without loading the Zama SDK. */
export const rpcUrl = rpcUrls[0]!;

/** Requests one endpoint is given at a time. The keyless history endpoint refuses past about ten at once. */
const AT_ONCE = 4;
/** How long a rate-limit answer is waited out before each new try. After the last, the next endpoint gets the read. */
const WAITS_MS = [500, 1_000, 2_000, 4_000] as const;

/** An endpoint saying "slow down": HTTP 429, JSON-RPC -32005, or the words themselves under another code. */
export function isRateLimit(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { status?: unknown; code?: unknown; details?: unknown; message?: unknown };
  const text = `${typeof e.details === "string" ? e.details : ""} ${typeof e.message === "string" ? e.message : ""}`;
  return e.status === 429 || e.code === -32005 || /rate limit|too many requests/i.test(text);
}

/** An endpoint refusing a log read for the width of its block range. Free keyed plans cap it: Alchemy's allows 10 blocks. */
export function isRangeRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null || isRateLimit(error)) return false;
  const e = error as { details?: unknown; message?: unknown };
  return /block range/i.test(`${typeof e.details === "string" ? e.details : ""} ${typeof e.message === "string" ? e.message : ""}`);
}

/** The blocks a log read asks over, or null when an end is a tag such as "latest" or the read is not for logs. */
export function logSpan(args: unknown): bigint | null {
  const { method, params } = (args ?? {}) as { method?: unknown; params?: unknown };
  if (method !== "eth_getLogs" || !Array.isArray(params)) return null;
  const { fromBlock, toBlock } = (params[0] ?? {}) as { fromBlock?: unknown; toBlock?: unknown };
  const numbered = (value: unknown): value is string => typeof value === "string" && /^0x[0-9a-f]+$/i.test(value);
  if (!numbered(fromBlock) || !numbered(toBlock)) return null;
  return BigInt(toBlock) - BigInt(fromBlock) + 1n;
}

/** The narrowest log read an endpoint has refused for its width, or null while it has refused none. */
export type LogLimit = { refusedFrom: bigint | null };

/**
 * One endpoint's `request`, taught its own limit on log reads. Once the endpoint has refused a log read for the
 * width of its block range, a later one at least as wide is not sent: it fails here, so the caller's fallback moves
 * on without a wasted round trip. Narrower log reads and every other read still go to the endpoint.
 */
export function withinLogLimit<A, R>(request: (args: A) => Promise<R>, limit: LogLimit = { refusedFrom: null }): (args: A) => Promise<R> {
  return async (args: A): Promise<R> => {
    const span = logSpan(args);
    if (span !== null && limit.refusedFrom !== null && span >= limit.refusedFrom) {
      throw new Error(`This endpoint refused a log read over ${limit.refusedFrom} blocks, so one over ${span} was not sent to it.`);
    }
    try {
      return await request(args);
    } catch (error) {
      if (span !== null && isRangeRefusal(error) && (limit.refusedFrom === null || span < limit.refusedFrom)) limit.refusedFrom = span;
      throw error;
    }
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The places at one endpoint: `take` waits for one, `give` hands it on. */
export type Turns = { take(): Promise<void>; give(): void };

/** At most `atOnce` places, handed out in the order they were asked for. */
export function turns(atOnce: number = AT_ONCE): Turns {
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  return {
    async take() {
      if (inFlight < atOnce) {
        inFlight++;
        return;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    },
    // A finished request hands its place straight to the next in line, so the count never passes `atOnce`.
    give() {
      const next = waiting.shift();
      if (next !== undefined) next();
      else inFlight--;
    },
  };
}

/**
 * One endpoint's `request`, made gentle: at most `atOnce` requests are in flight, the rest wait their turn in
 * order, and a rate-limit answer is waited out and asked again, keeping its place so nothing else piles in behind
 * it. Any other failure, and a rate limit that outlasts every wait, is thrown for the caller's fallback. Requests
 * that share one `turns` share its places, however many clients they come from.
 */
export function gently<A, R>(
  request: (args: A) => Promise<R>,
  options: { atOnce?: number; turns?: Turns; waitsMs?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): (args: A) => Promise<R> {
  const waitsMs = options.waitsMs ?? WAITS_MS;
  const sleep = options.sleep ?? pause;
  const { take, give } = options.turns ?? turns(options.atOnce);
  return async (args: A): Promise<R> => {
    await take();
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await request(args);
        } catch (error) {
          const wait = waitsMs[attempt];
          if (!isRateLimit(error) || wait === undefined) throw error;
          await sleep(wait);
        }
      }
    } finally {
      give();
    }
  };
}

/** One set of places per endpoint for the whole page: the public watch and the player's wallet each build a client. */
const placesAt = new Map<string, Turns>();
/** What each endpoint has shown of its limit on log reads, shared the same way. */
const logLimitAt = new Map<string, LogLimit>();

/** `url` as a transport that is gentle on its endpoint. viem's own quick retries are off: the waits above replace them. */
function gentle(url: string): Transport {
  const inner = http(url, { retryCount: 0 });
  let shared = placesAt.get(url);
  if (shared === undefined) {
    shared = turns();
    placesAt.set(url, shared);
  }
  const places = shared;
  let limit = logLimitAt.get(url);
  if (limit === undefined) {
    limit = { refusedFrom: null };
    logLimitAt.set(url, limit);
  }
  const logLimit = limit;
  return ((config: Parameters<Transport>[0]) => {
    const transport = inner(config);
    // The limit is checked inside a place, so log reads that queued behind the first refusal are not sent either.
    return { ...transport, request: gently(withinLogLimit(transport.request as (args: unknown) => Promise<unknown>, logLimit), { turns: places }) };
  }) as Transport;
}

/**
 * One transport over every endpoint: a read that one endpoint refuses or fails goes to the next. Each endpoint
 * gets a few requests at a time and its rate-limit answers are waited out first, because the endpoint that keeps
 * old history is shared and the one behind it does not hold old logs. A keyed endpoint on a free plan may refuse
 * wide log reads; after its first such refusal those go straight to the next endpoint.
 */
export function chainTransport() {
  return fallback(rpcUrls.map((url) => gentle(url)));
}
