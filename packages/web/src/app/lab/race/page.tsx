import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { RaceSection } from "@/components/race/RaceSection";

export const metadata: Metadata = { title: "Soodu island section" };

export default function RaceLab() {
  return (
    <>
      <RaceSection />
      <Footer />
    </>
  );
}
