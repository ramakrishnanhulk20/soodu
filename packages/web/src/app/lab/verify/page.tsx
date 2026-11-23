import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { VerifySection } from "@/components/verify/VerifySection";

export const metadata: Metadata = { title: "Soodu verify section" };

export default function VerifyLab() {
  return (
    <>
      <VerifySection />
      <Footer />
    </>
  );
}
