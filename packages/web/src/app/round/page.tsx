import type { Metadata } from "next";
import { connection } from "next/server";
import { LiveRound } from "@/components/round/LiveRound";

export const metadata: Metadata = {
  title: "Check a round · Soodu",
  description: "Watch your browser check a round of Soodu's shared island against the chain and Zama's own signatures.",
};

export default async function RoundPickerPage() {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  return <LiveRound idParam={null} base="/round" playHref="/island" />;
}
