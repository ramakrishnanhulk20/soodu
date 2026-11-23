import type { RowStatus } from "./model";

const WORDS: Record<RowStatus, string> = { waiting: "Waiting", running: "Running", checked: "Checked", failed: "Failed" };

/** All four faces are drawn at once and the status picks one, so a change cross-fades instead of jumping. */
export function StatusIcon({ status, size = 22 }: { status: RowStatus; size?: number }) {
  return (
    <>
      <span className="ck-icon" data-status={status} style={{ width: size, height: size }} aria-hidden>
        <span className="ck-face ck-face-waiting" />
        <span className="ck-face ck-face-running" />
        <span className="ck-face ck-face-checked">
          <svg width={size * 0.55} height={size * 0.55} viewBox="0 0 12 12" fill="none">
            <path d="M2.4 6.4l2.4 2.4 4.8-5.2" stroke="#160F24" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className="ck-face ck-face-failed">
          <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 12 12" fill="none">
            <path d="M3 3l6 6M9 3L3 9" stroke="#160F24" strokeWidth="1.9" strokeLinecap="round" />
          </svg>
        </span>
      </span>
      <span className="sr-only">{WORDS[status]}</span>
    </>
  );
}

export function LinkIcon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ display: "block", flex: "none" }}>
      <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M6.5 3.5h-3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
