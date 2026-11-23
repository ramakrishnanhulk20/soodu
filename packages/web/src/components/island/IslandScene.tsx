"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { ACESFilmicToneMapping, PCFShadowMap, SRGBColorSpace, Vector2 } from "three";
import type { FrameBus } from "@/lib/frameBus";
import type { SceneClock } from "@/lib/replayClock";
import type { Frame } from "@/lib/timeline";
import { Chest } from "./Chest";
import { CAMERA_DISTANCE, cameraStart, DUSK, FOG_FAR_RATIO, FOG_NEAR_RATIO, QUALITY, type Layout } from "./constants";
import type { CameraOverride } from "./cameraOverride";
import { LOOK_AT, type WideFrame } from "./framing";
import { Floor } from "./Floor";
import { Island } from "./Island";
import { Lantern } from "./Lantern";
import { Palm } from "./Palm";
import { Rig } from "./Rig";
import { SandPuff } from "./SandPuff";
import { Scatter } from "./Scatter";
import { Shovel } from "./Shovel";
import { Signpost } from "./Signpost";
import { Tiles, type TileLook } from "./Tiles";

interface IslandSceneProps {
  bus: FrameBus;
  clock: SceneClock;
  layout: Layout;
  frame: WideFrame | null;
  reduced: boolean;
  active: boolean;
  onReady: () => void;
  onDrag: () => void;
  // Scroll story only. The hero leaves all five out.
  cameraOverride?: CameraOverride;
  distance?: number;
  holdBands?: boolean;
  adjustTiles?: (frame: Frame, out: Float32Array) => void;
  // Play screen only. The hero and the story leave all four out.
  tileLook?: TileLook;
  // Starts the camera at this angle (up and down, then round the island) and locks the up and down angle.
  playView?: { polar: number; azimuth: number };
  // Moves the picture by this many pixels, positive meaning up, so the island sits in the free space.
  viewOffset?: { x: number; y: number };
  sway?: boolean;
  children?: ReactNode;
}

// The one clock runs here, once per rendered frame, so the island and the cards always agree.
function ReplayDriver({ bus, clock, onReady }: Pick<IslandSceneProps, "bus" | "clock" | "onReady">) {
  const announced = useRef(false);
  useFrame((_, delta) => {
    clock.advance(delta * 1000);
    bus.emit(clock.frame());
    if (!announced.current) {
      announced.current = true;
      onReady();
    }
  }, -3);
  return null;
}

// With two canvases on one page, the effect composer can leave one of them drawing at the other's size: it reads the
// renderer size into a variable that every canvas shares, and writes it back later. This puts the renderer back to its
// own canvas size before each frame, and every 300ms while the canvas is paused.
function SizeGuard() {
  const gl = useThree((state) => state.gl);
  const getState = useThree((state) => state.get);
  const drawn = useMemo(() => new Vector2(), []);
  const mend = useCallback(() => {
    const { size } = getState();
    gl.getSize(drawn);
    if (drawn.x !== size.width || drawn.y !== size.height) gl.setSize(size.width, size.height);
  }, [gl, getState, drawn]);
  useFrame(mend, 0.5);
  useEffect(() => {
    const timer = window.setInterval(mend, 300);
    return () => window.clearInterval(timer);
  }, [mend]);
  return null;
}

function startPosition(layout: Layout, distance: number, playView?: { polar: number; azimuth: number }): [number, number, number] {
  if (!playView) return cameraStart(layout, distance);
  const flat = Math.sin(playView.polar) * distance;
  return [
    LOOK_AT.x + flat * Math.sin(playView.azimuth),
    LOOK_AT.y + Math.cos(playView.polar) * distance,
    LOOK_AT.z + flat * Math.cos(playView.azimuth),
  ];
}

export default function IslandScene({
  bus,
  clock,
  layout,
  frame,
  reduced,
  active,
  onReady,
  onDrag,
  cameraOverride,
  distance: distanceOverride,
  holdBands,
  adjustTiles,
  tileLook,
  playView,
  viewOffset,
  sway = true,
  children,
}: IslandSceneProps) {
  const quality = QUALITY[layout];
  const mobile = layout === "mobile";
  const distance = distanceOverride ?? CAMERA_DISTANCE[layout];
  const frameloop = !active ? "never" : reduced ? "demand" : "always";

  return (
    <Canvas
      style={{ position: "absolute", inset: 0 }}
      dpr={[1, quality.maxDpr]}
      shadows={{ type: PCFShadowMap }}
      frameloop={frameloop}
      data-frameloop={frameloop}
      camera={{ fov: 32, near: 0.1, far: 500, position: startPosition(layout, distance, playView) }}
      gl={{ antialias: true, toneMapping: ACESFilmicToneMapping, outputColorSpace: SRGBColorSpace }}
    >
      <color attach="background" args={[DUSK]} />
      <fog attach="fog" args={[DUSK, distance * FOG_NEAR_RATIO, distance * FOG_FAR_RATIO]} />

      <SizeGuard />
      <ReplayDriver bus={bus} clock={clock} onReady={onReady} />
      <Rig
        layout={layout}
        distance={distanceOverride}
        reduced={reduced}
        frame={frame}
        onDrag={onDrag}
        override={cameraOverride}
        sway={sway}
        polar={playView?.polar}
        viewOffset={viewOffset}
      />

      <directionalLight
        color="#FFB36B"
        intensity={2.6}
        position={[-10, 14, 6]}
        castShadow
        shadow-mapSize={[quality.shadowMapSize, quality.shadowMapSize]}
        shadow-camera-left={-14}
        shadow-camera-right={14}
        shadow-camera-top={14}
        shadow-camera-bottom={-14}
        shadow-camera-near={0.5}
        shadow-camera-far={60}
        shadow-bias={-0.0004}
        shadow-radius={4}
      />
      <hemisphereLight args={["#7A5CFF", "#2B1A3A", 0.7]} />
      <ambientLight color="#ffffff" intensity={0.15} />

      <Floor />
      <Island />
      <Tiles bus={bus} reduced={reduced} holdBands={holdBands} adjust={adjustTiles} look={tileLook} />
      <Scatter />
      <Palm position={[-8.6, 0, -4.5]} lean={2.66} swayPeriod={5} swayOffset={0} seed={11} animate={!reduced} />
      <Palm position={[9.6, 0, 2.9]} lean={-0.29} swayPeriod={6.5} swayOffset={1.7} seed={23} animate={!reduced} />
      <Signpost position={[6.9, 0, 7.4]} facing={0.8} />
      <Lantern position={[7.6, 0, -7.2]} animate={!reduced} />
      <Chest bus={bus} reduced={reduced} coinCount={quality.coinCount} sparkleCount={quality.sparkleCount} />
      <Shovel bus={bus} />
      <SandPuff bus={bus} count={quality.puffCount} />
      {children}

      <EffectComposer multisampling={mobile ? 0 : 4}>
        <Bloom luminanceThreshold={0.85} intensity={1.1} mipmapBlur />
        <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
        <Vignette offset={0.3} darkness={0.55} />
      </EffectComposer>
    </Canvas>
  );
}
