import { ZamaSDK } from "@zama-fhe/sdk";
import { type PublicClient, createPublicClient } from "viem";
import { sepolia } from "viem/chains";
import { chainTransport } from "./rpc";
import { buildPublicZamaConfig } from "./zama";

let client: PublicClient | null = null;
let sdk: ZamaSDK | null = null;

/** The one chain client behind every read a page makes with no sign-in, so those reads share its batching. */
export function visitorClient(): PublicClient {
  client ??= createPublicClient({ chain: sepolia, transport: chainTransport() }) as PublicClient;
  return client;
}

/**
 * The one signerless Zama SDK behind every public decryption a page makes with no sign-in. Built on first use and
 * shared, since each SDK starts its own worker. Browser only.
 */
export function visitorSdk(): ZamaSDK {
  sdk ??= new ZamaSDK(buildPublicZamaConfig({ publicClient: visitorClient() }));
  return sdk;
}
