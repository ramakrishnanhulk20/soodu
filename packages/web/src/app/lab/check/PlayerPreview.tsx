"use client";

import { useRouter } from "next/navigation";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ActionsView, ActionsPanel } from "@/components/check/ActionsPanel";
import { CheckScreen } from "@/components/check/CheckScreen";
import { useLiveRun } from "@/components/check/useLiveRun";

// Hunt 17 is revealed and not published, the state in which its player sees the publish panel.
const PREVIEW_HUNT = "17";

/**
 * Lab only. The check screen on hunt 17's real chain read, with the publish panel drawn as the player would see
 * it. The view is made here, not by useHuntActions, because no live session is the player's; pressing publish
 * only moves the panel to its working state and sends nothing.
 */
export function PlayerPreview() {
  const router = useRouter();
  const wrapRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [pressed, setPressed] = useState(false);
  const { run, huntCount, retry } = useLiveRun(PREVIEW_HUNT);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const wrap = wrapRef.current;
    if (!bar || !wrap) return;
    const measure = () => wrap.style.setProperty("--lab-h", `${bar.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  const chain = run.over && run.check !== null ? run.check.chain : null;
  const view = useMemo<ActionsView | null>(() => {
    if (chain === null) return null;
    return {
      phase: pressed ? "publishing" : "idle",
      step: pressed ? "Publishing your hunt" : null,
      signedIn: true,
      isPlayer: true,
      canReveal: chain.stage === 3 || (chain.stage === 2 && chain.revealAt !== null && chain.readAt >= chain.revealAt),
      canPublish: (chain.stage === 3 || chain.stage === 4) && !chain.published,
      error: null,
      reveal: () => undefined,
      publish: () => setPressed(true),
      retry: () => undefined,
    };
  }, [chain, pressed]);

  const ask = useCallback((huntId: bigint) => router.push(`/lab/check?id=${huntId}`), [router]);

  return (
    <div ref={wrapRef} className="ck-lab-wrap">
      <CheckScreen run={run} idParam={PREVIEW_HUNT} huntCount={huntCount} onAsk={ask} onRetry={retry} actions={view === null ? null : <ActionsPanel view={view} />}>
        <div ref={barRef} className="ck-lab">
          <span>Preview of the player&apos;s view. Publishing needs the player&apos;s own wallet.</span>
        </div>
      </CheckScreen>
    </div>
  );
}
