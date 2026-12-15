// Verifies the Sepolia deployment recorded in deployments/sepolia.json on Etherscan, Blockscout and
// Sourcify, from the same build it was deployed from, then records what each explorer reports there.
// Run: npm run verify:sepolia
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyContract } from "@nomicfoundation/hardhat-verify/verify";
import { config as loadEnv } from "dotenv";
import hre from "hardhat";

type Name = "SoloHunt" | "Outfitter" | "SharedIsland";
type Explorer = "etherscan" | "blockscout" | "sourcify";
type Entry = { address: string; txHash: string; constructorArgs: string[] };
type Deployment = { chainId: number; contracts: Partial<Record<Name, Entry>>; verification: Record<Explorer, Record<Name, string>> };

const SEPOLIA_CHAIN_ID = 11_155_111;
const ALL_NAMES: readonly Name[] = ["SoloHunt", "Outfitter", "SharedIsland"];
/** Deployed by its own script (npm run deploy:island), so a record without it is still complete. */
const OPTIONAL: ReadonlySet<Name> = new Set(["SharedIsland"]);
const SOURCES: Record<Name, string> = {
  SoloHunt: "contracts/SoloHunt.sol:SoloHunt",
  Outfitter: "contracts/Outfitter.sol:Outfitter",
  SharedIsland: "contracts/SharedIsland.sol:SharedIsland",
};
const BLOCKSCOUT_API = "https://eth-sepolia.blockscout.com/api/v2/smart-contracts";
const SOURCIFY_API = `https://sourcify.dev/server/v2/contract/${SEPOLIA_CHAIN_ID}`;
const LINKS: Record<Explorer, (address: string) => string> = {
  etherscan: (address) => `https://sepolia.etherscan.io/address/${address}#code`,
  blockscout: (address) => `https://eth-sepolia.blockscout.com/address/${address}?tab=contract`,
  sourcify: (address) => `https://repo.sourcify.dev/${SEPOLIA_CHAIN_ID}/${address}`,
};
const VERIFIED = new Set(["full match", "partial match", "verified"]);
const SKIPPED = "skipped: ETHERSCAN_API_KEY not set";
// Explorers index a new contract and publish a fresh verification some seconds after the fact.
const ATTEMPTS = 4;
const RETRY_MS = 20_000;
const REQUEST_TIMEOUT_MS = 20_000;

// Read only to scrub them out of any error text before it is printed.
const env: Record<string, string> = {};
loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true, processEnv: env });
const hidden = [env.SEPOLIA_RPC_URL?.trim(), env.ETHERSCAN_API_KEY?.trim()].filter((value): value is string => !!value);
const recordPath = fileURLToPath(new URL("../deployments/sepolia.json", import.meta.url));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
  return hidden.reduce((out, secret) => out.split(secret).join("<hidden>"), text).slice(0, 400);
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return response.json().catch(() => undefined);
}

/** Sourcify's v2 lookup: "exact_match" means the metadata matched too, "match" means the code matched. */
async function sourcifyStatus(address: string): Promise<string> {
  const body = (await getJson(`${SOURCIFY_API}/${address}`)) as { match?: string | null } | undefined;
  if (body?.match === "exact_match") return "full match";
  if (body?.match === "match") return "partial match";
  return "not verified";
}

async function blockscoutStatus(address: string): Promise<string> {
  const body = (await getJson(`${BLOCKSCOUT_API}/${address}`)) as
    | { is_verified?: boolean; is_fully_verified?: boolean; is_partially_verified?: boolean }
    | undefined;
  if (body?.is_fully_verified) return "full match";
  if (body?.is_partially_verified) return "partial match";
  if (body?.is_verified) return "verified";
  return "not verified";
}

async function main(): Promise<boolean> {
  if (hre.globalOptions.buildProfile !== "default" || hre.globalOptions.network !== "sepolia") {
    // Hardhat's automatic production profile drops this project's optimizer and metadata settings, so
    // verifying from it would submit a build that does not match the deployed code.
    console.log("Run this through npm run verify:sepolia, which uses the sepolia network and the default build profile.");
    return false;
  }
  const record = JSON.parse(readFileSync(recordPath, "utf8")) as Deployment;
  if (record.chainId !== SEPOLIA_CHAIN_ID) {
    console.log("deployments/sepolia.json is not a Sepolia record.");
    return false;
  }
  const NAMES = ALL_NAMES.filter((name) => !OPTIONAL.has(name) || !!record.contracts[name]?.address);
  for (const explorer of ["etherscan", "blockscout", "sourcify"] as const) record.verification[explorer] ??= {} as Record<Name, string>;
  const entries = {} as Record<Name, Entry>;
  for (const name of NAMES) {
    const entry = record.contracts[name];
    if (!entry?.address) {
      console.log(`deployments/sepolia.json has no ${name}. Run npm run deploy:sepolia first.`);
      return false;
    }
    entries[name] = entry;
  }

  const etherscanOn = hre.config.verify.etherscan.enabled;
  const explorers: Explorer[] = etherscanOn ? ["etherscan", "blockscout", "sourcify"] : ["blockscout", "sourcify"];
  if (!etherscanOn) {
    console.log("Etherscan: skipped, ETHERSCAN_API_KEY not set");
    for (const name of NAMES) record.verification.etherscan[name] = SKIPPED;
  }

  const etherscan = etherscanOn ? (await hre.network.create()).verification.etherscan : undefined;
  const lookups: Record<Explorer, (address: string) => Promise<string>> = {
    etherscan: async (address) => ((await etherscan?.isVerified(address)) ? "verified" : "not verified"),
    blockscout: blockscoutStatus,
    sourcify: sourcifyStatus,
  };

  for (const explorer of explorers) {
    for (const name of NAMES) {
      const { address, constructorArgs, txHash } = entries[name];
      console.log(`\n--- ${explorer}: ${name} at ${address}`);
      // Blockscout rate-limits the API the plugin's own check uses, so a rerun asks the lookup first.
      if (explorer !== "etherscan") {
        const before = await lookups[explorer](address).catch(() => "not verified");
        if (VERIFIED.has(before)) {
          console.log(`${explorer} already reports ${name} verified (${before}), not submitted again.`);
          continue;
        }
      }
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        try {
          await verifyContract(
            {
              address,
              constructorArgs,
              contract: SOURCES[name],
              provider: explorer,
              creationTxHash: explorer === "sourcify" ? txHash : undefined,
            },
            hre,
          );
          break;
        } catch (error) {
          console.log(`${explorer} refused ${name}, attempt ${attempt} of ${ATTEMPTS}: ${safeText(error)}`);
          if (attempt < ATTEMPTS) await sleep(RETRY_MS);
        }
      }
    }
  }

  console.log("");
  let ok = true;
  for (const explorer of explorers) {
    for (const name of NAMES) {
      const { address } = entries[name];
      let status = "not verified";
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        try {
          status = await lookups[explorer](address);
        } catch (error) {
          status = `lookup failed: ${safeText(error)}`;
        }
        if (VERIFIED.has(status) || attempt === ATTEMPTS) break;
        await sleep(RETRY_MS);
      }
      record.verification[explorer][name] = status;
      if (!VERIFIED.has(status)) ok = false;
      console.log(`${VERIFIED.has(status) ? "PASS" : "FAIL"}  ${explorer} ${name}: ${status}  ${LINKS[explorer](address)}`);
    }
  }
  if (!etherscanOn) console.log("SKIP  etherscan: ETHERSCAN_API_KEY not set");

  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log("Results recorded in deployments/sepolia.json.");
  console.log(ok ? "Verify PASSED." : "Verify FAILED.");
  return ok;
}

try {
  process.exitCode = (await main()) ? 0 : 1;
} catch (error) {
  console.log(`Verify stopped: ${safeText(error)}`);
  process.exitCode = 1;
}
