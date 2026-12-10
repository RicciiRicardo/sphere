// Plays a streamed natural voice: raw 16-bit mono audio arriving in pieces
// over one HTTP response. Each piece is scheduled right after the one before
// on the Web Audio clock, so playback starts with the first piece and has no
// gaps. It behaves like an audio element (play, pause, currentTime, ended),
// so the speech queue drives both the same way.

export interface Playable {
  play(): Promise<void>;
  pause(): void;
  readonly paused: boolean;
  readonly currentTime: number;
  readonly duration: number;
  onended: ((ev: Event) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
}

export class PcmPlayer implements Playable {
  onended: ((ev: Event) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private startAt = -1;
  private endAt = 0;
  private finished = false;
  private stopped = false;
  private held = false;
  private started = false;
  private leftover: Uint8Array | null = null;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;

  constructor(
    private ctx: AudioContext,
    private out: AudioNode,
    private res: Response,
    private rate: number,
  ) {}

  get paused() {
    return this.stopped || this.held || this.ctx.state !== "running";
  }

  // Seconds heard so far (the audio clock stops while paused).
  get currentTime() {
    return this.startAt < 0 ? 0 : Math.max(0, this.ctx.currentTime - this.startAt);
  }

  // Seconds received so far; the whole length once the stream has ended.
  get duration() {
    return this.startAt < 0 ? NaN : this.endAt - this.startAt;
  }

  play() {
    this.held = false;
    if (!this.started) {
      this.started = true;
      void this.pump();
    }
    return this.ctx.resume();
  }

  pause() {
    this.held = true;
    void this.ctx.suspend().catch(() => undefined);
  }

  // Stops for good and frees the audio clock for whatever plays next.
  dispose() {
    if (this.stopped) return;
    this.stopped = true;
    for (const s of this.sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* never started */
      }
    }
    this.sources.clear();
    void this.reader?.cancel().catch(() => undefined);
    if (this.held) {
      this.held = false;
      void this.ctx.resume().catch(() => undefined);
    }
  }

  private async pump() {
    try {
      this.reader = this.res.body!.getReader();
      for (;;) {
        const { done, value } = await this.reader.read();
        if (this.stopped) return;
        if (done) break;
        if (value?.length) this.schedule(value);
      }
      this.finished = true;
      if (!this.sources.size) this.end();
    } catch {
      if (!this.stopped) this.onerror?.(new Event("error"));
    }
  }

  private schedule(bytes: Uint8Array) {
    let data = bytes;
    if (this.leftover) {
      data = new Uint8Array(this.leftover.length + bytes.length);
      data.set(this.leftover);
      data.set(bytes, this.leftover.length);
      this.leftover = null;
    }
    const n = data.length >> 1;
    if (data.length & 1) this.leftover = data.slice(n * 2);
    if (!n) return;
    const view = new DataView(data.buffer, data.byteOffset, n * 2);
    const buffer = this.ctx.createBuffer(1, n, this.rate);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.out);
    // Straight after the piece before; if the network fell behind, just after now.
    const at = Math.max(this.ctx.currentTime + 0.03, this.endAt);
    if (this.startAt < 0) this.startAt = at;
    src.start(at);
    this.endAt = at + n / this.rate;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      if (this.finished && !this.sources.size) this.end();
    };
  }

  private end() {
    if (this.stopped) return;
    this.stopped = true;
    this.onended?.(new Event("ended"));
  }
}
