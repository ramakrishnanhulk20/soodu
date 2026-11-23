"use client";

export function Island() {
  return (
    <group>
      <mesh position-y={-1.2} castShadow receiveShadow>
        <cylinderGeometry args={[11, 11, 2.4, 48]} />
        <meshStandardMaterial color="#C79A62" roughness={0.9} />
      </mesh>
      {/* The sand cap is centred on the base top, so its upper face is at 0.15, level with the rim glow. The dig tiles stand on it. */}
      <mesh castShadow receiveShadow>
        <cylinderGeometry args={[11.05, 11.05, 0.3, 48]} />
        <meshStandardMaterial color="#E8C48A" roughness={0.95} />
      </mesh>
      <mesh position-y={0.15} rotation-x={Math.PI / 2}>
        <torusGeometry args={[11.05, 0.06, 12, 96]} />
        <meshStandardMaterial color="#9FB8FF" emissive="#9FB8FF" emissiveIntensity={3} toneMapped={false} />
      </mesh>
      <mesh position-y={-7.4} castShadow>
        <cylinderGeometry args={[11, 3, 10, 48]} />
        <meshStandardMaterial color="#6E4A2F" emissive="#6E4A2F" emissiveIntensity={0.35} roughness={0.95} />
      </mesh>
    </group>
  );
}
