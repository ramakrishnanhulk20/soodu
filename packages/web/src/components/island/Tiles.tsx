"use client";

import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial } from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { easeOutBack } from "@/lib/ease";
import type { FrameBus } from "@/lib/frameBus";
import { SQUARES } from "@/lib/heat";
import { landingOf, type Frame } from "@/lib/timeline";
import { SAND, TILE_REST_Y, tileX, tileZ } from "./constants";
import { easeOutCubic } from "./motion";
import { buildTileModel, evaluateTiles, type TileModel } from "./tileModel";

const DIP = 0.12;
const DIP_MS = 400;

// Play screen only. Each tile glides to its own height: hovered, selected, or kept dipped once dug.
const HOVER_LIFT = 0.04;
const HOVER_MS = 120;
const SELECT_LIFT = 0.08;
const SELECT_MS = 160;
const DUG_DIP = -0.06;
const DUG_MS = 160;
const LAND_DIP = 0.06;

/** What the play screen tells the tiles each frame. The hero and the story never pass one. */
export interface TileLook {
  /** The square under the pointer that can be dug, or -1. */
  hovered: number;
  /** The square the player has picked, or -1. */
  selected: number;
  /** 1 for every square that stays dipped because it has been dug. */
  dipped: Uint8Array;
}

function makeTileMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0 });
  // Each tile carries its own glow strength. The glow takes the tile's own colour, so a hot tile lights itself.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aGlow;\nvarying float vGlow;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = aGlow;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vGlow;")
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance = vColor.rgb * vGlow;",
      );
  };
  return material;
}

interface TilesProps {
  bus: FrameBus;
  reduced: boolean;
  // Scroll story only: keeps the heat bands lit when the replay passes its exit, so they stay under the closing chest.
  holdBands?: boolean;
  // Scroll story only: lets the story tint tiles after the heat colours are worked out.
  adjust?: (frame: Frame, out: Float32Array) => void;
  // Play screen only: lifts the hovered and selected tiles and keeps dug tiles dipped.
  look?: TileLook;
}

export function Tiles({ bus, reduced, holdBands = false, adjust, look }: TilesProps) {
  const meshRef = useRef<InstancedMesh>(null);
  const geometry = useMemo(() => {
    const box = new RoundedBoxGeometry(0.82, 0.22, 0.82, 3, 0.06);
    box.setAttribute("aGlow", new InstancedBufferAttribute(new Float32Array(SQUARES), 1));
    return box;
  }, []);
  const material = useMemo(() => makeTileMaterial(), []);
  const scratch = useMemo(() => new Float32Array(SQUARES * 4), []);
  const matrix = useMemo(() => new Matrix4(), []);
  const modelRef = useRef<TileModel | null>(null);
  const dipped = useRef<Set<number>>(new Set());
  const lifts = useMemo(
    () => ({
      current: new Float64Array(SQUARES),
      target: new Float64Array(SQUARES),
      from: new Float64Array(SQUARES),
      start: new Float64Array(SQUARES),
      length: new Float64Array(SQUARES),
      springy: new Uint8Array(SQUARES),
      written: new Float32Array(SQUARES).fill(TILE_REST_Y),
    }),
    [],
  );

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    for (let square = 0; square < SQUARES; square++) {
      matrix.makeTranslation(tileX(square), TILE_REST_Y, tileZ(square));
      mesh.setMatrixAt(square, matrix);
      mesh.setColorAt(square, SAND);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [matrix]);

  useFrame((state) => {
    const mesh = meshRef.current;
    const frame = bus.last;
    if (!mesh || !frame) return;
    const { plan, t } = frame;
    if (!modelRef.current || modelRef.current.plan !== plan) modelRef.current = buildTileModel(plan);

    evaluateTiles(modelRef.current, holdBands ? Math.min(t, plan.exitStart) : t, scratch);
    adjust?.(frame, scratch);
    const glow = geometry.getAttribute("aGlow") as InstancedBufferAttribute;
    const colors = mesh.instanceColor;
    if (!colors) return;
    for (let square = 0; square < SQUARES; square++) {
      const at = square * 4;
      colors.setXYZ(square, scratch[at], scratch[at + 1], scratch[at + 2]);
      glow.setX(square, scratch[at + 3]);
    }
    colors.needsUpdate = true;
    glow.needsUpdate = true;

    if (look) {
      const now = state.clock.elapsedTime * 1000;
      const landing = new Map<number, number>();
      if (!reduced) {
        for (let k = 0; k < plan.digCount; k++) {
          const age = t - landingOf(plan, k);
          if (age >= 0 && age <= DIP_MS + 30) landing.set(plan.hunt.digs[k].square, -LAND_DIP * (1 - easeOutBack(age / DIP_MS)));
        }
      }
      let lifted = false;
      for (let square = 0; square < SQUARES; square++) {
        const to = square === look.selected ? SELECT_LIFT : square === look.hovered ? HOVER_LIFT : look.dipped[square] === 1 ? DUG_DIP : 0;
        if (to !== lifts.target[square]) {
          lifts.from[square] = lifts.current[square];
          lifts.target[square] = to;
          lifts.start[square] = now;
          lifts.length[square] = reduced ? 0 : to === SELECT_LIFT ? SELECT_MS : to === DUG_DIP ? DUG_MS : HOVER_MS;
          lifts.springy[square] = to === SELECT_LIFT ? 1 : 0;
        }
        let lift = lifts.current[square];
        if (lift !== to) {
          const progress = lifts.length[square] <= 0 ? 1 : (now - lifts.start[square]) / lifts.length[square];
          const eased = lifts.springy[square] === 1 ? easeOutBack(progress) : easeOutCubic(progress);
          lift = progress >= 1 ? to : lifts.from[square] + (to - lifts.from[square]) * eased;
          lifts.current[square] = lift;
        }
        const y = TILE_REST_Y + lift + (landing.get(square) ?? 0);
        if (Math.abs(y - lifts.written[square]) > 1e-6) {
          matrix.makeTranslation(tileX(square), y, tileZ(square));
          mesh.setMatrixAt(square, matrix);
          lifts.written[square] = y;
          lifted = true;
        }
      }
      if (lifted) mesh.instanceMatrix.needsUpdate = true;
      return;
    }

    // A tile dips when the shovel lands and springs back. Only tiles that moved are rewritten.
    const moving = new Set<number>();
    if (!reduced) {
      for (let k = 0; k < plan.digCount; k++) {
        const age = t - landingOf(plan, k);
        if (age < 0 || age > DIP_MS + 30) continue;
        const square = plan.hunt.digs[k].square;
        const offset = -DIP * (1 - easeOutBack(age / DIP_MS));
        matrix.makeTranslation(tileX(square), TILE_REST_Y + offset, tileZ(square));
        mesh.setMatrixAt(square, matrix);
        moving.add(square);
      }
    }
    let changed = moving.size > 0;
    for (const square of dipped.current) {
      if (moving.has(square)) continue;
      matrix.makeTranslation(tileX(square), TILE_REST_Y, tileZ(square));
      mesh.setMatrixAt(square, matrix);
      changed = true;
    }
    dipped.current = moving;
    if (changed) mesh.instanceMatrix.needsUpdate = true;
  });

  return <instancedMesh ref={meshRef} args={[geometry, material, SQUARES]} castShadow receiveShadow={!look} frustumCulled={false} />;
}
