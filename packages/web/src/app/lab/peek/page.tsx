import type { Metadata } from "next";
import { connection } from "next/server";
import { LivePeek } from "@/components/peek/LivePeek";

export const metadata: Metadata = { title: "Soodu peek" };

export default async function PeekLab({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  const query = await searchParams;
  return <LivePeek idParam={typeof query.id === "string" ? query.id : null} mode="lab" />;
}
