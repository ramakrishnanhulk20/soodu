// Sepolia endpoints for the scripts. publicnode is the default and takes every send. It keeps neither old
// logs nor old state, and answers "not found" for a pruned receipt or transaction instead of an error
// (checked 6 December 2026). A second keyless endpoint keeps history, but it is shared and answers "rate
// limit exceeded" past about ten requests at once, so it gets a few requests at a time and a rate-limit
// answer is waited out and retried.
import { type Transport, fallback, http } from "viem";

export const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
export const HISTORY_RPC_URL = "https://sepolia.gateway.tenderly.co";

const AT_ONCE = 4;
const WAITS_MS = [500, 1_000, 2_000, 4_000, 8_000, 16_000];

function isRateLimit(error: unknown): boolean {
  const e = error as { status?: number; code?: number; details?: string; message?: string };
  return e.status === 429 || e.code === -32005 || /rate limit|too many requests/i.test(`${e.details ?? ""} ${e.message ?? ""}`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** `url` with at most AT_ONCE requests in flight and rate-limit answers retried after a wait. */
export function gentle(url: string): Transport {
  const inner = http(url, { retryCount: 0 });
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  const take = async (): Promise<void> => {
    if (inFlight < AT_ONCE) {
      inFlight++;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  };
  // A finished request hands its place straight to the next in line, so the count never passes AT_ONCE.
  const give = (): void => {
    const next = waiting.shift();
    if (next) next();
    else inFlight--;
  };
  return ((config: Parameters<Transport>[0]) => {
    const transport = inner(config);
    const request = async (args: Parameters<typeof transport.request>[0]): Promise<unknown> => {
      await take();
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            return await transport.request(args);
          } catch (error) {
            if (!isRateLimit(error) || attempt === WAITS_MS.length) throw error;
            await sleep(WAITS_MS[attempt]!);
          }
        }
      } finally {
        give();
      }
    };
    return { ...transport, request };
  }) as Transport;
}

/**
 * For scripts that play the game now: `first` (SEPOLIA_RPC_URL or the default) answers, and a read it
 * refuses or drops, such as old logs, falls through to the endpoint that keeps history.
 */
export function currentFirst(first: string): Transport {
  const urls = [...new Set([first, DEFAULT_RPC_URL])];
  return fallback([...urls.map((url) => http(url)), gentle(HISTORY_RPC_URL)]);
}

/**
 * For scripts that only read the past: the endpoint that keeps history answers first, because the default
 * would answer "not found" for an old receipt and a fallback behind it would never get a turn.
 */
export function historyFirst(): Transport {
  return fallback([gentle(HISTORY_RPC_URL), http(DEFAULT_RPC_URL)]);
}
