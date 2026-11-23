"use client";

import dynamic from "next/dynamic";
import { Component, type ComponentProps, type ReactNode } from "react";

const IslandScene = dynamic(() => import("@/components/island/IslandScene"), { ssr: false });

// A browser with no WebGL throws while the scene starts. The page keeps its words and cards and the CSS backdrop,
// and shows `fallback` where the scene would be: the game screen cannot be played without its board, so it says so.
class SceneBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn("The island scene could not start.", error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function SceneLoader({ fallback = null, ...props }: ComponentProps<typeof IslandScene> & { fallback?: ReactNode }) {
  return (
    <SceneBoundary fallback={fallback}>
      <IslandScene {...props} />
    </SceneBoundary>
  );
}
