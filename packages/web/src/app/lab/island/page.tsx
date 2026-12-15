import type { Metadata } from "next";
import { connection } from "next/server";
import { GameProviders } from "@/components/providers/GameProviders";
import { IslandProbe } from "./IslandProbe";
import { RoundProbe } from "./RoundProbe";

export const metadata: Metadata = { title: "Soodu island probe" };

export default async function IslandProbePage() {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  return (
    <GameProviders>
      <IslandProbe />
      <RoundProbe />
    </GameProviders>
  );
}
