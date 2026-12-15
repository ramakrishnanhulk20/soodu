import type { Metadata } from "next";
import { connection } from "next/server";
import { LiveIsland } from "@/components/islandplay/LiveIsland";
import { GameProviders } from "@/components/providers/GameProviders";

export const metadata: Metadata = {
  title: "The shared island · Soodu",
  description: "One hidden treasure, every player digging for it, one pot for whoever finds it first. Every dig is encrypted with Zama FHEVM on Sepolia.",
};

export default async function IslandPage() {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  return (
    <GameProviders>
      <LiveIsland sound roundBase="/round" />
    </GameProviders>
  );
}
