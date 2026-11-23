import { loadHeroHunts } from "@/lib/replays";
import { IslandHero } from "./IslandHero";

export function Hero() {
  return <IslandHero hunts={loadHeroHunts()} />;
}
