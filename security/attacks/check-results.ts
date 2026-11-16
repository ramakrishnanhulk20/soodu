// Not an attack. Reads every file under security/results before it is published and checks that none holds
// the security wallet's key or the RPC endpoint, then writes the verdict of each script's last run to
// results/summary.log. Every 32-byte hex string in the results is counted and sorted into encrypted-value
// handles (they carry Sepolia's chain id) and the rest, which are transaction hashes, block hashes, event
// topics and proof bytes. The key itself is never printed: the check is whether redacting changes the file.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_RPC_URL, redact, rpcIsDefault, securityKey } from "./lib/env.js";

const DIR = fileURLToPath(new URL("../results/", import.meta.url));
const CHAIN_MARK = "0000000000aa36a7";

function main(): void {
  if (securityKey() === undefined) {
    console.log("SECURITY_TESTNET_KEY is not set, so there is nothing to compare the results with. Nothing checked.");
    process.exit(2);
  }
  const files = readdirSync(DIR).filter((name) => name !== "summary.log").sort();
  let leaks = 0;
  let handles = 0;
  let others = 0;
  const verdicts: string[] = [];
  for (const name of files) {
    const text = readFileSync(`${DIR}${name}`, "utf8");
    if (redact(text) !== text) {
      leaks++;
      console.log(`LEAK ${name} holds the wallet key or the RPC endpoint`);
    }
    if (/PRIVATE_KEY|SECURITY_TESTNET_KEY\s*=|mnemonic|seed phrase/i.test(text)) {
      leaks++;
      console.log(`LEAK ${name} names a key or a seed phrase`);
    }
    for (const match of text.matchAll(/(?:0x)?[0-9a-fA-F]{64}/g)) {
      const hex = match[0].replace(/^0x/, "").toLowerCase();
      if (hex.slice(44, 60) === CHAIN_MARK) handles++;
      else others++;
    }
    if (name.endsWith(".log") && !/\.run\d\.log$/.test(name)) {
      const verdict = text.split(/\r?\n/).filter((line) => line.startsWith("RESULT ")).pop();
      verdicts.push(`${name.replace(/\.log$/, "")}: ${verdict ?? "no verdict line"}`);
    }
  }
  console.log(`${files.length} files read in security/results.`);
  console.log(`32-byte hex strings: ${handles} encrypted-value handles, ${others} other (transaction and block hashes, topics, proof bytes). None is the wallet key: ${leaks === 0}.`);
  console.log(`RPC endpoint: ${rpcIsDefault ? `the public default, ${DEFAULT_RPC_URL}, which is no secret` : "a private one from SEPOLIA_RPC_URL; it appears in no file"}.`);
  const header = `Verdict of the last run of each script, collected ${new Date().toISOString()} from the logs beside this file.`;
  writeFileSync(`${DIR}summary.log`, `${[header, ...verdicts].join("\n")}\n`, "utf8");
  for (const line of verdicts) console.log(line);
  console.log(leaks === 0 ? "RESULT CHECK: no key and no private endpoint in security/results" : `RESULT CHECK: ${leaks} LEAK(S) FOUND`);
  process.exit(leaks === 0 ? 0 : 1);
}

main();
