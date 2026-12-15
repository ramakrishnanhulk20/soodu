"use client";

import { type PrivyClientConfig, PrivyProvider, usePrivy, useWallets } from "@privy-io/react-auth";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ZamaProvider, useZamaSDK } from "@zama-fhe/react-sdk";
import type { ZamaConfig, ZamaSDK } from "@zama-fhe/sdk";
import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";
import { type Address, type EIP1193Provider, type PublicClient, createPublicClient, createWalletClient, custom, getAddress } from "viem";
import { sepolia } from "viem/chains";
import { GameContext, useGameEngine } from "@/lib/game/useGame";
import { chainTransport } from "@/lib/game/rpc";
import { buildZamaConfig } from "@/lib/game/zama";

/** The signed-in player as the game sees them, available only while the Zama SDK is mounted for them. */
export type GameWallet = {
  player: Address;
  publicClient: PublicClient;
  /** The Privy wallet's current chain as CAIP-2, read at call time so a chain switch is never missed. */
  walletChainId: () => string | undefined;
};

const GameWalletContext = createContext<GameWallet | null>(null);

/** Null until the player's Privy embedded wallet exists and the Zama SDK has been built for it. */
export function useGameWallet(): GameWallet | null {
  return useContext(GameWalletContext);
}

/**
 * True once a guest made now gets an embedded wallet at once. usePrivy().ready alone turns true before Privy's
 * wallet frame can create a wallet: a guest made at that moment logs "Unable to create embedded wallet for guest
 * account" and waits about 30 seconds for Privy's own second attempt.
 */
export function useSignInReady(): boolean {
  const { ready } = usePrivy();
  const { ready: walletsReady } = useWallets();
  return ready && walletsReady;
}

const privyAppId = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";

// No wallet UI ever opens: the permit and every sponsored send are signed headless by Privy's own wallet.
const privyConfig: PrivyClientConfig = {
  loginMethods: ["google", "email"],
  embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" }, showWalletUIs: false },
  supportedChains: [sepolia],
  defaultChain: sepolia,
};

/**
 * Privy, TanStack Query, the game engine behind useGame and, once the player's Privy embedded wallet exists, the
 * Zama SDK built for that wallet. Only the game screens mount this; the landing pages never import it, so they
 * load no Privy or Zama code.
 */
export function GameProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  if (privyAppId === "") return <p className="px-[6vw] py-16 text-cream">Sign-in is not set up on this build.</p>;
  return (
    <PrivyProvider appId={privyAppId} config={privyConfig}>
      <QueryClientProvider client={queryClient}>
        <GameEngineHost>{children}</GameEngineHost>
      </QueryClientProvider>
    </PrivyProvider>
  );
}

export type Wired = { wallet: GameWallet; sdk: ZamaSDK };

const WiredContext = createContext<Wired | null>(null);

/**
 * The signed-in player's wallet together with the Zama SDK built for it, or null until both exist. A hook that
 * encrypts or opens private values takes them from here as one pair, so the SDK is never another wallet's.
 */
export function useGameWired(): Wired | null {
  return useContext(WiredContext);
}

const WiringSetter = createContext<(wired: Wired | null) => void>(() => undefined);

/**
 * Holds the game engine above the Zama provider. The provider mounts only once the wallet exists, which remounts
 * everything below it, so the game's state lives here and the SDK is handed up from inside the provider.
 */
function GameEngineHost({ children }: { children: ReactNode }) {
  const [wired, setWired] = useState<Wired | null>(null);
  const signInReady = useSignInReady();
  const game = useGameEngine({ signInReady, wallet: wired?.wallet ?? null, sdk: wired?.sdk ?? null });
  return (
    <GameContext.Provider value={game}>
      <WiredContext.Provider value={wired}>
        <WiringSetter.Provider value={setWired}>
          <ZamaForWallet>{children}</ZamaForWallet>
        </WiringSetter.Provider>
      </WiredContext.Provider>
    </GameContext.Provider>
  );
}

/** Reads the SDK the Zama provider made for this wallet and passes it up to the engine. */
function SdkBridge({ wallet }: { wallet: GameWallet }) {
  const sdk = useZamaSDK();
  const setWired = useContext(WiringSetter);
  useEffect(() => {
    setWired({ wallet, sdk });
    return () => setWired(null);
  }, [wallet, sdk, setWired]);
  return null;
}

type Built = { player: Address; config: ZamaConfig; wallet: GameWallet };

function ZamaForWallet({ children }: { children: ReactNode }) {
  const { wallets } = useWallets();
  const embedded = wallets.find((wallet) => wallet.walletClientType === "privy");
  const embeddedRef = useRef(embedded);
  const [built, setBuilt] = useState<Built | null>(null);
  const address = embedded?.address;

  useEffect(() => {
    embeddedRef.current = embedded;
  });

  useEffect(() => {
    const current = embeddedRef.current ?? embedded;
    if (address === undefined || current === undefined) {
      setBuilt(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const provider = (await current.getEthereumProvider()) as unknown as EIP1193Provider;
      if (cancelled) return;
      const player = getAddress(address);
      const publicClient = createPublicClient({ chain: sepolia, transport: chainTransport() }) as PublicClient;
      const walletClient = createWalletClient({ account: player, chain: sepolia, transport: custom(provider) });
      const config = buildZamaConfig({ provider, publicClient, walletClient });
      setBuilt({ player, config, wallet: { player, publicClient, walletChainId: () => embeddedRef.current?.chainId } });
    })().catch(() => {
      if (!cancelled) setBuilt(null);
    });
    return () => {
      cancelled = true;
    };
    // Rebuilt only when the wallet's address changes; Privy hands out a new wallet object on every render.
  }, [address]);

  if (built === null || address === undefined || built.player !== getAddress(address)) return <>{children}</>;
  return (
    <ZamaProvider config={built.config}>
      <SdkBridge wallet={built.wallet} />
      <GameWalletContext.Provider value={built.wallet}>{children}</GameWalletContext.Provider>
    </ZamaProvider>
  );
}
