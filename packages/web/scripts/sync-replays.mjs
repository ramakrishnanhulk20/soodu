import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, "../../contracts/deployments/sepolia-replays.json");
const target = resolve(here, "../src/data/replays.json");

if (!existsSync(source)) {
  console.error(`Replay file not found: ${source}`);
  console.error("Run the export in packages/contracts first (npm run export:replays).");
  process.exit(1);
}

mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log(`Copied ${source} to ${target}`);
