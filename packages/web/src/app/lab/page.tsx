import Link from "next/link";

export default function LabIndex() {
  return (
    <main className="min-h-screen px-[6vw] py-16">
      <h1 className="face-display text-[28px] text-cream">Soodu lab</h1>
      <ul className="mt-8">
        <li>
          <Link href="/lab/hero" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Hero
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/how" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            How it works
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/play" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Play screen
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/check?id=23&preview=recorded" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Check screen
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/peek" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Peek screen
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/verify" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Verify section
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/race" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Island section for the landing page
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/hunt?id=23&auto=verify" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Hunt check probe
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/island" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Island engine probe
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/island/play" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Shared island screen
          </Link>
        </li>
        <li className="mt-3">
          <Link href="/lab/island/round/4?preview=4-s4-p1" className="text-[18px] font-semibold text-mauve transition-colors duration-150 hover:text-cream">
            Round check
          </Link>
        </li>
      </ul>
    </main>
  );
}
