import type { Metadata } from "next";
import { SmoothScroll } from "@/components/SmoothScroll";
import { body, display, mono } from "./fonts";
import "./globals.css";

const description = "A treasure hunt where every clue is encrypted for the player alone. Built on Zama FHEVM, live on Sepolia.";
// Link previews need absolute image URLs. Vercel sets this name to the production domain at build time.
const site = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000";

const card = {
  url: "/card.png",
  width: 1200,
  height: 630,
  alt: "The Soodu island at dusk with an open treasure chest, under the headline: Dig for treasure only you can see.",
};

export const metadata: Metadata = {
  metadataBase: new URL(site),
  title: "Soodu",
  description,
  openGraph: { title: "Soodu", description, siteName: "Soodu", type: "website", images: [card] },
  twitter: { card: "summary_large_image", title: "Soodu", description, images: [card] },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The docs route sets its dark theme on this element before React wakes up; without this, React would report the difference.
    <html lang="en" className={`${display.variable} ${body.variable} ${mono.variable}`} suppressHydrationWarning>
      <body>
        <SmoothScroll />
        {children}
      </body>
    </html>
  );
}
