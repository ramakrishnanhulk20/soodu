import type { Metadata } from "next";
import { connection } from "next/server";
import { LivePlay } from "@/components/play/LivePlay";
import { RecordedPlay } from "@/components/play/RecordedPlay";
import { GameProviders } from "@/components/providers/GameProviders";
import { ColourProbe } from "./ColourProbe";

export const metadata: Metadata = { title: "Soodu play" };

const SPEEDS = [1, 4, 10];

export default async function PlayLab({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  const query = await searchParams;
  const preview = typeof query.preview === "string" ? query.preview : null;
  // Sound is reviewed here first: add ?sound=1 to hear it. The real game screen stays silent until it is approved.
  const sound = query.sound === "1";
  if (preview === null) {
    return (
      <GameProviders>
        <LivePlay sound={sound} startTime />
      </GameProviders>
    );
  }
  const asked = Number(typeof query.speed === "string" ? query.speed : "4");
  return (
    <>
      <RecordedPlay preview={preview} speed={SPEEDS.includes(asked) ? asked : 4} sound={sound} startTime />
      <ColourProbe />
    </>
  );
}
