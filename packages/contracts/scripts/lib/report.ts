// The one place the prove scripts print results. Every line is PASS, REFUSED or SURPRISE with the
// seconds it took; the counts decide the exit code.
import type { Hex } from "viem";
import { txLink } from "./chain.js";

export class Report {
  passed = 0;
  refused = 0;
  surprises = 0;
  readonly timings: { step: string; seconds: string }[] = [];

  /** A check that held. */
  pass(what: string, took: string, hash?: Hex): void {
    this.passed++;
    this.line(`PASS ${what}`, what, took, hash);
  }

  /** An attack that was refused exactly as expected. */
  refusal(attack: string, why: string, took: string): void {
    this.refused++;
    this.line(`REFUSED ${attack}: ${why}`, attack, took);
  }

  /** A check that failed, or an attack that was not refused exactly as expected. */
  surprise(what: string, took: string, hash?: Hex): void {
    this.surprises++;
    this.line(`SURPRISE ${what}`, what, took, hash);
  }

  /** PASS when `ok`, SURPRISE otherwise. Returns `ok`. */
  check(ok: boolean, what: string, took: string, hash?: Hex): boolean {
    if (ok) this.pass(what, took, hash);
    else this.surprise(what, took, hash);
    return ok;
  }

  note(text: string): void {
    console.log(`  ${text}`);
  }

  summary(): string {
    return `${this.passed} checks passed, ${this.refused} attacks refused, ${this.surprises} surprises`;
  }

  private line(text: string, step: string, took: string, hash?: Hex): void {
    this.timings.push({ step: step.slice(0, 70), seconds: took });
    console.log(`${text} (${took} s)${hash ? ` ${txLink(hash)}` : ""}`);
  }
}
