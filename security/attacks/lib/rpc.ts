// The transport the attack scripts read through. The endpoint that keeps history is keyless and shared: it
// answers "rate limit exceeded" past about ten requests at once (seen 6 December 2026). So it gets a few
// requests at a time, and a rate-limit answer is waited out and retried here instead of being passed to the
// next endpoint, which keeps no history and would answer "not found".
import { type Transport, fallback, http } from "viem";
import { DEFAULT_RPC_URL, HISTORY_RPC_URL, rpcIsDefault, rpcUrl } from "./env.js";

const AT_ONCE = 4;
const WAITS_MS = [500, 1_000, 2_000, 4_000, 8_000, 16_000];
const TIMEOUT_MS = 60_000;

function isRateLimit(error: unknown): boolean {
  const e = error as { status?: number; code?: number; details?: string; message?: string };
  return e.status === 429 || e.code === -32005 || /rate limit|too many requests/i.test(`${e.details ?? ""} ${e.message ?? ""}`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** `url` with at most AT_ONCE requests in flight and rate-limit answers retried after a wait. */
export function gentle(url: string): Transport {
  const inner = http(url, { timeout: TIMEOUT_MS, retryCount: 0 });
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

/** Reads: SEPOLIA_RPC_URL first when set, then the endpoint that keeps history, then the default. Sends go to rpcUrl alone. */
export function readTransport(): Transport {
  const history = gentle(HISTORY_RPC_URL);
  const plain = (url: string): Transport => http(url, { timeout: TIMEOUT_MS });
  return fallback(rpcIsDefault ? [history, plain(DEFAULT_RPC_URL)] : [plain(rpcUrl), history, plain(DEFAULT_RPC_URL)], { retryCount: 3 });
}
