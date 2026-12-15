import type { Metadata } from "next";
import { connection } from "next/server";
import { IslandReplay } from "@/components/islandplay/IslandReplay";
import { GameProviders } from "@/components/providers/GameProviders";
import { IslandLab } from "./IslandLab";

export const metadata: Metadata = { title: "Soodu shared island" };

const SPEEDS = [1, 4, 10];
const ROUND_BASE = "/lab/island/round";

export default async function IslandPlayLab({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  const query = await searchParams;
  const preview = typeof query.preview === "string" ? query.preview : null;
  // Sound is on, as on the solo screen. Add ?sound=0 to review in silence.
  const sound = query.sound !== "0";
  if (preview === null) {
    return (
      <GameProviders>
        <IslandLab sound={sound} roundBase={ROUND_BASE} />
      </GameProviders>
    );
  }
  // ?preview=replay plays a saved real session (add &from=<n> to start at view n), ?preview=<n> holds one of its
  // views still. Neither reads the chain.
  const asked = Number(typeof query.speed === "string" ? query.speed : "4");
  const from = Math.trunc(Number(typeof query.from === "string" ? query.from : "0")) || 0;
  return <IslandReplay preview={preview} speed={SPEEDS.includes(asked) ? asked : 4} from={from} sound={sound} roundBase={ROUND_BASE} />;
}
