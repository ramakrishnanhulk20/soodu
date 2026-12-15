import type { Metadata } from "next";
import { connection } from "next/server";
import { LivePlay } from "@/components/play/LivePlay";
import { GameProviders } from "@/components/providers/GameProviders";

export const metadata: Metadata = {
  title: "Play Soodu",
  description: "Six shovels, one hidden treasure, and clues only you can read. Every dig is encrypted with Zama FHEVM on Sepolia.",
};

export default async function PlayPage() {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  return (
    <GameProviders>
      <LivePlay sound startTime />
    </GameProviders>
  );
}
