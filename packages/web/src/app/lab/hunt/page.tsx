import type { Metadata } from "next";
import { connection } from "next/server";
import { HookLoader, SendLoader } from "./SendLoader";
import { VerifyProbe } from "./VerifyProbe";

export const metadata: Metadata = { title: "Soodu hunt probe" };

export default async function HuntProbePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  const { auto, hook } = await searchParams;
  // ?hook=1 drives useHuntActions, and ?auto= then presses reveal or publish once; without ?auto= only the buttons do.
  if (hook === "1") return <HookLoader mode={auto === "reveal" || auto === "publish" ? auto : null} />;
  // Only the modes that send mount Privy; verifying is for a visitor who never signs in.
  if (auto === "reveal" || auto === "publish") return <SendLoader mode={auto} />;
  return <VerifyProbe />;
}
