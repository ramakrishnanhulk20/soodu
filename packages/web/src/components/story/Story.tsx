import { loadHeroHunts } from "@/lib/replays";
import { pickStoryHunt } from "@/lib/story";
import { HowItWorks } from "./HowItWorks";

// The story hunt is chosen by rule from the exported replays. If no hunt qualifies there is nothing true to show,
// so the section does not render.
export function Story() {
  const hunt = pickStoryHunt(loadHeroHunts());
  return hunt ? <HowItWorks hunt={hunt} /> : null;
}
