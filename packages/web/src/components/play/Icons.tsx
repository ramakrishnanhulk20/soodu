// Small hand-drawn icons for the play screen. All inherit colour from the text unless they set their own.

export function ShovelIcon({ size = 40 }: { size?: number }) {
  return (
    <svg aria-hidden width={size * 0.5} height={size} viewBox="0 0 20 40" fill="none" style={{ display: "block", flex: "none" }}>
      <rect x="9" y="6" width="2" height="18" rx="1" fill="#FFF3E3" />
      <rect x="5" y="3" width="10" height="3" rx="1.5" fill="#FFF3E3" />
      <path d="M4 24h12l-1.5 11a4.5 4.5 0 0 1-9 0L4 24z" fill="#FFF3E3" />
      <path d="M10 27v8" stroke="#160F24" strokeOpacity="0.35" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

export function PadlockIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" style={{ display: "block", flex: "none" }}>
      <rect x="2" y="5.5" width="8" height="5.5" rx="1.2" fill="currentColor" stroke="none" />
      <path d="M3.8 5.5V3.9a2.2 2.2 0 0 1 4.4 0v1.6" strokeLinecap="round" />
    </svg>
  );
}

export function CoinIcon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ display: "block", flex: "none" }}>
      <circle cx="8" cy="8" r="7" fill="#FFC94D" stroke="#C98A12" strokeWidth="1.2" />
      <circle cx="8" cy="8" r="4.2" stroke="#C98A12" strokeWidth="1" />
      <path d="M8 5.6v4.8M6.4 7h2.3a.9.9 0 0 1 0 1.8H7.3a.9.9 0 0 0 0 1.8h2.3" stroke="#8A5A0C" strokeWidth="0.9" strokeLinecap="round" />
    </svg>
  );
}

/** The seal marking a padding dig: a round wax stamp with a small tick. */
export function SealIcon({ size = 12 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 12 12" fill="none" style={{ display: "block", flex: "none" }}>
      <path
        d="M6 .8l1.2 1 1.6-.2.7 1.4 1.5.6-.1 1.6 1 1.2-1 1.3.1 1.6-1.5.6-.7 1.4-1.6-.2L6 11.2l-1.2-1-1.6.2-.7-1.4-1.5-.6.1-1.6-1-1.3 1-1.2-.1-1.6 1.5-.6.7-1.4 1.6.2L6 .8z"
        fill="#B9A8D6"
      />
      <path d="M3.9 6.1l1.5 1.5 2.8-3" stroke="#160F24" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SpeakerIcon({ muted, size = 18 }: { muted: boolean; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ display: "block", flex: "none" }}>
      <path d="M2.5 6.8h2.6L9 3.6v10.8L5.1 11.2H2.5z" fill="currentColor" stroke="none" />
      {muted ? <path d="M12 6.6l4 4.8M16 6.6l-4 4.8" /> : <path d="M11.8 6.4a3.6 3.6 0 0 1 0 5.2M13.9 4.4a6.4 6.4 0 0 1 0 9.2" />}
    </svg>
  );
}

export function CompassIcon({ size = 20 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ display: "block", flex: "none" }}>
      <circle cx="10" cy="10" r="8" stroke="#FFF3E3" strokeWidth="1.5" />
      <path d="M13.6 6.4l-2 5.2-5.2 2 2-5.2 5.2-2z" fill="#FF6B3D" stroke="#FF6B3D" strokeWidth="0.8" strokeLinejoin="round" />
      <circle cx="10" cy="10" r="1" fill="#160F24" />
    </svg>
  );
}

export function Tick({ size = 12 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 12 12" fill="none" style={{ display: "block", flex: "none" }}>
      <path d="M2.4 6.4l2.4 2.4 4.8-5.2" stroke="#160F24" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span aria-hidden className="pl-spinner" style={{ width: size, height: size }} />;
}
