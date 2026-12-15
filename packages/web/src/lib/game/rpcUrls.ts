/**
 * The public Sepolia endpoints the site reads through, in the order a read tries them. There are two because
 * a free endpoint can stop serving old history without notice: in December 2026 publicnode began refusing
 * most reads of logs more than a few days old, and the check page reads a hunt's dig transactions from logs.
 * NEXT_PUBLIC_SEPOLIA_RPC_URL, when set, goes first. This file imports nothing, so the request proxy can
 * list the same origins in its content security policy without pulling in any chain code.
 */
const DEFAULT_RPC_URLS = ["https://sepolia.gateway.tenderly.co", "https://ethereum-sepolia-rpc.publicnode.com"];

export const rpcUrls: readonly string[] = [
  ...new Set([process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL, ...DEFAULT_RPC_URLS].filter((url): url is string => typeof url === "string" && url !== "")),
];
