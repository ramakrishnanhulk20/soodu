"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SceneLoader } from "@/components/hero/SceneLoader";
import { FrameBus } from "@/lib/frameBus";
import type { Story } from "@/lib/story";
import { useCanvasTurn } from "@/lib/useCanvasTurn";
import { StoryDirector } from "./director";
import { storyDistance, type StoryLayout } from "./distance";
import { StoryOverlay } from "./StoryOverlay";
import { AnchorProjector, CoinStack, TileOutline, TreasureCube, Wake, type OverlayRefs } from "./StoryProps";
import { StoryCamera } from "./storyCamera";
import { makeTileAdjuster } from "./tileAdjust";

interface StoryStageProps {
  story: Story;
  step: number;
  layout: StoryLayout | null;
  reduced: boolean | null;
}

export function StoryStage({ story, step, layout, reduced }: StoryStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const overlay = useRef<OverlayRefs>({ stack: null, padlock: null, card: null, checks: [] });
  const bus = useMemo(() => new FrameBus(), []);
  const director = useMemo(() => (reduced === null ? null : new StoryDirector(story, reduced)), [story, reduced]);
  const adjustTiles = useMemo(() => (director ? makeTileAdjuster(director) : undefined), [director]);
  // In step 5 the camera moves in on the chest, a little closer on a phone than on a wide screen.
  const storyCamera = useMemo(
    () => (reduced === null || layout === null ? null : new StoryCamera(story.hunt.treasure, layout === "mobile" ? 0.8 : 0.7, reduced)),
    [story, layout, reduced],
  );

  const hasTurn = useCanvasTurn("story", stageRef, false);
  const [tabVisible, setTabVisible] = useState(true);
  // The canvas is only built once the section is within a screen of being seen, so the hero loads alone.
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setNear(true), { rootMargin: "100% 0px" });
    observer.observe(element);
    const measure = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
    });
    measure.observe(element);
    const onVisibility = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer.disconnect();
      measure.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    director?.setStep(step);
  }, [director, step]);

  useEffect(() => {
    storyCamera?.setStep(step);
    // With reduced motion the scene only draws when asked, so the camera's jump needs a frame.
    director?.wake?.();
  }, [storyCamera, director, step]);

  useEffect(() => {
    setReady(false);
  }, [layout]);

  const distance = useMemo(
    () => (layout && size && size.width > 0 && size.height > 0 ? storyDistance(layout, size.width, size.height) : null),
    [layout, size],
  );
  const onReady = useCallback(() => setReady(true), []);
  const onDrag = useCallback(() => {}, []);
  const canShow = near && director !== null && storyCamera !== null && layout !== null && distance !== null;

  return (
    <div ref={stageRef} className="story-stage" data-ready={ready ? "yes" : "no"}>
      <div className="story-canvas" role="img" aria-label="The island acting out the step on screen">
        {canShow && (
          <SceneLoader
            key={layout}
            bus={bus}
            clock={director}
            layout={layout}
            frame={null}
            reduced={reduced === true}
            active={hasTurn && tabVisible}
            distance={distance}
            cameraOverride={storyCamera}
            holdBands
            adjustTiles={adjustTiles}
            onReady={onReady}
            onDrag={onDrag}
          >
            <Wake director={director} />
            <CoinStack director={director} />
            <TreasureCube director={director} />
            <TileOutline director={director} />
            <AnchorProjector director={director} overlay={overlay} />
          </SceneLoader>
        )}
      </div>
      {director && <StoryOverlay director={director} bus={bus} step={step} reduced={reduced === true} refs={overlay} />}
    </div>
  );
}
