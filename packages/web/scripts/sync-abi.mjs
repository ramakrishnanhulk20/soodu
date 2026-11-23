import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sourceDir = resolve(here, "../../contracts/deployments/abi");
const targetDir = resolve(here, "../src/data/abi");
const SEPOLIA = 11155111;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

if (!existsSync(sourceDir)) {
  console.error(`ABI folder not found: ${sourceDir}`);
  console.error("Run the export in packages/contracts first (npm run export:abi).");
  process.exit(1);
}

function fail(file, reason) {
  console.error(`${file}: ${reason}. Nothing was written.`);
  process.exit(1);
}

const sources = readdirSync(sourceDir).filter((name) => name.endsWith(".json")).sort();
if (sources.length === 0) fail(sourceDir, "holds no .json files");

// Every file is checked before any is written, so a bad export never leaves a half-synced folder.
const outputs = sources.map((file) => {
  const name = basename(file, ".json");
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) fail(file, "the file name is not a plain identifier");
  let json;
  try {
    json = JSON.parse(readFileSync(resolve(sourceDir, file), "utf8"));
  } catch {
    fail(file, "is not valid JSON");
  }
  if (json.chainId !== SEPOLIA) fail(file, `chainId is ${json.chainId}, not ${SEPOLIA}`);
  if (!Array.isArray(json.abi) || json.abi.length === 0) fail(file, "has no abi list");

  const lines = [
    `// Written by scripts/sync-abi.mjs from packages/contracts/deployments/abi/${file}. Run npm run sync:abi to refresh.`,
  ];
  if (name === "ZamaHost") {
    const entries = Object.entries(json.addresses ?? {});
    if (entries.length === 0 || entries.some(([, value]) => !ADDRESS.test(value))) fail(file, "addresses is missing or holds a bad address");
    lines.push(`export const addresses = ${JSON.stringify(json.addresses, null, 2)} as const;`);
  } else if (name !== "errors") {
    if (!ADDRESS.test(json.address ?? "")) fail(file, "address is missing or not a 20-byte hex address");
    lines.push(`export const address = "${json.address}" as const;`);
    if (json.deployBlock !== undefined) {
      if (!Number.isSafeInteger(json.deployBlock) || json.deployBlock <= 0) fail(file, "deployBlock is not a positive whole number");
      lines.push(`export const deployBlock = ${json.deployBlock}n;`);
    }
  }
  lines.push(`export const abi = ${JSON.stringify(json.abi, null, 2)} as const;`, "");
  return { target: `${name}.ts`, text: lines.join("\n") };
});

mkdirSync(targetDir, { recursive: true });
const wanted = new Set(outputs.map((output) => output.target));
for (const old of readdirSync(targetDir)) {
  if (old.endsWith(".ts") && !wanted.has(old)) rmSync(resolve(targetDir, old));
}
for (const { target, text } of outputs) writeFileSync(resolve(targetDir, target), text);
console.log(`Wrote ${outputs.length} files to ${targetDir}: ${outputs.map((output) => output.target).join(", ")}`);
