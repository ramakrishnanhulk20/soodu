"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { PeekScreen } from "./PeekScreen";

interface LivePeekProps {
  idParam: string | null;
  /** "lab" keeps the hunt in the query of /lab/peek. "peek" is the real /peek route. */
  mode: "lab" | "peek";
}

/** The peek screen on the live chain. It loads no wallet provider and no sign-in: the attempts need neither. */
export function LivePeek({ idParam, mode }: LivePeekProps) {
  const router = useRouter();
  const ask = useCallback(
    (huntId: bigint) => {
      if (mode === "peek") router.push(`/peek/${huntId}`);
      else router.replace(`/lab/peek?id=${huntId}`, { scroll: false });
    },
    [mode, router],
  );
  const find = useCallback(() => {
    if (mode === "peek") router.push("/peek");
    else router.replace("/lab/peek", { scroll: false });
  }, [mode, router]);
  return <PeekScreen idParam={idParam} onAsk={ask} onFind={find} />;
}
