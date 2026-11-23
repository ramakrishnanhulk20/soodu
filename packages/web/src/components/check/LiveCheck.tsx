"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { HuntChain } from "@/lib/game/reveal";
import { CheckScreen } from "./CheckScreen";
import { useLiveRun } from "./useLiveRun";

// Privy and the Zama signer come with this chunk, so they load only when a finished check asks for it.
const ActionsHost = dynamic(() => import("./ActionsHost").then((module) => module.ActionsHost), { ssr: false });

/** A reveal is due or under way, or the hunt is revealed and not yet published: someone may have a button to press. */
export function needsActions(chain: HuntChain): boolean {
  if (chain.stage === 3) return true;
  if (chain.stage === 4) return !chain.published;
  return chain.stage === 2 && chain.revealAt !== null && chain.readAt >= chain.revealAt;
}

interface LiveCheckProps {
  idParam: string | null;
  /** "lab" is the P4b lab page: no buttons, the id in the query. "hunt" is the real /hunt route. */
  mode: "lab" | "hunt";
}

/** The check screen running for real: your browser, Sepolia and Zama's relayer. Signing in only loads when a button is due. */
export function LiveCheck({ idParam, mode }: LiveCheckProps) {
  const router = useRouter();
  const real = mode === "hunt";
  const { run, huntCount, retry, recheck } = useLiveRun(idParam, { watch: real });

  // The chain the finished check read, kept while the next check runs so the panel can fade out instead of vanishing.
  const [held, setHeld] = useState<HuntChain | null>(null);
  const finished = run.over && run.check !== null ? run.check.chain : null;
  useEffect(() => {
    if (real && finished !== null) setHeld(needsActions(finished) ? finished : null);
  }, [real, finished]);
  const chain = held !== null && held.huntId.toString() === idParam ? held : null;

  const onChanged = useCallback(() => {
    if (chain !== null) recheck(chain);
  }, [chain, recheck]);
  const ask = useCallback(
    (huntId: bigint) => {
      if (real) router.push(`/hunt/${huntId}`);
      else router.replace(`/lab/check?id=${huntId}`, { scroll: false });
    },
    [real, router],
  );

  return (
    <CheckScreen
      run={run}
      idParam={idParam}
      huntCount={huntCount}
      onAsk={ask}
      onRetry={retry}
      blank={real && idParam === null}
      actions={chain === null ? null : <ActionsHost chain={chain} onChanged={onChanged} />}
    />
  );
}
