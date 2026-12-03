// Placeholder characters for device mode: one face structure, and per seat
// its own eyes, brows and one small feature, so each agent is recognisable on
// the ball until the designed characters (Rive) replace them.

export type Eyes = "round" | "almond" | "wide" | "sleepy" | "oval" | "spark";
export type Brows = "none" | "flat" | "arched" | "angled";
export type Feature = "none" | "spark" | "glasses" | "antenna" | "bolt" | "freckles" | "stars";

export interface Look {
  eyes: Eyes;
  brows: Brows;
  feature: Feature;
}

const LOOKS: Record<string, Look> = {
  // Mily, the chair: warm and decisive.
  muse: { eyes: "almond", brows: "arched", feature: "spark" },
  // Deep and measured.
  claude: { eyes: "round", brows: "flat", feature: "glasses" },
  // Bright and curious, always searching.
  perplexity: { eyes: "wide", brows: "arched", feature: "antenna" },
  // Fast and a little sly.
  grok: { eyes: "sleepy", brows: "angled", feature: "bolt" },
  // Friendly all-rounder.
  chatgpt: { eyes: "oval", brows: "flat", feature: "freckles" },
  // Calm analyst.
  gemini: { eyes: "spark", brows: "none", feature: "stars" },
};

const EYES: Eyes[] = ["round", "almond", "wide", "sleepy", "oval", "spark"];
const BROWS: Brows[] = ["flat", "arched", "angled", "none"];
const FEATURES: Feature[] = ["spark", "glasses", "antenna", "bolt", "freckles", "stars"];

// A seat added later gets a steady look made from its id.
export function lookFor(seatId: string): Look {
  const known = LOOKS[seatId];
  if (known) return known;
  let h = 0;
  for (const ch of seatId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { eyes: EYES[h % EYES.length], brows: BROWS[(h >> 3) % BROWS.length], feature: FEATURES[(h >> 6) % FEATURES.length] };
}
