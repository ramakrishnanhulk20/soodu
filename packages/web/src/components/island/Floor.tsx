"use client";

import { useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from "three";
import { FLOOR_Y } from "./constants";

// A 64px tile with one small X in the middle, repeated across the void.
function makeCrossTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#1C1430";
    ctx.fillRect(0, 0, 64, 64);
    ctx.strokeStyle = "#4A3A6B";
    ctx.lineWidth = 1.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(27, 27);
    ctx.lineTo(37, 37);
    ctx.moveTo(37, 27);
    ctx.lineTo(27, 37);
    ctx.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(120, 120);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export function Floor() {
  const maxAnisotropy = useThree((state) => state.gl.capabilities.getMaxAnisotropy());
  const texture = useMemo(() => makeCrossTexture(), []);

  useEffect(() => {
    texture.anisotropy = Math.min(8, maxAnisotropy);
    texture.needsUpdate = true;
    return () => texture.dispose();
  }, [texture, maxAnisotropy]);

  return (
    <mesh rotation-x={-Math.PI / 2} position-y={FLOOR_Y} receiveShadow>
      <planeGeometry args={[200, 200]} />
      <meshStandardMaterial
        map={texture}
        emissive="#ffffff"
        emissiveMap={texture}
        emissiveIntensity={1.1}
        roughness={1}
        metalness={0}
      />
    </mesh>
  );
}
