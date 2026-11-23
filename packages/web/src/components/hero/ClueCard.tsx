import { clueCardFor, type HuntPlan } from "@/lib/timeline";

interface ClueCardProps {
  plan: HuntPlan;
  applied: number;
  ended: boolean;
}

export function ClueCard({ plan, applied, ended }: ClueCardProps) {
  const { top, text } = clueCardFor(plan, applied, ended);
  return (
    <div className="hud-card hud-clue">
      <div className="hud-clue-top">{top}</div>
      <p className="hud-clue-text">{text}</p>
    </div>
  );
}
