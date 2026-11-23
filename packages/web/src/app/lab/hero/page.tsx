import { Hero } from "@/components/hero/Hero";

export default function LabHero() {
  return (
    <main>
      <Hero />
      <section className="flex min-h-screen items-center justify-center bg-dusk-2">
        <p className="text-[14px] font-semibold text-mauve">End of the hero. The landing page carries on from here.</p>
      </section>
    </main>
  );
}
