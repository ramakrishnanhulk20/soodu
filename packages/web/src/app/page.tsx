import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { Hero } from "@/components/hero/Hero";
import { RaceSection } from "@/components/race/RaceSection";
import { Story } from "@/components/story/Story";
import { VerifySection } from "@/components/verify/VerifySection";

export const metadata: Metadata = {
  title: "Soodu: a treasure hunt only you can see",
  description:
    "Dig for cUSDT on a tiny island. Every clue is encrypted for you alone with Zama FHEVM. Live on Sepolia.",
};

export default function Home() {
  return (
    <>
      <main>
        <Hero />
        <Story />
        <RaceSection />
        <VerifySection />
      </main>
      <Footer />
    </>
  );
}
