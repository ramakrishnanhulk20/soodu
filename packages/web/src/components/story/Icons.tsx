export function Padlock({ size }: { size: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="2" y="5.5" width="8" height="5.5" rx="1.2" fill="currentColor" stroke="none" />
      <path d="M3.8 5.5V3.9a2.2 2.2 0 0 1 4.4 0v1.6" strokeLinecap="round" />
    </svg>
  );
}

// A frost-coloured tick on a thin dusk outline, so it reads over a bright tile and over a dark one.
export function Check({ size }: { size: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 18 18" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 9.5l3.7 3.7 7.3-8" stroke="#160F24" strokeWidth="5.2" />
      <path d="M3.5 9.5l3.7 3.7 7.3-8" stroke="#8FD8CF" strokeWidth="2.6" />
    </svg>
  );
}
