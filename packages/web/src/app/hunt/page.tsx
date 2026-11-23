import type { Metadata } from "next";
import { connection } from "next/server";
import { LiveCheck } from "@/components/check/LiveCheck";

export const metadata: Metadata = {
  title: "Check a hunt · Soodu",
  description: "Watch your browser check a Soodu hunt against the chain and Zama's own signatures.",
};

export default async function HuntPickerPage() {
  // The content security policy carries a fresh nonce per request, so this page has to render per request.
  await connection();
  return <LiveCheck idParam={null} mode="hunt" />;
}
