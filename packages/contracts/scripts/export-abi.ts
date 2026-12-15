// Writes deployments/abi/, the files the browser builds every call, event read and revert message from.
// Nothing in them is typed by hand: each entry is copied from a build artifact or an installed package, and
// each address comes from deployments/sepolia.json or from Zama's own published Sepolia settings, which must
// agree in both places they are written. Read only: it sends nothing, needs no key and makes no request.
//
// Run from packages/contracts: npm run export:abi
// Exit codes: 0 when every file was written; 1 on any failed check, and then nothing is written.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AbiParameter, type Address, type Hex, getAddress, isAddress, isAddressEqual, keccak256, stringToHex } from "viem";
import { entryPoint07Abi, entryPoint07Address } from "viem/account-abstraction";
import { sepolia as fheSepolia } from "@zama-fhe/sdk/chains";

const SEPOLIA_CHAIN_ID = 11_155_111;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(ROOT, "deployments", "abi");
const MODULES = join(ROOT, "node_modules");
const OZ_BUILD = join(MODULES, "@openzeppelin", "confidential-contracts", "build", "contracts");
const HOST = join(MODULES, "@fhevm", "host-contracts-cleartext");
const ZAMA_CONFIG = join(MODULES, "@fhevm", "solidity", "config", "ZamaConfig.sol");

// The browser's own selection, by name. Each must match exactly this many overloads in the source ABI, so a
// renamed or added overload in a package upgrade stops the run instead of slipping through.
const CUSDT_FUNCTIONS: Record<string, number> = { confidentialBalanceOf: 1, confidentialTransferAndCall: 2, confidentialTransfer: 2 };
const CUSDT_EVENTS: Record<string, number> = { ConfidentialTransfer: 1 };
const KMS_FUNCTIONS: Record<string, number> = { verifyDecryptionEIP712KMSSignatures: 1 };
const ENTRY_POINT_EVENTS: Record<string, number> = { UserOperationEvent: 1, UserOperationRevertReason: 1 };
/** Zama's host contracts that run inside a game or token call, so their errors can surface in a revert. */
const HOST_IN_CALL = ["ACL", "FHEVMExecutor", "InputVerifier", "HCULimit"] as const;

type Entry = { type: string; name?: string; inputs?: readonly AbiParameter[] } & Record<string, unknown>;
type AbiFile = Record<string, unknown> & { abi: Entry[] };

function fail(reason: string): never {
  console.log(`export-abi stopped: ${reason}. Nothing was written.`);
  process.exit(1);
}

function readJson(path: string): unknown {
  if (!existsSync(path)) fail(`${path.slice(ROOT.length)} is missing; run npm install and npm run compile`);
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

/** Artifacts and package ABIs come either as a bare array or as an object with an abi field. */
function abiOf(path: string): Entry[] {
  const json = readJson(path) as { abi?: unknown } | unknown[];
  const abi = Array.isArray(json) ? json : json.abi;
  if (!Array.isArray(abi)) fail(`${path.slice(ROOT.length)} holds no ABI array`);
  return abi as Entry[];
}

function address(value: unknown, label: string): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) fail(`${label} is not an address`);
  return getAddress(value);
}

/** Keeps the entries of `type` named in `wanted`, and only when each name has exactly the expected overloads. */
function pick(abi: readonly Entry[], type: string, wanted: Record<string, number>, from: string): Entry[] {
  const picked = abi.filter((e) => e.type === type && e.name !== undefined && e.name in wanted);
  for (const [name, count] of Object.entries(wanted)) {
    const found = picked.filter((e) => e.name === name).length;
    if (found !== count) fail(`${from} has ${found} ${type} entries named ${name}, expected ${count}`);
  }
  return picked;
}

function canonicalType(p: AbiParameter): string {
  if (!p.type.startsWith("tuple")) return p.type;
  const components = (p as { components?: readonly AbiParameter[] }).components ?? [];
  return `(${components.map(canonicalType).join(",")})${p.type.slice("tuple".length)}`;
}

function signatureOf(e: Entry): string {
  return `${e.name ?? ""}(${(e.inputs ?? []).map(canonicalType).join(",")})`;
}

function selectorOf(e: Entry): Hex {
  return keccak256(stringToHex(signatureOf(e))).slice(0, 10) as Hex;
}

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function declaredErrors(source: string): Set<string> {
  return new Set([...withoutComments(source).matchAll(/\berror\s+([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1]!));
}

/** An OpenZeppelin import resolves from the host package's own pinned copy first, as its compiler saw it. */
function resolveImport(spec: string): string {
  for (const base of [join(HOST, "node_modules"), MODULES]) {
    const path = join(base, ...spec.split("/"));
    if (existsSync(path)) return path;
  }
  fail(`the host contracts import ${spec}, which is not installed`);
}

/**
 * The errors a Zama host contract can raise: those declared in its own source and in every OpenZeppelin file
 * it imports directly, kept only where the ABI Zama ships for it lists them. The shipped ABI belongs to the
 * cleartext test build, which adds errors of its own; going by the real source keeps those out.
 */
function hostErrors(name: string): Entry[] {
  const sourcePath = join(HOST, "src", "contracts", `${name}.sol`);
  if (!existsSync(sourcePath)) fail(`the host source ${name}.sol is missing`);
  const source = readFileSync(sourcePath, "utf8");
  const names = declaredErrors(source);
  const own = new Set(names);
  for (const m of withoutComments(source).matchAll(/^\s*import\s+[^;]*?["'](@openzeppelin\/[^"']+)["']\s*;/gm)) {
    for (const error of declaredErrors(readFileSync(resolveImport(m[1]!), "utf8"))) names.add(error);
  }
  const shipped = abiOf(join(HOST, "abi", `Cleartext${name}.json`)).filter((e) => e.type === "error" && e.name !== undefined && names.has(e.name));
  for (const error of own) {
    if (!shipped.some((e) => e.name === error)) fail(`${name}.sol declares ${error}, but Zama's shipped ABI for it does not list it`);
  }
  return shipped;
}

/** Zama writes its Sepolia addresses twice: in ZamaConfig, which the game compiled in, and in the SDK preset. */
function zamaSepolia(): { acl: Address; executor: Address; kmsVerifier: Address; inputVerifier: Address } {
  if (!existsSync(ZAMA_CONFIG)) fail("@fhevm/solidity/config/ZamaConfig.sol is missing");
  const config = withoutComments(readFileSync(ZAMA_CONFIG, "utf8"));
  const body = config.slice(config.indexOf("function _getSepoliaConfig"));
  const end = body.indexOf("function ", 1);
  const sepoliaBody = end === -1 ? body : body.slice(0, end);
  const field = (name: string): Address => {
    const m = new RegExp(`${name}\\s*:\\s*(0x[0-9a-fA-F]{40})`).exec(sepoliaBody);
    if (m === null) fail(`ZamaConfig's Sepolia config has no ${name}`);
    return address(m[1], `ZamaConfig ${name}`);
  };
  const acl = field("ACLAddress");
  const kmsVerifier = field("KMSVerifierAddress");
  if (fheSepolia.id !== SEPOLIA_CHAIN_ID) fail(`the SDK's sepolia preset has chain id ${fheSepolia.id}`);
  if (!isAddressEqual(acl, fheSepolia.aclContractAddress)) fail(`ZamaConfig's ACL ${acl} differs from the SDK preset's ${fheSepolia.aclContractAddress}`);
  if (!isAddressEqual(kmsVerifier, fheSepolia.kmsContractAddress)) {
    fail(`ZamaConfig's KMSVerifier ${kmsVerifier} differs from the SDK preset's ${fheSepolia.kmsContractAddress}`);
  }
  return { acl, executor: field("CoprocessorAddress"), kmsVerifier, inputVerifier: address(fheSepolia.inputVerifierContractAddress, "the SDK preset's InputVerifier") };
}

function main(): void {
  const deployment = readJson(join(ROOT, "deployments", "sepolia.json")) as {
    chainId?: unknown;
    tokens?: { cusdt?: unknown; usdt?: unknown };
    contracts?: Record<string, { address?: unknown; block?: unknown } | undefined>;
  };
  if (deployment.chainId !== SEPOLIA_CHAIN_ID) fail("deployments/sepolia.json is not a Sepolia record");
  const deployed = (name: string): { address: Address; deployBlock: number } => {
    const record = deployment.contracts?.[name];
    const block = record?.block;
    if (typeof block !== "number" || !Number.isSafeInteger(block) || block <= 0) fail(`deployments/sepolia.json has no deploy block for ${name}`);
    return { address: address(record?.address, `deployments/sepolia.json ${name}`), deployBlock: block };
  };
  const zama = zamaSepolia();
  const relayerUrl = fheSepolia.relayerUrl.replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+$/.test(relayerUrl)) fail(`the SDK preset's relayer URL ${relayerUrl} is not a plain https origin`);

  const project = (name: "SoloHunt" | "Outfitter" | "SharedIsland"): AbiFile => {
    const source = `artifacts/contracts/${name}.sol/${name}.json`;
    return {
      contractName: name,
      chainId: SEPOLIA_CHAIN_ID,
      ...deployed(name),
      source: `${source}, the Hardhat build of contracts/${name}.sol, without the constructor`,
      abi: abiOf(join(ROOT, ...source.split("/"))).filter((e) => e.type !== "constructor"),
    };
  };

  const ierc7984 = abiOf(join(OZ_BUILD, "IERC7984.json"));
  const cusdt: AbiFile = {
    contractName: "cUSDT",
    chainId: SEPOLIA_CHAIN_ID,
    address: address(deployment.tokens?.cusdt, "deployments/sepolia.json tokens.cusdt"),
    underlying: address(deployment.tokens?.usdt, "deployments/sepolia.json tokens.usdt"),
    source:
      "@openzeppelin/confidential-contracts 0.5.3 build: the named functions and event from IERC7984.json, every error from ERC7984ERC20Wrapper.json",
    abi: [
      ...pick(ierc7984, "function", CUSDT_FUNCTIONS, "IERC7984.json"),
      ...pick(ierc7984, "event", CUSDT_EVENTS, "IERC7984.json"),
      ...abiOf(join(OZ_BUILD, "ERC7984ERC20Wrapper.json")).filter((e) => e.type === "error"),
    ],
  };

  const kmsVerifier: AbiFile = {
    contractName: "KMSVerifier",
    chainId: SEPOLIA_CHAIN_ID,
    address: zama.kmsVerifier,
    source:
      "@fhevm/host-contracts-cleartext 0.13.1: the verify function from abi/CleartextKMSVerifier.json, and the errors src/contracts/KMSVerifier.sol and its OpenZeppelin imports declare",
    abi: [...pick(abiOf(join(HOST, "abi", "CleartextKMSVerifier.json")), "function", KMS_FUNCTIONS, "CleartextKMSVerifier.json"), ...hostErrors("KMSVerifier")],
  };

  const zamaHost: AbiFile = {
    contractName: "ZamaHost",
    chainId: SEPOLIA_CHAIN_ID,
    addresses: { ACL: zama.acl, FHEVMExecutor: zama.executor, InputVerifier: zama.inputVerifier, KMSVerifier: zama.kmsVerifier },
    relayerUrl,
    gatewayChainId: fheSepolia.gatewayChainId,
    source:
      "@fhevm/host-contracts-cleartext 0.13.1: the errors each of src/contracts/{ACL,FHEVMExecutor,InputVerifier,HCULimit}.sol and its OpenZeppelin imports declare, as listed in abi/Cleartext*.json; addresses from @fhevm/solidity 0.13.4 ZamaConfig and the @zama-fhe/sdk 3.7.2 sepolia preset, which agree",
    abi: HOST_IN_CALL.flatMap((name) => hostErrors(name)),
  };

  const entryPoint: AbiFile = {
    contractName: "EntryPoint",
    version: "0.7",
    chainId: SEPOLIA_CHAIN_ID,
    address: getAddress(entryPoint07Address),
    source: "viem 2.57.19 viem/account-abstraction: entryPoint07Address and the named events of entryPoint07Abi",
    abi: pick(entryPoint07Abi as unknown as Entry[], "event", ENTRY_POINT_EVENTS, "entryPoint07Abi"),
  };

  const files: Record<string, AbiFile> = {
    "SoloHunt.json": project("SoloHunt"),
    "SharedIsland.json": project("SharedIsland"),
    "Outfitter.json": project("Outfitter"),
    "cUSDT.json": cusdt,
    "KMSVerifier.json": kmsVerifier,
    "ZamaHost.json": zamaHost,
    "EntryPoint.json": entryPoint,
  };

  // One list to decode any revert with. Two different signatures on one selector would make a decoded name a
  // guess, so that stops the run; the same error declared in several places is kept once, with every place.
  const bySelector = new Map<Hex, { entry: Entry; signature: string; declaredIn: Set<string> }>();
  for (const [file, content] of Object.entries(files)) {
    const unique = new Map<string, Entry>();
    for (const e of content.abi) if (e.type === "error") unique.set(signatureOf(e), e);
    if (content.abi.filter((e) => e.type === "error").length !== unique.size) {
      content.abi = [...content.abi.filter((e) => e.type !== "error"), ...unique.values()];
    }
    for (const [signature, entry] of unique) {
      const selector = selectorOf(entry);
      const known = bySelector.get(selector);
      if (known !== undefined && known.signature !== signature) fail(`selector ${selector} is both ${known.signature} and ${signature}`);
      if (known === undefined) bySelector.set(selector, { entry, signature, declaredIn: new Set([file.replace(/\.json$/, "")]) });
      else known.declaredIn.add(file.replace(/\.json$/, ""));
    }
  }
  const ordered = [...bySelector.entries()].sort(([, a], [, b]) => a.signature.localeCompare(b.signature));
  files["errors.json"] = {
    contractName: "errors",
    chainId: SEPOLIA_CHAIN_ID,
    source: "every custom error in the other files of this folder, once per selector; declaredIn names the files that carry it",
    declaredIn: Object.fromEntries(ordered.map(([selector, v]) => [selector, [...v.declaredIn]])),
    abi: ordered.map(([, v]) => v.entry),
  };

  mkdirSync(OUT_DIR, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const path = join(OUT_DIR, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(content, null, 2)}\n`, "utf8");
    const count = (type: string) => content.abi.filter((e) => e.type === type).length;
    const where = typeof content.address === "string" ? ` at ${content.address}` : "";
    console.log(`deployments/abi/${name}: ${count("function")} functions, ${count("event")} events, ${count("error")} errors${where}`);
  }
  console.log(`Wrote ${Object.keys(files).length} files for chain ${SEPOLIA_CHAIN_ID}; relayer ${relayerUrl}.`);
}

main();
