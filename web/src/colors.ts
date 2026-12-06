// Each seat's colour: its dot in the team list, its ring and ball in device mode.
export const SEAT_COLORS: Record<string, string> = {
  claude: "#d97757",
  muse: "#4f7cff",
  perplexity: "#20b8a6",
  grok: "#a0a4ad",
  chatgpt: "#10a37f",
  gemini: "#8e75ff",
};
const FALLBACK_COLORS = ["#c678dd", "#e5a03c", "#e06c75", "#56b6c2"];
export const colorFor = (id: string, i = 0) => SEAT_COLORS[id] ?? FALLBACK_COLORS[i % FALLBACK_COLORS.length];
