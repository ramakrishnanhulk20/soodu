// Runs one Foundry command (forge, cast or anvil) with the RPC endpoint handed over in the environment,
// and prints its output with the endpoint and the wallet key stripped. Read-only helper: the scripts use
// it for forge build and forge test, which execute locally and never broadcast.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { redact, rpcUrl } from "./env.js";

export const SECURITY_DIR = fileURLToPath(new URL("../../", import.meta.url));

export type Ran = { code: number; output: string };

export function foundry(command: string, args: readonly string[], extraEnv: Record<string, string> = {}, quiet = false): Promise<Ran> {
  if (!["forge", "cast"].includes(command)) throw new Error(`only forge and cast are run from here, not ${command}`);
  if (args.includes("--broadcast") || args[0] === "create" || args[0] === "send" || args[0] === "script") {
    throw new Error("this project's security scripts never deploy or broadcast through Foundry");
  }
  const path = [join(homedir(), ".foundry", "bin"), process.env.PATH ?? ""].join(delimiter);
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: SECURITY_DIR,
      env: { ...process.env, PATH: path, SEPOLIA_RPC_URL: rpcUrl, ETH_RPC_URL: rpcUrl, FOUNDRY_DISABLE_NIGHTLY_WARNING: "1", ...extraEnv },
      shell: false,
    });
    let output = "";
    const take = (chunk: Buffer): void => {
      const text = redact(chunk.toString("utf8"));
      output += text;
      if (!quiet) process.stdout.write(text);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

const invokedDirectly = process.argv[1] !== undefined && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
if (invokedDirectly) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === undefined) {
    console.log("usage: tsx attacks/lib/with-rpc.ts <forge|cast> <args...>");
    process.exit(2);
  }
  foundry(command, rest).then(
    (ran) => process.exit(ran.code),
    (error: unknown) => {
      console.log(redact(String(error)));
      process.exit(1);
    },
  );
}
