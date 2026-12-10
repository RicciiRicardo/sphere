import { PcmPlayer, type Playable } from "./pcm";
// Voice in and out using the browser's built-in speech services (Chrome and
// Safari), so phase 1 needs no separate voice provider.

interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}

type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export const canListen = () => Boolean(recognitionCtor());
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

export interface Listener {
  stop(): void;
}

// Listens until stop() is called (the second tap on the mic). onText receives the
// running transcript; onDone receives the final text, which may be empty.
export function listen(onText: (text: string) => void, onDone: (text: string) => void, onError: (msg: string) => void): Listener {
  const Ctor = recognitionCtor();
  if (!Ctor) {
    onError("This browser can't listen. Try Chrome or Safari.");
    return { stop() {} };
  }
  const rec = new Ctor();
  rec.lang = navigator.language || "en-US";
  rec.interimResults = true;
  // Keep listening through pauses; Ricardo taps the mic again to send.
  rec.continuous = true;
  let finalText = "";
  let interim = "";
  rec.onresult = (e) => {
    interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    onText((finalText + interim).trim());
  };
  rec.onerror = (e) => {
    if (e.error !== "no-speech" && e.error !== "aborted") onError(`Microphone error: ${e.error}`);
  };
  // Words still unconfirmed when the mic stops are kept, not dropped.
  rec.onend = () => onDone(`${finalText} ${interim}`.trim());
  rec.start();
  return { stop: () => rec.stop() };
}

// Text that reads badly aloud: source lists, links and markdown symbols.
function speakable(text: string) {
  return text
    .split(/\n\s*Sources?:/i)[0]
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\[\d+\]/g, "")
    .replace(/[*_#`>|]/g, "")
    .trim();
}

// Each seat gets its own consistent voice so you can tell them apart by ear.
function voiceFor(seatId: string): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith(navigator.language.slice(0, 2)) || v.lang.startsWith("en"));
  if (!voices.length) return undefined;
  let hash = 0;
  for (const ch of seatId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return voices[hash % voices.length];
}

// Replies are spoken one at a time, in order, so a Roundtable sounds like a
// conversation instead of everyone talking at once.
interface Line {
  text: string;
  seatId: string;
  // The seat's natural voice, fetched from the server as soon as the line is
  // queued so it's ready by its turn. The opening sentence is its own piece,
  // so it comes back in about a second and plays while the rest is made.
  // Undefined means use the browser's voice.
  segments?: Segment[];
  // A reply still being written: more pieces may come (see streamSpeech).
  open?: boolean;
  // Called when a piece is added or the line closes, if the player is waiting.
  wake?: () => void;
  cancelled?: boolean;
}

interface Segment {
  text: string;
  // Streamed audio (Cartesia), when the server streams.
  pcm?: Promise<Response | undefined>;
  // An MP3 to play instead: the normal path, or the backup if streaming failed.
  url: Promise<string | undefined>;
  abort: AbortController;
}

// Natural voices come from the server when it has them set up; otherwise,
// and whenever a request fails, the browser's own speech is used.
let naturalVoices = false;
let streamedVoices = false;
export function setNaturalVoices(on: boolean, streamed = false) {
  naturalVoices = on || streamed;
  streamedVoices = streamed;
}

let player: Playable | null = null;

// Browsers (Safari above all) only let a page play sound it starts on its
// own once the person has clicked or typed on it. So every line plays through
// one shared audio element that the first click or keypress unlocks, and the
// browser's voice gets a silent first utterance at the same moment.
let shared: HTMLAudioElement | null = null;
let unlocked = false;
// Set when sound was blocked or stalled, so the app can say so.
let blocked = false;

function sharedPlayer() {
  if (!shared) shared = new Audio();
  return shared;
}

function silentClip() {
  const n = 800;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 16000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

function unlock() {
  // Web Audio (streamed voices, the mouth) may only start after a tap.
  const ctx = ensureCtx();
  if (ctx && ctx.state !== "running") void ctx.resume().catch(() => undefined);
  if (unlocked || current) return;
  const el = sharedPlayer();
  el.src = silentClip();
  el.play()
    .then(() => {
      unlocked = true;
      if (blocked) {
        blocked = false;
        notify();
      }
    })
    .catch(() => undefined);
  if (canSpeak()) speechSynthesis.speak(new SpeechSynthesisUtterance(" "));
}

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", unlock, true);
  document.addEventListener("keydown", unlock, true);
}
// How far the browser's voice has got through the current line, for progress().
let browserParts: string[] = [];
// Which piece of a natural-voice line is playing, for progress().
let segmentIndex = 0;
// Paused while Ricardo might be cutting in, until his words come back.
let paused = false;
let browserIndex = -1;

function fetchSegment(text: string, seatId: string): Segment {
  const abort = new AbortController();
  const post = (path: string) =>
    fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, seatId }),
      signal: abort.signal,
    });
  const mp3 = () =>
    post("/api/tts")
      .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : undefined))
      .catch(() => undefined);
  if (!streamedVoices || !ensureCtx()) return { text, url: mp3(), abort };
  const pcm = post("/api/tts/stream")
    .then((r) => (r.ok && r.body ? r : undefined))
    .catch(() => undefined);
  // Only if streaming fails: the MP3 voice, then the browser's.
  const url = pcm.then((r) => (r || abort.signal.aborted ? undefined : mp3()));
  return { text, pcm, url, abort };
}

// The opening sentence or two (at least a few words), then pieces of a few
// sentences each. All are requested at once, so the first plays within about
// a second and each later one is ready before the one before it ends.
const OPENING = 40;
const PIECE = 350;
function splitPieces(text: string): string[] {
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
  const out: string[] = [];
  let buf = "";
  for (const sentence of sentences) {
    buf += sentence;
    if (buf.trim().length >= (out.length ? PIECE : OPENING)) {
      out.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out.length ? out : [text];
}

function discard(line: Line | null) {
  if (!line) return;
  line.cancelled = true;
  for (const seg of line.segments ?? []) {
    seg.abort.abort();
    seg.url.then((url) => url && URL.revokeObjectURL(url));
  }
}

function silence() {
  paused = false;
  if (player) {
    player.onended = null;
    player.onerror = null;
    player.pause();
    if (player instanceof PcmPlayer) player.dispose();
    player = null;
  }
  speechSynthesis.cancel();
}

export interface SpeakingState {
  seatId: string | null;
  queued: number;
  // The browser blocked or stalled the sound; a click usually fixes it.
  blocked: boolean;
}

const queue: Line[] = [];
let current: Line | null = null;
let listeners: ((s: SpeakingState) => void)[] = [];
// Set by the Stop button: the rest of this turn stays quiet until Ricardo
// sends something new or taps Play.
let held = false;
// Bumped by stop and skip, so a line that was cut off doesn't start the next one twice.
let generation = 0;

function notify() {
  const state = { seatId: current?.seatId ?? null, queued: queue.length, blocked };
  for (const l of listeners) l(state);
}

export function onSpeaking(listener: (s: SpeakingState) => void): () => void {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}

// Chrome stops long utterances after about 15 seconds, so each line is
// spoken in sentence-sized pieces.
function chunks(text: string): string[] {
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
  const out: string[] = [];
  let buf = "";
  for (const s of sentences) {
    if ((buf + s).length > 220 && buf) {
      out.push(buf.trim());
      buf = "";
    }
    buf += s;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

function playNext() {
  if (current || !queue.length) {
    notify();
    return;
  }
  const line = (current = queue.shift()!);
  notify();
  const gen = generation;
  const done = () => {
    if (gen !== generation) return;
    discard(line);
    current = null;
    playNext();
  };
  if (!line.segments) return browserSpeak(line, done);
  const segments = line.segments;
  // Each piece ends exactly once: by finishing, or by falling back to the
  // browser's voice for what's left if the audio can't play (a late error
  // must not replay it).
  const playSegment = (i: number) => {
    if (gen !== generation) return;
    if (i >= segments.length) {
      // More of a reply still being written: wait for its next piece.
      if (line.open) {
        line.wake = () => playSegment(i);
        return;
      }
      return done();
    }
    segmentIndex = i;
    const rest = () => segments.slice(i).map((seg) => seg.text).join(" ");
    const seg = segments[i];
    Promise.all([seg.pcm, seg.url]).then(([res, url]) => {
      if (gen !== generation) return;
      if (!res && !url) return browserSpeak(line, done, rest());
      let settled = false;
      let watch: ReturnType<typeof setInterval> | undefined;
      const settle = () => {
        if (settled) return false;
        settled = true;
        clearInterval(watch);
        audio.onended = null;
        audio.onerror = null;
        return true;
      };
      const next = () => {
        if (!settle()) return;
        if (audio instanceof PcmPlayer) audio.dispose();
        playSegment(i + 1);
      };
      const fallBack = () => {
        if (gen !== generation || !settle()) return;
        audio.pause();
        if (audio instanceof PcmPlayer) audio.dispose();
        if (player === audio) player = null;
        browserSpeak(line, done, rest());
      };
      const audio: Playable = res ? new PcmPlayer(audioCtx!, voiceOut!, res, Number(res.headers.get("X-Sample-Rate")) || 24000) : sharedPlayer();
      player = audio;
      audio.onended = next;
      audio.onerror = fallBack;
      if (audio instanceof HTMLAudioElement) audio.src = url!;
      wakeAudio();
      // Autoplay can be refused (Safari, after a long wait); fall back rather than go silent.
      audio.play().catch(() => {
        if (paused) return;
        blocked = true;
        notify();
        fallBack();
      });
      // A play() that succeeds can still sit frozen at the start. If the audio
      // hasn't moved for four seconds, use the browser's voice; if it froze
      // part-way, move on. Nothing stays stuck on "speaking".
      let last = -1;
      let still = 0;
      watch = setInterval(() => {
        if (settled || gen !== generation) return clearInterval(watch);
        if (paused || audio.currentTime > last + 0.05) {
          last = Math.max(last, audio.currentTime);
          still = 0;
          return;
        }
        if (++still < 4) return;
        if (last < 0.3) {
          blocked = true;
          notify();
          fallBack();
        } else next();
      }, 1000);
    });
  };
  playSegment(0);
}

function browserSpeak(line: Line, done: () => void, text = speakable(line.text)) {
  const parts = chunks(text);
  browserParts = parts;
  browserIndex = -1;
  const voice = voiceFor(line.seatId);
  if (!parts.length) return done();
  // If the browser's voice never starts (blocked, or no voices installed),
  // move on after a few seconds; and never wait longer than the line could take.
  const gen = generation;
  let started = false;
  let finished = false;
  const end = () => {
    if (finished) return;
    finished = true;
    clearTimeout(noStart);
    clearTimeout(cap);
    done();
  };
  const noStart = setTimeout(() => {
    if (started || gen !== generation) return;
    blocked = true;
    notify();
    speechSynthesis.cancel();
    end();
  }, 4000);
  const words = parts.join(" ").split(/\s+/).length;
  // People speak about 2.5 words a second; allow a little more, then move on.
  const cap = setTimeout(() => gen === generation && end(), (words / 2.2 + 5) * 1000);
  parts.forEach((part, i) => {
    const utterance = new SpeechSynthesisUtterance(part);
    utterance.onstart = () => {
      started = true;
      browserIndex = i;
      lastWord = 0;
    };
    utterance.onboundary = (e) => {
      if (e.name === "word") lastWord = performance.now();
    };
    if (voice) utterance.voice = voice;
    utterance.rate = 1.05;
    if (i === parts.length - 1) {
      utterance.onend = end;
      utterance.onerror = end;
    }
    speechSynthesis.speak(utterance);
  });
}

// Adds a line to the end of the queue.
export function enqueueSpeech(text: string, seatId: string) {
  if (!canSpeak() || !text.trim() || held) return;
  const line: Line = { text, seatId };
  if (naturalVoices) line.segments = splitPieces(speakable(text)).map((t) => fetchSegment(t, seatId));
  queue.push(line);
  playNext();
}

export interface StreamedSpeech {
  // More of the reply, as it arrives.
  add(delta: string): void;
  // The reply is complete. Returns false if nothing was ever spoken (all of
  // it was an email draft, say), so the caller can read the final text instead.
  end(): boolean;
}

// Where reading aloud stops: email drafts go to their own cards and sources
// are a list of links.
function speakableEnd(raw: string) {
  const marks = [raw.indexOf("[[DRAFT"), raw.search(/\n\s*Sources?:/i)].filter((i) => i >= 0);
  return marks.length ? Math.min(...marks) : raw.length;
}

// Reads a reply aloud while it's still being written: each finished sentence
// or few goes to the speech service as soon as it's complete, so the first
// words play a second or two after the reply starts instead of after it ends.
// Only with natural voices; otherwise returns undefined and the caller reads
// the finished reply.
let stops = 0;
export function streamSpeech(seatId: string): StreamedSpeech | undefined {
  if (!canSpeak() || held || !naturalVoices) return undefined;
  const stopsAtStart = stops;
  let raw = "";
  let used = 0;
  let line: Line | undefined;
  const alive = () => !line?.cancelled && stops === stopsAtStart && !held;
  const push = (text: string) => {
    const said = speakable(text);
    if (!said) return;
    if (!line) {
      line = { text: said, seatId, segments: [], open: true };
      queue.push(line);
    } else line.text += ` ${said}`;
    line.segments!.push(fetchSegment(said, seatId));
    const wake = line.wake;
    line.wake = undefined;
    if (wake) wake();
    else playNext();
  };
  return {
    add(delta) {
      if (!alive()) return;
      raw += delta;
      const ready = raw.slice(used, speakableEnd(raw));
      // Up to the end of the last finished sentence.
      let end = -1;
      for (const m of ready.matchAll(/[.!?]["')\]]?\s+|\n+/g)) end = m.index + m[0].length;
      if (end < 0) return;
      const text = ready.slice(0, end);
      if (text.trim().length < (line ? PIECE : OPENING)) return;
      used += end;
      push(text);
    },
    end() {
      if (alive()) {
        const rest = raw.slice(used, speakableEnd(raw));
        used = raw.length;
        if (rest.trim()) push(rest);
      }
      if (!line) return false;
      line.open = false;
      const wake = line.wake;
      line.wake = undefined;
      wake?.();
      return true;
    },
  };
}

// Drops whatever is playing or queued and says this instead.
export function speak(text: string, seatId: string) {
  stopSpeaking();
  held = false;
  enqueueSpeech(text, seatId);
}

// Cuts off the current speaker and moves on to the next one.
export function skipSpeaker() {
  if (!canSpeak()) return;
  generation++;
  discard(current);
  current = null;
  silence();
  playNext();
}

export function stopSpeaking() {
  if (!canSpeak()) return;
  stops++;
  generation++;
  discard(current);
  queue.splice(0).forEach(discard);
  current = null;
  silence();
  notify();
}

// Stop button: silence now and for the rest of this turn.
export function holdSpeech() {
  stopSpeaking();
  held = true;
}

// A new turn may speak again.
export function releaseSpeech() {
  held = false;
}

export const isSpeaking = () => current !== null;

// Device mode: how loud the speaking seat is right now (0 to 1), for the
// avatar's mouth. Natural voices are measured from the shared audio element
// through an analyser. It's only connected after a tap in device mode (the
// browser allows audio routing then) and only once the audio context is
// running, since an element routed through a suspended context goes silent.
// The browser's own voice can't be measured, so it gets a speaking rhythm.
let audioCtx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
// Streamed voices play into this, which runs through the analyser.
let voiceOut: GainNode | null = null;
let samples: Float32Array<ArrayBuffer> | null = null;
// Whether the shared audio element (MP3 voices) also runs through it.
let elementRouted = false;

function ensureCtx(): AudioContext | null {
  if (audioCtx) return audioCtx;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    // iPhones mute Web Audio with the silent switch unless the page says it's playback.
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = "playback";
    const ctx = new Ctx();
    const node = ctx.createAnalyser();
    node.fftSize = 1024;
    node.smoothingTimeConstant = 0.3;
    node.connect(ctx.destination);
    const out = ctx.createGain();
    out.connect(node);
    samples = new Float32Array(node.fftSize);
    analyser = node;
    voiceOut = out;
    audioCtx = ctx;
    return ctx;
  } catch (err) {
    console.warn("web audio unavailable", err);
    return null;
  }
}

export async function enableVoiceLevel(): Promise<boolean> {
  if (elementRouted) return true;
  const ctx = ensureCtx();
  if (!ctx || !analyser) return false;
  try {
    await ctx.resume();
    if (ctx.state !== "running" || elementRouted) return elementRouted;
    ctx.createMediaElementSource(sharedPlayer()).connect(analyser);
    elementRouted = true;
    return true;
  } catch (err) {
    console.warn("voice level unavailable", err);
    return false;
  }
}

// Keeps the audio context awake (phones suspend it in the background), so
// natural voices routed through it never play into silence.
function wakeAudio() {
  if (audioCtx && audioCtx.state !== "running") void audioCtx.resume();
}

// The mouth follows the voice in three ways:
// - Natural voices: speech-band loudness from the analyser, scaled to the
//   voice's own recent peak (so quiet and loud voices both articulate), with a
//   gate so pauses close the mouth fully.
// - The width comes from how bright the sound is: "ee" sounds pull the mouth
//   wide, "oo" sounds keep it round.
// - The analyser hears the sound before the speaker plays it, so readings are
//   held back by the output delay the browser reports.
// The browser's own voice can't be measured, so the mouth opens on each word
// it reports starting, or on a speaking rhythm if it reports none.
let freq: Uint8Array<ArrayBuffer> | null = null;
let peak = 0.05;
let level = 0;
let wide = 0.5;
const history: { t: number; open: number; wide: number }[] = [];
let lastWord = 0;

function measure(): { open: number; wide: number } {
  if (!analyser || !samples) return { open: 0, wide: 0.5 };
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const v of samples) sum += v * v;
  const rms = Math.sqrt(sum / samples.length);
  peak = Math.max(rms, peak * 0.995, 0.02);
  const norm = rms / peak;
  const open = norm < 0.18 ? 0 : Math.min(1, (norm - 0.18) / 0.62);
  freq ??= new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(freq);
  const hz = (audioCtx?.sampleRate ?? 48000) / analyser.fftSize;
  let low = 0;
  let high = 0;
  for (let i = 0; i < freq.length; i++) {
    const f = i * hz;
    if (f >= 200 && f < 1000) low += freq[i];
    else if (f >= 1800 && f < 5000) high += freq[i];
  }
  const shape = low + high > 0 ? high / (low + high) : 0.5;
  return { open, wide: Math.min(1, shape * 2) };
}

export function voiceMouth(): { open: number; wide: number } {
  const now = performance.now();
  let target = 0;
  let targetWide = 0.5;
  if (current) {
    const playing = player && !player.paused;
    const measurable = player instanceof PcmPlayer || elementRouted;
    if (playing && measurable && analyser && samples) {
      const m = measure();
      history.push({ t: now, ...m });
      const delay = ((audioCtx?.outputLatency || 0) + (audioCtx?.baseLatency || 0)) * 1000;
      while (history.length > 1 && history[1].t <= now - delay) history.shift();
      target = history[0].open;
      targetWide = history[0].wide;
    } else if (!paused && (playing || (canSpeak() && speechSynthesis.speaking))) {
      if (lastWord && now - lastWord < 1500) {
        const since = now - lastWord;
        target = since < 60 ? 0.9 : Math.max(0, 0.9 - (since - 60) / 220);
      } else {
        const t = now / 1000;
        target = Math.max(0, 0.35 + 0.3 * Math.sin(t * 13) + 0.2 * Math.sin(t * 5.3));
      }
    }
  }
  if (!current) history.length = 0;
  // Opens fast, closes a touch slower, like a real mouth.
  level += (target - level) * (target > level ? 0.7 : 0.45);
  wide += (targetWide - wide) * 0.3;
  return { open: level, wide };
}

export const voiceLevel = () => voiceMouth().open;

// Roughly what Ricardo has heard of the line being spoken right now: the last
// stretch of it up to the current playback position.
export function progress(): { seatId: string; heard: string } | undefined {
  if (!current) return undefined;
  const words = speakable(current.text).split(/\s+/).filter(Boolean);
  let fraction = 0.5;
  const segs = current.segments;
  if (player && Number.isFinite(player.duration) && player.duration > 0) {
    const within = player.currentTime / player.duration;
    if (segs && segs.length > 1) {
      const total = segs.reduce((n, seg) => n + seg.text.length, 0);
      const before = segs.slice(0, segmentIndex).reduce((n, seg) => n + seg.text.length, 0);
      fraction = (before + within * (segs[segmentIndex]?.text.length ?? 0)) / total;
    } else fraction = within;
  } else if (browserParts.length) fraction = (browserIndex + 1) / browserParts.length;
  const upTo = Math.max(1, Math.round(words.length * Math.min(1, fraction)));
  return { seatId: current.seatId, heard: words.slice(Math.max(0, upTo - 60), upTo).join(" ") };
}

export interface LiveHandlers {
  // Ricardo started speaking (over the team, or into silence).
  onBargeIn(): void;
  // The running transcript of what he's saying.
  onHeard(text: string): void;
  // He finished a sentence (a pause of about 1.4 seconds).
  onUtterance(text: string): void;
  onError(message: string): void;
}

// Words that cut the team off on their own, before a full sentence.
const CUT_WORDS = /^(stop|wait|hold on|hang on|pause|quiet|enough|okay stop|ok stop)\b/i;

// The live table: the mic stays open, Ricardo can talk over the team to cut
// them off, and each sentence goes to the team when he pauses. The mic also
// hears the speakers, so while a seat is talking, words that mostly match
// what it's saying are ignored as its own echo (headphones avoid this).
export function liveListen(h: LiveHandlers): Listener {
  const Ctor = recognitionCtor();
  if (!Ctor) {
    h.onError("This browser can't listen. Try Chrome or Safari.");
    return { stop() {} };
  }
  let active = true;
  let rec: Recognition | null = null;
  let finalText = "";
  let interim = "";
  let speaking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const isEcho = (said: string) => {
    if (!current) return false;
    const line = speakable(current.text).toLowerCase();
    const words = said.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    if (!words.length) return true;
    return words.filter((w) => line.includes(w)).length / words.length >= 0.7;
  };

  const flush = () => {
    const said = `${finalText} ${interim}`.trim();
    finalText = "";
    interim = "";
    speaking = false;
    if (said) h.onUtterance(said);
  };

  const start = () => {
    const r = (rec = new Ctor());
    r.lang = navigator.language || "en-US";
    r.interimResults = true;
    r.continuous = true;
    r.onresult = (e) => {
      interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += ` ${res[0].transcript}`;
        else interim += res[0].transcript;
      }
      const said = `${finalText} ${interim}`.trim();
      if (!said) return;
      if (!speaking) {
        // While a seat is talking, only a real cut-in counts: a stop word, or
        // two or more words that aren't the seat's own voice coming back.
        if (current && !CUT_WORDS.test(said) && (said.split(/\s+/).length < 2 || isEcho(said))) {
          finalText = "";
          interim = "";
          return;
        }
        speaking = true;
        h.onBargeIn();
      }
      h.onHeard(said);
      clearTimeout(timer);
      timer = setTimeout(flush, 1400);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        active = false;
        h.onError("Sphere isn't allowed to use the microphone. Allow it in the browser's site settings.");
      }
    };
    // Browsers end recognition after a while; keep the table listening.
    r.onend = () => {
      if (active) setTimeout(() => active && start(), 250);
    };
    r.start();
  };
  start();
  return {
    stop() {
      active = false;
      clearTimeout(timer);
      rec?.stop();
    },
  };
}

// Ricardo may be cutting in: hold the speaker where they are until his words
// come back, then either resume (it was noise or the speakers) or stop.
export function pauseSpeech() {
  if (!current || paused) return;
  paused = true;
  player?.pause();
  if (canSpeak()) speechSynthesis.pause();
}

export function resumeSpeech() {
  if (!paused) return;
  paused = false;
  wakeAudio();
  player?.play().catch(() => undefined);
  if (canSpeak()) speechSynthesis.resume();
}

// Whether what the mic picked up is mostly the speaking seat's own words.
export function looksLikeEcho(said: string): boolean {
  if (!current) return false;
  const line = speakable(current.text).toLowerCase();
  const words = said.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  if (!words.length) return true;
  return words.filter((w) => line.includes(w)).length / words.length >= 0.7;
}
