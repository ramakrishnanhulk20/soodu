"use client";

import { useThree } from "@react-three/fiber";
import { useEffect } from "react";

// With reduced motion the canvas draws only on demand. When the plan changes there is no motion to trigger a draw,
// so this asks for one frame.
export function Invalidate({ signal }: { signal: unknown }) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    invalidate();
  }, [signal, invalidate]);
  return null;
}
