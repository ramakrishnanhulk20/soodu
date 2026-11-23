"use client";

import { Text } from "@react-three/drei";
import { useState } from "react";

// Lilita One, SIL Open Font License 1.1.
// Source: https://github.com/google/fonts/raw/main/ofl/lilitaone/LilitaOne-Regular.ttf
const FONT = "/fonts/LilitaOne-Regular.ttf";
const FONT_SIZE = 0.62;
const DIAMOND_GAP = 0.2;
const DIAMOND_SIZE = 0.2;

interface SignpostProps {
  position: [number, number, number];
  facing: number;
}

export function Signpost({ position, facing }: SignpostProps) {
  const [wordWidth, setWordWidth] = useState(1.8);
  // The word and the diamond are centred together on the board.
  const total = wordWidth + DIAMOND_GAP + DIAMOND_SIZE;
  const wordLeft = -total / 2;

  return (
    <group position={position} rotation-y={facing} userData={{ occluder: true }}>
      <mesh position={[0, 1.3, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.25, 2.6, 0.25]} />
        <meshStandardMaterial color="#8A5A3C" flatShading roughness={0.9} />
      </mesh>
      <mesh position={[0, 2.1, 0.18]} castShadow receiveShadow>
        <boxGeometry args={[3.2, 1.0, 0.18]} />
        <meshStandardMaterial color="#B0794A" flatShading roughness={0.85} />
      </mesh>
      <Text
        font={FONT}
        fontSize={FONT_SIZE}
        color="#FFF3E3"
        anchorX="left"
        anchorY="middle"
        position={[wordLeft, 2.1, 0.285]}
        onSync={(text) => {
          const bounds = text.textRenderInfo?.blockBounds;
          if (bounds) setWordWidth(bounds[2] - bounds[0]);
        }}
      >
        SOODU
      </Text>
      <mesh position={[wordLeft + wordWidth + DIAMOND_GAP + DIAMOND_SIZE / 2, 2.1, 0.285]} rotation-z={Math.PI / 4}>
        <boxGeometry args={[DIAMOND_SIZE, DIAMOND_SIZE, 0.04]} />
        <meshStandardMaterial color="#FF6B3D" emissive="#FF6B3D" emissiveIntensity={0.4} />
      </mesh>
    </group>
  );
}
