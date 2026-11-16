// Runs the attacker contracts in security/contracts against a local fork of Sepolia with forge test.
// Nothing is deployed or broadcast: the fork is a local EVM that reads Sepolia's state. Two fork-only
// players need real encrypted inputs for their digs, so those are made once through the SDK, the same
// request any player's browser sends, and kept in security/results/fork-inputs.json (public data).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Address, type Hex, getAddress, keccak256, toBytes } from "viem";
import type { Campaign } from "./campaign.js";
import type { Attack } from "./report.js";
import { foundry } from "./with-rpc.js";
import { encrypt } from "./zama.js";

const INPUTS_PATH = fileURLToPath(new URL("../../results/fork-inputs.json", import.meta.url));

/** Addresses nobody holds a key for. They exist only as players inside the fork. */
const nobody = (name: string): Address => getAddress(`0x${keccak256(toBytes(name)).slice(-40)}`);
export const FORK_ALICE = nobody("soodu-security-fork-alice");
export const FORK_PROBE = nobody("soodu-security-fork-probe");

type Inputs = { alice: { squares: Hex[]; proof: Hex }; probe: { squares: Hex[]; proof: Hex } };

async function forkInputs(c: Campaign): Promise<Inputs> {
  const key = c.chain.scope.game.toLowerCase();
  const all = existsSync(INPUTS_PATH) ? (JSON.parse(readFileSync(INPUTS_PATH, "utf8")) as Record<string, Inputs>) : {};
  if (all[key]) return all[key];
  const squares = [{ type: "euint8", value: 0x4bn }, { type: "euint8", value: 0xa3n }] as const;
  const alice = await encrypt(c.sdk, squares, c.chain.scope.game, FORK_ALICE);
  const probe = await encrypt(c.sdk, squares, c.chain.scope.game, FORK_PROBE);
  all[key] = { alice: { squares: alice.handles, proof: alice.proof }, probe: { squares: probe.handles, proof: probe.proof } };
  writeFileSync(INPUTS_PATH, `${JSON.stringify(all, null, 2)}\n`, "utf8");
  return all[key];
}

export type ForkRun = { passed: string[]; failed: string[]; output: string };

/**
 * Runs the forge tests of one contract on a fork and reports each: a passing test is an attack that was
 * refused (or a check that held), a failing one is a finding to look at.
 */
export async function runFork(
  attack: Attack,
  c: Campaign,
  contract: string,
  what: Record<string, string>,
  options: { isolate?: boolean; test?: string } = {},
): Promise<ForkRun> {
  const inputs = await forkInputs(c);
  const { scope } = c.chain;
  const env = {
    SOODU_GAME: scope.game,
    SOODU_OUTFITTER: scope.outfitter,
    SOODU_CUSDT: scope.cusdt,
    SOODU_USDT: scope.usdt,
    FORK_ALICE,
    FORK_ALICE_SQUARES: inputs.alice.squares.join(","),
    FORK_ALICE_PROOF: inputs.alice.proof,
    FORK_PROBE,
    FORK_PROBE_SQUARES: inputs.probe.squares.join(","),
    FORK_PROBE_PROOF: inputs.probe.proof,
  };
  // With --isolate every call a test makes is its own transaction, as on chain, so Zama's per-transaction
  // compute meter and its transaction-long grants start fresh for each call.
  const flags = [...(options.test ? ["--match-test", options.test] : []), ...(options.isolate ? ["--isolate"] : [])];
  const command = `forge test --match-contract ${contract} -vv${flags.length ? ` ${flags.join(" ")}` : ""}`;
  console.log("The command needs SEPOLIA_RPC_URL and the fork inputs in the environment; npm run attack sets them.");
  console.log(`Local fork of Sepolia (nothing is sent to the chain): cd security && ${command}`);
  const ran = await foundry("forge", ["test", "--match-contract", contract, "-vv", ...flags], env, true);
  console.log(ran.output.trimEnd());
  const passed: string[] = [];
  const failed: string[] = [];
  for (const line of ran.output.split(/\r?\n/)) {
    const pass = /^\[PASS\]\s+(\w+)/.exec(line.trim());
    const fail = /^\[FAIL[^\]]*\]\s+(\w+)/.exec(line.trim());
    if (pass && !passed.includes(pass[1]!)) passed.push(pass[1]!);
    // Forge prints a failing test twice, once in the run and once in its closing summary.
    if (fail && !failed.includes(fail[1]!)) failed.push(fail[1]!);
  }
  console.log("");
  for (const test of passed) {
    const text = what[test] ?? test;
    if (text.startsWith("HELD ")) attack.held(`${text.slice(5)} (fork test ${test})`);
    else attack.refused(text, "refused on the fork of the live game", `fork test ${test}`);
  }
  for (const test of failed) attack.succeeded(`fork test ${test} failed: ${what[test] ?? test}`, "see the forge output above");
  if (passed.length + failed.length === 0) attack.succeeded(`forge ran no test of ${contract} (exit code ${ran.code})`, "see the forge output above");
  for (const test of Object.keys(what)) {
    if (!passed.includes(test) && !failed.includes(test)) attack.untested(what[test]!, `fork test ${test} did not run`);
  }
  return { passed, failed, output: ran.output };
}
