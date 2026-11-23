import type { Metadata } from "next";
import { connection } from "next/server";
import { GameProviders } from "@/components/providers/GameProviders";
import { EngineProbe } from "./EngineProbe";

export const metadata: Metadata = { title: "Soodu engine probe" };

export default async function EnginePage() {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  return (
    <GameProviders>
      <EngineProbe />
    </GameProviders>
  );
}
