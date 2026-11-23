import type { EIP1193Provider, PublicClient, WalletClient } from "viem";
import { MemoryStorage, type ZamaConfig, createConfig as createSignerlessConfig, indexedDBStorage } from "@zama-fhe/sdk";
import { type FheChain, sepolia } from "@zama-fhe/sdk/chains";
import { ViemProvider, createConfig } from "@zama-fhe/sdk/viem";
import { web } from "@zama-fhe/sdk/web";
import { rpcUrl } from "./rpc";

export { rpcUrl };

/**
 * The Zama SDK config for one signed-in player. The wallet client only ever signs the decryption permit:
 * every transaction goes through Privy's sponsored send instead. `ethereum` lets the SDK drop the player's
 * keys, permits and opened values when the account or chain changes, and a permit lasts at most one day.
 * Browser only: web() needs WASM, a Web Worker and IndexedDB.
 */
export function buildZamaConfig({
  provider,
  publicClient,
  walletClient,
}: {
  provider: EIP1193Provider;
  publicClient: PublicClient;
  walletClient: WalletClient;
}): ZamaConfig {
  const fheChain = { ...sepolia, network: rpcUrl } as const satisfies FheChain;
  const zamaConfig = createConfig({
    chains: [fheChain],
    relayers: { [fheChain.id]: web() },
    publicClient,
    walletClient,
    ethereum: provider,
    storage: indexedDBStorage,
    permitTTL: 1,
  });
  return zamaConfig;
}

/**
 * The Zama SDK config for "Try to peek": a wallet made in the visitor's browser a moment ago, a stranger to every
 * hunt. It signs one thing, the permit a private decryption needs, and it never sends a transaction or holds a
 * coin. Its keys and permit live in memory and are gone with the page.
 */
export function buildStrangerZamaConfig({ publicClient, walletClient }: { publicClient: PublicClient; walletClient: WalletClient }): ZamaConfig {
  const fheChain = { ...sepolia, network: rpcUrl } as const satisfies FheChain;
  return createConfig({
    chains: [fheChain],
    relayers: { [fheChain.id]: web() },
    publicClient,
    walletClient,
    storage: new MemoryStorage(),
    permitTTL: 1,
  });
}

/**
 * The Zama SDK config for a visitor who never signs in: reads and public decryption only. Its storage lives in
 * memory and is gone with the page, so a visitor leaves nothing behind. Browser only, like buildZamaConfig.
 */
export function buildPublicZamaConfig({ publicClient }: { publicClient: PublicClient }): ZamaConfig {
  const fheChain = { ...sepolia, network: rpcUrl } as const satisfies FheChain;
  // No signer and no wallet at all: public decryption never signs, and the SDK throws SignerNotConfiguredError
  // for anything that would.
  return createSignerlessConfig({
    chains: [fheChain],
    relayers: { [fheChain.id]: web() },
    provider: new ViemProvider({ publicClient }),
    storage: new MemoryStorage(),
  });
}
