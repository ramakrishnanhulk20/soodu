// Runs the attack scripts, one after another. The last step, check-results, reads every saved log for
// secrets and writes each script's verdict to security/results/summary.log.
//   npm run attack:all              every script, in the order that lets them share the wallet's test hunts
//   npm run attack -- c1-3-inputs   one script by name (more names may follow)
// It builds the contracts first: the scripts read the game's ABI from that build, and recon compares the
// build with the bytecode that is live. Scripts run one at a time because they share one wallet and one
// journal of its hunts. A full run waits out one reveal delay (96 blocks, about 20 minutes).
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { foundry } from "./lib/with-rpc.js";

const ORDER = [
  "recon",
  "c10-1-outfitter",
  "c3-5-fee-iff-paid",
  "c4-1-zero-stage",
  "c1-1-sealed",
  "c1-3-inputs",
  "c1-2-no-lend",
  "c6-1-shape",
  "c4-2-transitions",
  "c3-6-genuine-callback",
  "c3-7-owner",
  "c3-3-payout",
  "c3-1-solvency",
  "c3-2-deposits",
  "c3-8-reentry",
  "c3-9-no-origin",
  "c1-4-treasure-once",
  "c1-6-treasure-draw",
  "c5-1-compute",
  "c5-3-capacity",
  "c5-4-shared-meter",
  "c1-5-reveal-delay",
  "c4-4-confirm-reveal",
  "c4-3-zero-dig",
  "c9-3-unpaid-proof",
  "c2-1-clue-rule",
  "c2-2-no-wrap",
  "c2-3-every-byte-valid",
  "c3-4-winnings-once",
  "c6-2-padding",
  "c5-2-bounded-loop",
  "i3-5-owner",
  "i4-1-transitions",
  "i1-1-sealed",
  "i2-settle",
  "i6-1-shape",
  "tidy",
  "check-results",
];

const HERE = fileURLToPath(new URL("./", import.meta.url));
const SECURITY_DIR = fileURLToPath(new URL("../", import.meta.url));

function run(name: string): Promise<{ code: number; result: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", `${HERE}${name}.ts`], { cwd: SECURITY_DIR, env: process.env });
    let result = "";
    const take = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      process.stdout.write(text);
      for (const line of text.split(/\r?\n/)) if (line.startsWith("RESULT ")) result = line;
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, result: result || `RESULT ${name}: no verdict printed (exit code ${code})` }));
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((arg) => arg !== "--only");
  const wanted = args.length > 0 ? args.map((arg) => arg.replace(/\.ts$/, "")) : ORDER;
  const unknown = wanted.filter((name) => !ORDER.includes(name));
  if (unknown.length > 0) {
    console.log(`No such attack script: ${unknown.join(", ")}. The scripts are: ${ORDER.join(", ")}.`);
    process.exit(2);
  }
  const build = await foundry("forge", ["build"], {}, true);
  if (build.code !== 0) {
    console.log(build.output);
    console.log("forge build failed. Nothing was run.");
    process.exit(2);
  }
  const lines: string[] = [`Run at ${new Date().toISOString()} on Sepolia (11155111).`];
  let worst = 0;
  for (const name of wanted) {
    console.log("");
    console.log(`===== ${name} =====`);
    const { code, result } = await run(name);
    lines.push(`${name}: ${result}`);
    worst = Math.max(worst, code);
  }
  console.log("");
  console.log("===== summary =====");
  for (const line of lines) console.log(line);
  process.exit(worst);
}

main().catch((error: unknown) => {
  console.log(String(error));
  process.exit(3);
});
