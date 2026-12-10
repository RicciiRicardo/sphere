import { isMock, isProviderReady, openaiClient } from "./providers.js";

// Natural voices for read-aloud, from OpenAI's speech API with the existing
// OpenAI key. The browser's built-in speech stays as the fallback whenever
// this is off or a request fails. SPHERE_TTS=off turns it off.
const PREFERRED_MODEL = process.env.SPHERE_TTS_MODEL?.trim() || "gpt-4o-mini-tts";
const FALLBACK_MODEL = "tts-1";
let workingModel: string | undefined;

const ttsOff = () => process.env.SPHERE_TTS?.trim() === "off";

export function ttsAvailable() {
  return !isMock() && !ttsOff() && isProviderReady("openai");
}

// Cartesia streams raw audio while it's being made, so the first words play
// almost at once and sentences follow without gaps. Used whenever
// CARTESIA_API_KEY is set; OpenAI stays as the backup. In mock mode,
// SPHERE_MOCK_VOICE=1 streams a made-up voice so playback can be tested.
const cartesiaKey = () => process.env.CARTESIA_API_KEY?.trim() ?? "";
export const mockVoice = () => isMock() && process.env.SPHERE_MOCK_VOICE === "1";
export function streamAvailable() {
  return !ttsOff() && (mockVoice() || (!isMock() && Boolean(cartesiaKey())));
}

export function ttsInfo() {
  if (streamAvailable()) return { enabled: true, provider: "cartesia", model: CARTESIA_MODEL, stream: true };
  return { enabled: ttsAvailable(), provider: "openai", model: workingModel ?? PREFERRED_MODEL, stream: false };
}

// Each seat must be easy to tell apart by ear: three women's and three men's
// voices, alternating around the table, with different pace and manner.
// All are offered by both speech models, so a seat keeps its voice if the
// model falls back. Seats not listed get one of the rest, picked by their id.
const VOICES = ["alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];
const SEAT_VOICES: Record<string, { voice: string; speed: number; style: string }> = {
  muse: {
    voice: "coral",
    speed: 1.0,
    style: "A warm, composed woman's voice, decisive and reassuring, like a trusted chief of staff giving a briefing.",
  },
  claude: {
    voice: "onyx",
    speed: 0.95,
    style: "A deep, measured man's voice, unhurried and thoughtful, like a senior strategist.",
  },
  perplexity: {
    voice: "nova",
    speed: 1.08,
    style: "A bright, crisp woman's voice, precise and matter-of-fact, like a researcher reporting findings.",
  },
  grok: {
    voice: "ash",
    speed: 1.15,
    style: "An energetic, fast-talking man's voice with a bit of edge, like someone sharing breaking news.",
  },
  chatgpt: {
    voice: "fable",
    speed: 1.0,
    style: "A friendly, expressive man's voice with a British accent, playful and conversational.",
  },
  gemini: {
    voice: "sage",
    speed: 0.92,
    style: "A calm, low, even woman's voice, careful and analytical, like an analyst walking through numbers.",
  },
};

function voiceFor(seatId: string) {
  const known = SEAT_VOICES[seatId];
  if (known) return known;
  const taken = new Set(Object.values(SEAT_VOICES).map((v) => v.voice));
  const free = VOICES.filter((v) => !taken.has(v));
  let hash = 0;
  for (const ch of seatId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return { voice: free[hash % free.length], speed: 1.0, style: "Natural and conversational." };
}

async function synthesize(model: string, text: string, seatId: string): Promise<Buffer> {
  const { voice, speed, style } = voiceFor(seatId);
  const response = await openaiClient("openai").audio.speech.create({
    model,
    voice,
    input: text,
    response_format: "mp3",
    speed,
    // Only the newer model takes speaking-style instructions.
    ...(model === FALLBACK_MODEL ? {} : { instructions: style }),
  });
  return Buffer.from(await response.arrayBuffer());
}

// MP3 audio of the text in the seat's voice. Falls back to the older speech
// model once if the preferred one isn't available on this key.
export async function speech(text: string, seatId: string): Promise<Buffer> {
  const input = text.slice(0, 4000);
  if (workingModel) return synthesize(workingModel, input, seatId);
  try {
    const audio = await synthesize(PREFERRED_MODEL, input, seatId);
    workingModel = PREFERRED_MODEL;
    return audio;
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 400 && status !== 404) throw err;
    console.error(`speech model ${PREFERRED_MODEL} unavailable, trying ${FALLBACK_MODEL}`, err);
    const audio = await synthesize(FALLBACK_MODEL, input, seatId);
    workingModel = FALLBACK_MODEL;
    return audio;
  }
}

// ---- Cartesia (streaming) ----

const CARTESIA_URL = "https://api.cartesia.ai";
const CARTESIA_VERSION = "2026-08-14";
const CARTESIA_MODEL = process.env.CARTESIA_MODEL?.trim() || "sonic-3.6";
export const STREAM_RATE = 24000;

// Cartesia's recommended conversational voices, matched to each seat's
// character (ChatGPT and Gemini keep their British voices). Grok and any
// added seat get another English voice from Cartesia's library, picked once.
// CARTESIA_VOICES='{"grok":"<voice id>"}' overrides any seat.
const CARTESIA_SEATS: Record<string, { id: string; speed: number }> = {
  muse: { id: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4", speed: 1.0 }, // Skylar
  claude: { id: "47c38ca4-5f35-497b-b1a3-415245fb35e1", speed: 0.97 }, // Daniel
  perplexity: { id: "9626c31c-bec5-4cca-baa8-f8ba9e84c8bc", speed: 1.05 }, // Jacqueline
  chatgpt: { id: "ef191366-f52f-447a-a398-ed8c0f2943a1", speed: 1.0 }, // Archie
  gemini: { id: "62ae83ad-4f6a-430b-af41-a9bede9286ca", speed: 0.95 }, // Gemma
};
const SEAT_SPEED: Record<string, number> = { grok: 1.1 };
const picked = new Map<string, string>();

function overrides(): Record<string, string> {
  try {
    return JSON.parse(process.env.CARTESIA_VOICES || "{}");
  } catch {
    return {};
  }
}

function cartesiaHeaders() {
  return {
    Authorization: `Bearer ${cartesiaKey()}`,
    "Cartesia-Version": CARTESIA_VERSION,
    "Content-Type": "application/json",
  };
}

async function cartesiaVoice(seatId: string): Promise<{ id: string; speed: number }> {
  const speed = CARTESIA_SEATS[seatId]?.speed ?? SEAT_SPEED[seatId] ?? 1.0;
  const forced = overrides()[seatId];
  if (forced) return { id: forced, speed };
  if (CARTESIA_SEATS[seatId]) return CARTESIA_SEATS[seatId];
  const known = picked.get(seatId);
  if (known) return { id: known, speed };
  const taken = new Set([...Object.values(CARTESIA_SEATS).map((v) => v.id), ...picked.values()]);
  const gender = seatId === "grok" ? "masculine" : "";
  const url = `${CARTESIA_URL}/voices?language=en&limit=50${gender ? `&gender=${gender}` : ""}`;
  const r = await fetch(url, { headers: cartesiaHeaders() });
  if (!r.ok) throw new Error(`Cartesia voices: ${r.status} ${await r.text()}`);
  const voices = ((await r.json()) as { data?: { id: string }[] }).data ?? [];
  const free = voices.filter((v) => !taken.has(v.id));
  if (!free.length) return CARTESIA_SEATS.claude;
  let hash = 0;
  for (const ch of seatId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const id = free[hash % free.length].id;
  picked.set(seatId, id);
  return { id, speed };
}

// Raw 16-bit, 24 kHz mono audio of the text, streamed as it's made.
export async function speechStream(text: string, seatId: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const input = text.slice(0, 4000);
  if (mockVoice()) return mockStream(input, signal);
  const voice = await cartesiaVoice(seatId);
  const r = await fetch(`${CARTESIA_URL}/tts/bytes`, {
    method: "POST",
    headers: cartesiaHeaders(),
    signal,
    body: JSON.stringify({
      model_id: CARTESIA_MODEL,
      transcript: input,
      voice: { id: voice.id },
      language: "en",
      output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: STREAM_RATE },
      generation_config: { speed: voice.speed },
    }),
  });
  if (!r.ok || !r.body) throw new Error(`Cartesia: ${r.status} ${await r.text().catch(() => "")}`);
  return r.body;
}

// A made-up voice for local testing: a hum shaped into syllables, about the
// length the text would take to say, sent in small pieces like the real thing.
function mockStream(text: string, signal: AbortSignal): ReadableStream<Uint8Array> {
  const seconds = Math.min(30, Math.max(1, text.split(/\s+/).length / 2.6));
  const total = Math.round(seconds * STREAM_RATE);
  const piece = Math.round(STREAM_RATE * 0.1);
  let at = 0;
  return new ReadableStream({
    async pull(controller) {
      if (signal.aborted || at >= total) return controller.close();
      await new Promise((r) => setTimeout(r, at === 0 ? 250 : 40));
      const n = Math.min(piece, total - at);
      const buf = new Uint8Array(n * 2);
      const view = new DataView(buf.buffer);
      for (let i = 0; i < n; i++) {
        const t = (at + i) / STREAM_RATE;
        const syllable = Math.max(0, Math.sin(t * Math.PI * 4.5)) ** 2 * (Math.sin(t * 1.7) > -0.8 ? 1 : 0);
        const v = Math.sin(2 * Math.PI * 180 * t) * 0.6 + Math.sin(2 * Math.PI * 900 * t) * 0.25 * syllable;
        view.setInt16(i * 2, Math.round(v * syllable * 9000), true);
      }
      at += n;
      controller.enqueue(buf);
    },
  });
}
