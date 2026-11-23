/** The public Sepolia endpoint every read goes through. Kept apart from zama.ts so a page can read the chain without loading the Zama SDK. */
export const rpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
