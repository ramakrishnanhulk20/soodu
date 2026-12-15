import type { Metadata } from "next";
import { connection } from "next/server";
import { LiveRoundLab, RecordedRound } from "../RoundLab";

export const metadata: Metadata = { title: "Soodu round check" };

interface RoundLabProps {
  params: Promise<{ id?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function RoundLabPage({ params, searchParams }: RoundLabProps) {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  const { id } = await params;
  const idParam = id === undefined ? null : id.join("/");
  const query = await searchParams;
  // ?preview=<name> plays a saved real check back and reads nothing; add &as=player for the winner's publish panel.
  if (typeof query.preview === "string") return <RecordedRound idParam={idParam} label={query.preview} player={query.as === "player"} />;
  return <LiveRoundLab idParam={idParam} />;
}
