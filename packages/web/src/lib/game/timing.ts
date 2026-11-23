const recorded: { label: string; ms: number; at: number }[] = [];

/**
 * Runs `run` and records how long it took, with the wall-clock time it began. Only a run that resolves is
 * recorded, so the list never mixes a failed attempt in with the timings it reports.
 */
export async function measure<T>(label: string, run: () => Promise<T>): Promise<T> {
  const at = Date.now();
  const startedAt = performance.now();
  const result = await run();
  recorded.push({ label, ms: Math.round(performance.now() - startedAt), at });
  return result;
}

export function timings(): { label: string; ms: number; at: number }[] {
  return recorded.map((entry) => ({ ...entry }));
}
