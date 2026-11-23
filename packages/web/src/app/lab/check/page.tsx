import type { Metadata } from "next";
import { connection } from "next/server";
import { LiveCheck } from "@/components/check/LiveCheck";
import { PlayerPreview } from "./PlayerPreview";
import { RecordedCheck } from "./RecordedCheck";

export const metadata: Metadata = { title: "Soodu check" };

export default async function CheckLab({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  const query = await searchParams;
  const id = typeof query.id === "string" ? query.id : null;
  if (query.preview === "recorded") return <RecordedCheck idParam={id} />;
  if (query.preview === "player") return <PlayerPreview />;
  return <LiveCheck idParam={id} mode="lab" />;
}
