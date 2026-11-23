import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// The lab pages are working previews. A production site answers 404 for them unless it is built and
// started with LAB_PAGES=1, which the checks that read them on a production build do.
const open = process.env.NODE_ENV !== "production" || process.env.LAB_PAGES === "1";

export default function LabLayout({ children }: { children: React.ReactNode }) {
  if (!open) notFound();
  return children;
}
