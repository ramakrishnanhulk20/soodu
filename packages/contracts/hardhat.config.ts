import fhevmPlugin from "@fhevm/hardhat-plugin-v3";
import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { config as loadEnv } from "dotenv";
import { defineConfig } from "hardhat/config";
import { fileURLToPath } from "node:url";

// The one .env for the whole project lives at the repository root, two levels up. It is parsed into a
// private object so keys meant for other parts of the product never reach this process's environment.
const env: Record<string, string> = {};
loadEnv({ path: fileURLToPath(new URL("../../.env", import.meta.url)), quiet: true, processEnv: env });

const DEFAULT_SEPOLIA_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";

function deployerAccounts(): string[] {
  const raw = env.DEPLOYER_PRIVATE_KEY?.trim();
  if (!raw) return [];
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  // A malformed key would make Hardhat reject the whole config, local tests included.
  return /^0x[0-9a-fA-F]{64}$/.test(key) ? [key] : [];
}

const etherscanApiKey = env.ETHERSCAN_API_KEY?.trim();

export default defineConfig({
  plugins: [hardhatToolboxMochaEthers, fhevmPlugin],
  solidity: {
    version: "0.8.27",
    settings: {
      evmVersion: "cancun",
      optimizer: { enabled: true, runs: 800 },
      metadata: { bytecodeHash: "none" },
    },
  },
  networks: {
    sepolia: {
      type: "http",
      chainType: "l1",
      chainId: 11155111,
      url: env.SEPOLIA_RPC_URL?.trim() || DEFAULT_SEPOLIA_RPC_URL,
      accounts: deployerAccounts(),
    },
  },
  verify: {
    // The plugin refuses an empty Etherscan key, so without one Etherscan is switched off and
    // scripts/verify.ts reports it as skipped. Blockscout and Sourcify need no key.
    etherscan: etherscanApiKey ? { apiKey: etherscanApiKey } : { enabled: false },
    blockscout: { enabled: true },
    sourcify: { enabled: true },
  },
});
