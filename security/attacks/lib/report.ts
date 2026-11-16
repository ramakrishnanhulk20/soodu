// One attack script's output. Everything printed goes through redact() and into security/results/<name>.log.
// Each line is REFUSED (an attack that failed as it should), HELD (a check that passed), SUCCEEDED (an
// attack that worked or a check that failed: a finding) or NOT TESTED. The last line is the verdict.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Hex } from "viem";
import { type CallOutcome, type TxRow, txLink } from "./chain.js";
import { redact } from "./env.js";

const lines: string[] = [];
let logName: string | undefined;

function emit(stream: NodeJS.WriteStream, parts: unknown[]): void {
  const text = redact(parts.map((part) => (typeof part === "string" ? part : String(part))).join(" "));
  lines.push(text);
  stream.write(`${text}\n`);
}

console.log = (...parts: unknown[]) => emit(process.stdout, parts);
console.info = console.log;
console.warn = (...parts: unknown[]) => emit(process.stdout, parts);
console.error = (...parts: unknown[]) => emit(process.stdout, parts);

function save(): void {
  if (logName === undefined) return;
  const dir = fileURLToPath(new URL("../../results/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}${logName}.log`, `${lines.join("\n")}\n`, "utf8");
}

process.on("exit", save);

export class Attack {
  refusals = 0;
  holds = 0;
  findings: string[] = [];
  gaps: string[] = [];

  constructor(
    readonly claim: string,
    readonly name: string,
    readonly title: string,
  ) {
    logName = name;
    console.log(`${claim} ${title}`);
    console.log(`Run at ${new Date().toISOString()} on Sepolia (11155111). Script: security/attacks/${name}.ts`);
    console.log("");
  }

  /** An attack that was refused the way it should be. */
  refused(attack: string, why: string, evidence = ""): void {
    this.refusals++;
    console.log(`REFUSED ${attack}: ${why}${evidence ? ` [${evidence}]` : ""}`);
  }

  /** A check that passed. */
  held(what: string, evidence = ""): void {
    this.holds++;
    console.log(`HELD ${what}${evidence ? ` [${evidence}]` : ""}`);
  }

  /** An attack that worked, or a check that failed. This is a finding. */
  succeeded(what: string, evidence = ""): void {
    this.findings.push(what);
    console.log(`SUCCEEDED ${what}${evidence ? ` [${evidence}]` : ""}`);
  }

  check(ok: boolean, what: string, evidence = ""): boolean {
    if (ok) this.held(what, evidence);
    else this.succeeded(`CHECK FAILED: ${what}`, evidence);
    return ok;
  }

  /** The call must revert with one of `wanted`; a success or another error is a finding. */
  expectRevert(attack: string, outcome: CallOutcome, wanted: readonly string[], evidence = ""): boolean {
    if (!outcome.reverted) {
      this.succeeded(`${attack}: the call went through, expected ${wanted.join(" or ")}`, evidence);
      return false;
    }
    if (wanted.includes(outcome.name)) {
      this.refused(attack, `reverted ${outcome.detail}`, evidence);
      return true;
    }
    this.succeeded(`${attack}: reverted ${outcome.detail}, expected ${wanted.join(" or ")}`, evidence);
    return false;
  }

  /** Something this script could not test, and why. It keeps the verdict from reading as complete. */
  untested(what: string, why: string): void {
    this.gaps.push(what);
    console.log(`NOT TESTED ${what}: ${why}`);
  }

  note(text: string): void {
    console.log(`  ${text}`);
  }

  tx(step: string, hash: Hex): string {
    return `${step} ${txLink(hash)}`;
  }

  /** Prints the transactions sent and the verdict, saves the log, and exits. */
  finish(rows: readonly TxRow[] = []): never {
    console.log("");
    if (rows.length > 0) {
      console.log("Transactions sent by the security wallet in this run:");
      for (const row of rows) {
        console.log(`  ${row.step}: ${row.hash} block ${row.block} ${row.status} gas ${row.gasUsed} of ${row.gasLimit}`);
      }
    } else {
      console.log("No transaction was sent in this run.");
    }
    const counts = `${this.refusals} attacks refused, ${this.holds} checks held`;
    const gaps = this.gaps.length > 0 ? `; NOT TESTED: ${this.gaps.length} (${this.gaps.join("; ")})` : "";
    if (this.findings.length > 0) {
      console.log(`RESULT ${this.claim}: ATTACK SUCCEEDED, ${this.findings.length} finding(s) (${counts})${gaps}`);
      for (const finding of this.findings) console.log(`  FINDING ${finding}`);
      save();
      process.exit(1);
    }
    console.log(`RESULT ${this.claim}: ${this.refusals > 0 ? "REFUSED as expected" : "HELD as expected"} (${counts})${gaps}`);
    save();
    process.exit(0);
  }

  /** Ends the run on an error that is neither a refusal nor a finding. */
  crash(error: unknown, rows: readonly TxRow[] = []): never {
    console.log("");
    for (const row of rows) console.log(`  sent ${row.step}: ${row.hash} block ${row.block} ${row.status}`);
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.log(`RESULT ${this.claim}: DID NOT FINISH (${redact(text).split("\n").slice(0, 4).join(" | ")}); ${this.refusals} attacks refused, ${this.holds} checks held so far`);
    save();
    process.exit(3);
  }
}
