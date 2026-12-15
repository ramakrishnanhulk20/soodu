import { type NextRequest, NextResponse } from "next/server";
import { rpcUrls } from "@/lib/game/rpcUrls";

const ZAMA_RELAYER = "https://relayer.testnet.zama.org";
// The relayer's /v2/keyurl answer sends the SDK here for the FHE public key and CRS, about 50 MB.
const ZAMA_KEY_BUCKET = "https://zama-mpc-testnet-public-efd88e2b.s3.eu-west-1.amazonaws.com";

/** Each RPC endpoint's origin, parsed the way the browser will compare it. A URL that does not parse adds nothing. */
function rpcOrigins(): string {
  const origins = new Set<string>();
  for (const endpoint of rpcUrls) {
    try {
      const url = new URL(endpoint);
      if (url.protocol === "https:") origins.add(url.origin);
    } catch {
      continue;
    }
  }
  return [...origins].join(" ");
}

function contentSecurityPolicy(nonce: string): string {
  // React's development build evaluates code for its error overlay; production never does.
  const devEval = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  return [
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' https://challenges.cloudflare.com${devEval}`,
    "worker-src 'self' blob:",
    [
      // Zama's SDK fetches a tiny data: URL to test the browser before it decodes its built-in WASM. A data: URL
      // carries its content inside itself, so allowing it lets nothing leave the page.
      "connect-src 'self' data:",
      ZAMA_RELAYER,
      ZAMA_KEY_BUCKET,
      rpcOrigins(),
      "https://auth.privy.io https://*.rpc.privy.systems",
      "wss://relay.walletconnect.com wss://relay.walletconnect.org wss://www.walletlink.org https://explorer-api.walletconnect.com",
    ]
      .filter(Boolean)
      .join(" "),
    "frame-src https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org https://challenges.cloudflare.com",
    "child-src https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * The game screens' content security policy, with a fresh nonce on every request. Next.js reads the nonce
 * from the request's policy header and puts it on its own scripts, so no inline script runs without it
 * (threat model C8.1). Only the screens that load Privy and the Zama SDK get it for now.
 */
export function proxy(request: NextRequest) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...bytes));
  const policy = contentSecurityPolicy(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: [
    "/lab/peek/:path*",
    "/peek/:path*",
    "/lab/engine/:path*",
    "/lab/play/:path*",
    "/play/:path*",
    "/lab/hunt/:path*",
    "/hunt/:path*",
    "/lab/check/:path*",
    "/lab/island/:path*",
    "/island/:path*",
    "/round/:path*",
  ],
};
