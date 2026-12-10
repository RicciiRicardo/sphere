import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Seat } from "../api";
import { colorFor } from "../colors";
import { enableVoiceLevel, progress } from "../voice";
import { Avatar, type AvatarState } from "./Avatar";

// Device mode: the team on a ball, laid out like the Sphere device. The ball
// sits in the middle; six seat keys wrap around its front on an inner arc and
// Team, Live, Talk and Briefing on an outer arc. The keyboard map is the same
// one the prototype's physical keys will send.

export interface DeviceTurn {
  thinking: string[];
  routed: string[];
  streaming?: { seatId: string; text: string };
}

interface Props {
  seats: Seat[];
  turn?: DeviceTurn;
  speakingSeat: string | null;
  soundBlocked: boolean;
  busy: boolean;
  listening: boolean;
  liveOn: boolean;
  canTalk: boolean;
  canLive: boolean;
  voiceIcon: string;
  voiceLabel: string;
  picked: string | null;
  draft: string;
  micHint: string;
  error: string;
  onPick(seatId: string | null): void;
  onDraft(text: string): void;
  onCycleVoice(): void;
  onTalk(): void;
  onLive(): void;
  onBriefing(): void;
  onSend(text: string): void;
  onStop(): void;
  onExit(): void;
  // The conversation, shown beside (or under) the ball.
  children?: ReactNode;
  hasConversation: boolean;
}

// The stage is laid out at 400 x 740 (580 with the conversation beside it,
// which takes over the captions) and scaled to fit its half of the screen.
const W = 400;
const H_FULL = 740;
const H_SIDE = 580;
const BALL = { x: 200, y: 240, size: 180 };
const INNER = 150;
const OUTER = 218;
const at = (radius: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return { left: BALL.x + radius * Math.sin(a), top: BALL.y + radius * Math.cos(a) };
};

const STATUS: Record<AvatarState, string> = {
  idle: "Ready",
  listening: "Listening",
  thinking: "Thinking…",
  talking: "Talking",
};

function readSide() {
  try {
    return localStorage.getItem("sphere.deviceSide") !== "off";
  } catch {
    return true;
  }
}

function readCaptions() {
  try {
    return localStorage.getItem("sphere.captions") !== "off";
  } catch {
    return true;
  }
}

export function DeviceMode(p: Props) {
  const keys = p.seats.filter((s) => s.enabled).slice(0, 6);
  const chair = p.seats.find((s) => s.is_chair);
  const colorOf = (id: string) => colorFor(id, Math.max(0, p.seats.findIndex((s) => s.id === id)));

  // Who is on the ball: whoever is speaking, else whoever the team is
  // waiting on, else the seat Ricardo picked, else the chair.
  const onBall =
    p.speakingSeat ?? p.turn?.streaming?.seatId ?? p.turn?.thinking.at(-1) ?? p.picked ?? chair?.id ?? keys[0]?.id ?? "";
  const seat = p.seats.find((s) => s.id === onBall);
  const state: AvatarState = p.speakingSeat
    ? "talking"
    : p.busy
      ? "thinking"
      : p.listening || p.liveOn
        ? "listening"
        : "idle";
  const ringColor = onBall ? colorOf(onBall) : "#6d8bff";
  const moons = (p.turn?.routed ?? []).filter((id) => id !== onBall);

  // The conversation beside the ball; off gives the ball the whole screen,
  // the way the hardware will show it.
  const [sideOn, setSideOn] = useState(readSide);
  const toggleSide = () => {
    setSideOn(!sideOn);
    try {
      localStorage.setItem("sphere.deviceSide", sideOn ? "off" : "on");
    } catch {
      /* storage unavailable */
    }
  };
  const H = sideOn ? H_SIDE : H_FULL;

  const mainRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const fit = () => setScale(Math.min(el.clientWidth / W, el.clientHeight / H, 1.6));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [H]);

  // Keep the reply being read aloud in view in the conversation.
  const sideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!sideOn || !p.speakingSeat) return;
    const turns = sideRef.current?.querySelectorAll(".turn");
    const last = turns?.[turns.length - 1];
    const el = [...(last?.querySelectorAll<HTMLElement>("[data-seat]") ?? [])].filter((x) => x.dataset.seat === p.speakingSeat).at(-1);
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [sideOn, p.speakingSeat]);

  // The mouth follows the real voice once a tap lets the browser route audio.
  useEffect(() => {
    const on = () => void enableVoiceLevel();
    document.addEventListener("pointerdown", on, { once: true });
    return () => document.removeEventListener("pointerdown", on);
  }, []);

  // Keep the screen on while device mode is open.
  useEffect(() => {
    let lock: { release(): Promise<void> } | undefined;
    const request = () => {
      const wl = (navigator as unknown as { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock;
      if (document.visibilityState === "visible" && wl) wl.request("screen").then((l) => (lock = l), () => undefined);
    };
    request();
    document.addEventListener("visibilitychange", request);
    return () => {
      document.removeEventListener("visibilitychange", request);
      void lock?.release().catch(() => undefined);
    };
  }, []);

  // Captions: what's being said aloud, or what Ricardo is saying.
  const [captionsOn, setCaptionsOn] = useState(readCaptions);
  const [caption, setCaption] = useState("");
  useEffect(() => {
    const timer = setInterval(() => {
      const heard = p.speakingSeat ? progress()?.heard : undefined;
      if (heard) setCaption(heard.split(/\s+/).slice(-22).join(" "));
      else if (p.listening && p.draft) setCaption(p.draft);
      else if (p.turn?.streaming && !p.speakingSeat) setCaption(p.turn.streaming.text.slice(-160));
      else setCaption("");
    }, 250);
    return () => clearInterval(timer);
  }, [p.speakingSeat, p.listening, p.draft, p.turn]);
  const toggleCaptions = () => {
    setCaptionsOn(!captionsOn);
    try {
      localStorage.setItem("sphere.captions", captionsOn ? "off" : "on");
    } catch {
      /* storage unavailable */
    }
  };

  const pick = (id: string) => p.onPick(p.picked === id ? null : id);

  // While anyone is talking or the team is still working, the Brief key turns
  // into Stop (and tapping the ball stops them too).
  const stoppable = Boolean(p.speakingSeat) || p.busy;

  // The keyboard map, which the prototype's physical keys will also send.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        if (e.key === "Escape") target.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= keys.length) return pick(keys[n - 1].id);
      const k = e.key.toLowerCase();
      if (k === "s" && stoppable) p.onStop();
      else if (k === "t") p.onPick(null);
      else if (k === "l" && p.canLive) p.onLive();
      else if (k === "b" && !p.busy) p.onBriefing();
      else if (e.key === " " && p.canTalk) {
        e.preventDefault();
        p.onTalk();
      } else if (e.key === "Escape") p.onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const controls = [
    { label: "Team", hint: "T", on: !p.picked, run: () => p.onPick(null), show: true },
    { label: p.liveOn ? "End" : "Live", hint: "L", on: p.liveOn, run: p.onLive, show: p.canLive },
    { label: p.listening ? "Send" : "Talk", hint: "Space", on: p.listening, run: p.onTalk, show: p.canTalk && !p.liveOn },
    stoppable
      ? { label: "Stop", hint: "S", on: false, run: p.onStop, show: true, disabled: false }
      : { label: "Brief", hint: "B", on: false, run: p.onBriefing, show: true, disabled: p.busy },
  ].filter((c) => c.show);
  const controlAngles = controls.length === 4 ? [-45, -15, 15, 45] : controls.length === 3 ? [-30, 0, 30] : [-15, 15];

  return (
    <div className={`device ${sideOn ? "with-side" : ""}`} style={{ "--ring": ringColor } as CSSProperties}>
      <div className="dv-main" ref={mainRef}>
      <div className="dv-stage" style={{ width: W, height: H, transform: `scale(${scale})` }}>
        <div className="dv-top">
          <button className="dv-icon" onClick={p.onCycleVoice} aria-label={p.voiceLabel} title={p.voiceLabel}>
            {p.voiceIcon}
          </button>
          <button
            className="dv-icon"
            onClick={toggleSide}
            aria-label="Conversation"
            title={sideOn ? "Hide the conversation" : "Show the conversation beside the ball"}
            aria-pressed={sideOn}
          >
            💬
          </button>
          {!sideOn && (
            <button className="dv-icon" onClick={toggleCaptions} aria-label="Captions" title="Show or hide captions" aria-pressed={captionsOn}>
              CC
            </button>
          )}
          <span className="spacer" />
          <button className="dv-icon" onClick={p.onExit} aria-label="Leave device mode" title="Leave device mode (Esc)">
            ✕
          </button>
        </div>

        <div className="dv-name">
          <span className="dv-seat-name">{seat?.name ?? "Sphere"}</span>
          <span className="dv-status">
            {p.picked && state === "idle" ? `Talking to ${seat?.name ?? "them"} only` : STATUS[state]}
            {state === "thinking" && <span className="dv-dots" aria-hidden="true" />}
          </span>
        </div>

        {moons.map((id, i) => {
          const spread = moons.length === 1 ? [180] : moons.map((_, j) => 130 + (100 * j) / (moons.length - 1));
          const pos = at(122, spread[i]);
          const s = p.seats.find((x) => x.id === id);
          return (
            <span
              key={id}
              className={`dv-moon ${p.turn?.thinking.includes(id) ? "thinking" : ""}`}
              style={{ left: pos.left, top: pos.top, background: colorOf(id), color: colorOf(id) }}
              title={s?.name}
            />
          );
        })}

        <div className="dv-well" />
        <div
          className={`dv-ball ${stoppable ? "stoppable" : ""}`}
          onClick={stoppable ? p.onStop : undefined}
          title={stoppable ? "Tap to stop (S)" : undefined}
          style={{ left: BALL.x - BALL.size / 2, top: BALL.y - BALL.size / 2, width: BALL.size, height: BALL.size }}>
          {onBall && <Avatar key={onBall} seatId={onBall} color={ringColor} state={state} />}
        </div>

        {keys.map((s, i) => {
          const pos = at(INNER, -15 * (keys.length - 1) + i * 30);
          const isPicked = p.picked === s.id;
          return (
            <button
              key={s.id}
              className={`dv-key seat ${isPicked ? "picked" : ""} ${p.speakingSeat === s.id ? "speaking" : ""} ${s.ready ? "" : "off"}`}
              style={{ left: pos.left, top: pos.top, background: colorOf(s.id) }}
              onClick={() => pick(s.id)}
              title={`${s.name}: ${s.title}${isPicked ? " (your next message goes only to them)" : ""} · key ${i + 1}`}
              aria-pressed={isPicked}
            >
              {s.name}
            </button>
          );
        })}

        {controls.map((c, i) => {
          const pos = at(OUTER, controlAngles[i]);
          return (
            <button
              key={c.hint}
              className={`dv-key control ${c.on ? "on" : ""} ${c.label === "Stop" ? "stop" : ""}`}
              style={{ left: pos.left, top: pos.top }}
              onClick={c.run}
              disabled={c.disabled}
              title={`${c.label} (${c.hint})`}
            >
              {c.label}
            </button>
          );
        })}

        <div className="dv-bottom">
          {captionsOn && !sideOn && <p className="dv-caption">{caption}</p>}
          {p.soundBlocked && <p className="dv-note">Tap anywhere to turn the sound on.</p>}
          {p.micHint && <p className="dv-note">{p.micHint}</p>}
          {p.error && <p className="dv-note error">{p.error}</p>}
          <form
            className="dv-compose"
            onSubmit={(e) => {
              e.preventDefault();
              p.onSend(p.draft);
            }}
          >
            <input
              value={p.draft}
              onChange={(e) => p.onDraft(e.target.value)}
              placeholder={p.listening ? "Listening…" : p.picked ? `Type to ${seat?.name ?? "them"}…` : "Type to the team…"}
              aria-label="Message"
            />
            <button type="submit" disabled={p.busy || !p.draft.trim()}>
              Send
            </button>
          </form>
        </div>
      </div>
      </div>
      {sideOn && (
        <aside className="dv-side" ref={sideRef} aria-label="Conversation">
          {p.speakingSeat && (
            <style>{`.dv-side .turn:last-of-type [data-seat="${CSS.escape(p.speakingSeat)}"] { box-shadow: 0 0 0 2px ${ringColor}; }`}</style>
          )}
          {p.children}
          {!p.hasConversation && <p className="dv-side-empty">The conversation shows here: every reply in full, as the team talks.</p>}
        </aside>
      )}
    </div>
  );
}

