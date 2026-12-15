// The scope guard every script goes through. Targets come only from the project's own deployment record.
// A script may SEND only to SoloHunt, SharedIsland and the Outfitter, plus the one cUSDT call any player
// makes to start a hunt or buy a book. It may READ those, the two tokens, and the Zama host contracts the game itself is wired to
// (their addresses are read from the game's own storage, never typed in). Anything else stops the run.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Address, type Hex, type PublicClient, getAddress, isAddress, isAddressEqual, parseAbi } from "viem";

export const TESTNET_CHAIN_ID = 11_155_111;

/** Impl.sol COPROCESSOR_CONFIG_LOCATION in @fhevm/solidity 0.13.4: ACL, executor and KMS verifier, one slot each. */
const CONFIG_SLOT = 0x9e7b61f58c47dc699ac88507c4f5bb9f121c03808c5676a8078fe583e4649700n;

export type Record_ = {
  chainId: number;
  game: Address;
  island: Address;
  outfitter: Address;
  cusdt: Address;
  usdt: Address;
  deployer: Address;
  gameBlock: bigint;
  islandBlock: bigint;
};

export function halt(message: string): never {
  console.log(`STOPPED: ${message} Nothing further was sent.`);
  process.exit(2);
}

export function loadRecord(): Record_ {
  const path = fileURLToPath(new URL("../../../packages/contracts/deployments/sepolia.json", import.meta.url));
  if (!existsSync(path)) halt("no deployment record at packages/contracts/deployments/sepolia.json.");
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    chainId?: unknown;
    deployer?: unknown;
    tokens?: { cusdt?: unknown; usdt?: unknown };
    contracts?: {
      SoloHunt?: { address?: unknown; block?: unknown };
      SharedIsland?: { address?: unknown; block?: unknown };
      Outfitter?: { address?: unknown };
    };
  };
  if (raw.chainId !== TESTNET_CHAIN_ID) halt(`the deployment record is for chain ${String(raw.chainId)}, not Sepolia.`);
  const pick = (value: unknown, name: string): Address => {
    if (typeof value !== "string" || !isAddress(value)) halt(`the deployment record has no valid ${name} address.`);
    return getAddress(value);
  };
  const block = raw.contracts?.SoloHunt?.block;
  if (typeof block !== "number") halt("the deployment record has no SoloHunt block.");
  const islandBlock = raw.contracts?.SharedIsland?.block;
  if (typeof islandBlock !== "number") halt("the deployment record has no SharedIsland block.");
  return {
    chainId: raw.chainId,
    game: pick(raw.contracts?.SoloHunt?.address, "SoloHunt"),
    island: pick(raw.contracts?.SharedIsland?.address, "SharedIsland"),
    outfitter: pick(raw.contracts?.Outfitter?.address, "Outfitter"),
    cusdt: pick(raw.tokens?.cusdt, "cUSDT"),
    usdt: pick(raw.tokens?.usdt, "mock USDT"),
    deployer: pick(raw.deployer, "deployer"),
    gameBlock: BigInt(block),
    islandBlock: BigInt(islandBlock),
  };
}

export type Hosts = { acl: Address; executor: Address; kmsVerifier: Address; inputVerifier: Address; hcuLimit: Address };

export type Scope = Record_ & {
  hosts: Hosts;
  /** Throws unless `to` and `functionName` are one of the sends this audit is allowed to make. */
  maySend(to: Address, functionName: string): void;
  /** Throws unless `address` is one this audit may read. */
  mayRead(address: Address): void;
};

const SENDS: Record<"game" | "island" | "outfitter" | "cusdt", readonly string[]> = {
  game: ["dig", "finish", "claimPayout", "requestReveal", "confirmReveal", "publish"],
  island: ["openRound", "dig", "settle", "claimPayout", "requestReveal", "confirmReveal", "publish"],
  outfitter: ["outfit", "fundBank"],
  // The start of a hunt or the purchase of a book, the one call to Zama's token a player makes. Nothing
  // else is ever sent to it.
  cusdt: ["confidentialTransferAndCall"],
};

const executorAbi = parseAbi([
  "function getInputVerifierAddress() view returns (address)",
  "function getHCULimitAddress() view returns (address)",
]);

/** Checks the chain id first, then builds the allowed address lists. Exits on any mismatch. */
export async function openScope(publicClient: PublicClient): Promise<Scope> {
  const record = loadRecord();
  const chainId = await publicClient.getChainId();
  if (chainId !== record.chainId || chainId !== TESTNET_CHAIN_ID) {
    halt(`the RPC answers for chain ${chainId}, and this audit runs only on Sepolia (${TESTNET_CHAIN_ID}).`);
  }
  for (const [name, address] of [["SoloHunt", record.game], ["SharedIsland", record.island], ["Outfitter", record.outfitter]] as const) {
    const code = await publicClient.getCode({ address });
    if (!code || code === "0x") halt(`${name} at ${address} has no code on Sepolia.`);
  }
  const word = async (offset: bigint): Promise<Address> => {
    const value = await publicClient.getStorageAt({ address: record.game, slot: `0x${(CONFIG_SLOT + offset).toString(16)}` as Hex });
    if (!value || BigInt(value) === 0n) halt("the game's Zama configuration could not be read from its storage.");
    return getAddress(`0x${value.slice(-40)}`);
  };
  const [acl, executor, kmsVerifier] = [await word(0n), await word(1n), await word(2n)];
  const inputVerifier = await publicClient.readContract({ address: executor, abi: executorAbi, functionName: "getInputVerifierAddress" });
  const hcuLimit = await publicClient.readContract({ address: executor, abi: executorAbi, functionName: "getHCULimitAddress" });
  const hosts: Hosts = { acl, executor, kmsVerifier, inputVerifier, hcuLimit };
  const readable = [record.game, record.island, record.outfitter, record.cusdt, record.usdt, ...Object.values(hosts)];
  return {
    ...record,
    hosts,
    maySend(to, functionName) {
      const role = isAddressEqual(to, record.game)
        ? "game"
        : isAddressEqual(to, record.island)
          ? "island"
          : isAddressEqual(to, record.outfitter)
            ? "outfitter"
            : isAddressEqual(to, record.cusdt)
              ? "cusdt"
              : undefined;
      if (role === undefined) halt(`a script tried to send a transaction to ${to}, which is not in the deployment record.`);
      if (!SENDS[role].includes(functionName)) halt(`a script tried to send ${functionName} to ${to}, which this audit does not send.`);
    },
    mayRead(address) {
      if (!readable.some((allowed) => isAddressEqual(allowed, address))) halt(`a script tried to read ${address}, which is outside this audit's scope.`);
    },
  };
}
