import type { HeroHunt } from "@/lib/replays";

interface VerifyLinkProps {
  hunt: HeroHunt | null;
  shown: boolean;
}

export function VerifyLink({ hunt, shown }: VerifyLinkProps) {
  if (!hunt) return null;
  return (
    <a
      className="hud-verify"
      data-shown={shown ? "yes" : "no"}
      href={`https://sepolia.etherscan.io/tx/${hunt.confirmReveal}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {`Hunt #${hunt.id} on Etherscan ↗`}
    </a>
  );
}
