import { JetBrains_Mono, Lilita_One, Nunito } from "next/font/google";

export const display = Lilita_One({
  subsets: ["latin"],
  weight: "400",
  variable: "--f-display",
  display: "swap",
});

export const body = Nunito({
  subsets: ["latin"],
  weight: ["400", "600", "800"],
  variable: "--f-body",
  display: "swap",
});

// Used only for chain handles.
export const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: "400",
  variable: "--f-mono",
  display: "swap",
});
