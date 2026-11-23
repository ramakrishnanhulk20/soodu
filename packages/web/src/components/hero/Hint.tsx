export function Hint({ gone }: { gone: boolean }) {
  return (
    <div className="hero-hint" data-gone={gone ? "yes" : "no"} aria-hidden>
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 10C5 3 15 3 19 9" />
        <path d="M15 9.5l4.2-.3.4-4.3" />
      </svg>
      Drag to spin the island
    </div>
  );
}
