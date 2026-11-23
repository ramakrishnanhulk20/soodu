import type { Metadata } from "next";
import { connection } from "next/server";
import { LivePeek } from "@/components/peek/LivePeek";

export const metadata: Metadata = {
  title: "Try to peek · Soodu",
  description: "Watch your own browser try to read a Soodu hunt's sealed values from the live contract, and get refused by Zama's access list.",
};

export default async function PeekHuntPage({ params }: { params: Promise<{ id: string }> }) {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  const { id } = await params;
  return <LivePeek idParam={id} mode="peek" />;
}
