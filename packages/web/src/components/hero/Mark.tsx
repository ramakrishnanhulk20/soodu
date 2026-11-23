// The Soodu mark: a gold gem with a coral outline. It is the same shape as the favicon and the diamond on the signpost.
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 22 22" style={{ display: "block", flex: "none" }}>
      <polygon points="11,1.5 20.5,11 11,20.5 1.5,11" fill="#FFC94D" stroke="#FF6B3D" strokeWidth="2" strokeLinejoin="round" />
      <polygon points="11,1.5 20.5,11 1.5,11" fill="#FFE29A" opacity="0.65" />
    </svg>
  );
}
