// The only place a secret is read. Three names are taken from the root .env (or the shell, which wins):
// the security wallet's key, its public address, and the RPC endpoint. Every other line of the file is
// skipped before parsing, so no other key ever reaches this process. Nothing here is ever printed:
// redact() strips the key and the endpoint from any text on its way out.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

const NAMES = ["SECURITY_TESTNET_KEY", "SECURITY_TESTNET_ADDRESS", "SEPOLIA_RPC_URL"] as const;
type Name = (typeof NAMES)[number];

export const DEFAULT_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
/**
 * A keyless endpoint that keeps history. publicnode keeps neither old logs nor old state, and answers "not
 * found" for a pruned receipt or transaction instead of an error, so a fallback behind it would never get a
 * turn (checked 6 December 2026). The attack scripts read history, so this one is asked first.
 */
export const HISTORY_RPC_URL = "https://sepolia.gateway.tenderly.co";

function fromFile(): Partial<Record<Name, string>> {
  const path = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (!existsSync(path)) return {};
  const wanted = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) => NAMES.some((name) => line.trimStart().startsWith(`${name}=`)));
  return parse(wanted.join("\n")) as Partial<Record<Name, string>>;
}

const file = fromFile();
const setting = (name: Name): string | undefined => process.env[name]?.trim() || file[name]?.trim() || undefined;

export const rpcUrl = setting("SEPOLIA_RPC_URL") ?? DEFAULT_RPC_URL;
export const rpcIsDefault = rpcUrl === DEFAULT_RPC_URL;
export const expectedAddress = setting("SECURITY_TESTNET_ADDRESS");

/** The security wallet's key, or undefined when it is not set. Read by name; never logged. */
export function securityKey(): `0x${string}` | undefined {
  const raw = setting("SECURITY_TESTNET_KEY");
  if (!raw) return undefined;
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  return /^0x[0-9a-fA-F]{64}$/.test(key) ? (key as `0x${string}`) : undefined;
}

function secretStrings(): string[] {
  const found = new Set<string>();
  const key = setting("SECURITY_TESTNET_KEY");
  if (key) {
    const bare = key.replace(/^0x/, "");
    found.add(bare);
    found.add(bare.toLowerCase());
    found.add(bare.toUpperCase());
  }
  if (!rpcIsDefault) {
    found.add(rpcUrl);
    found.add(rpcUrl.replace(/\/+$/, ""));
    try {
      const url = new URL(rpcUrl);
      found.add(url.host);
      for (const piece of [...url.pathname.split("/"), ...url.search.replace(/^\?/, "").split(/[&=]/)]) {
        if (piece.length >= 12) found.add(piece);
      }
      if (url.username) found.add(url.username);
      if (url.password) found.add(url.password);
    } catch {
      // Not a URL the parser accepts: the whole string is still covered above.
    }
  }
  return [...found].filter((s) => s.length >= 6).sort((a, b) => b.length - a.length);
}

const secrets = secretStrings();

/** Text safe to print or save: the wallet key and the RPC endpoint are replaced wherever they appear. */
export function redact(text: string): string {
  let safe = text;
  for (const secret of secrets) safe = safe.split(secret).join("<redacted>");
  return safe;
}
