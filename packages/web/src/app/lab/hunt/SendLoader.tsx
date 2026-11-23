"use client";

import dynamic from "next/dynamic";

// A static import would put Privy's SDK in this route's bundle, and the signed-out verify mode must load none of it.
const SignedInProbe = dynamic(() => import("./SendProbe").then((module) => module.SignedInProbe), { ssr: false });
const HookProbe = dynamic(() => import("./HookProbe").then((module) => module.HookProbe), { ssr: false });

export function SendLoader({ mode }: { mode: "reveal" | "publish" }) {
  return <SignedInProbe mode={mode} />;
}

export function HookLoader({ mode }: { mode: "reveal" | "publish" | null }) {
  return <HookProbe mode={mode} />;
}
