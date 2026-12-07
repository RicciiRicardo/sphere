import { useEffect, useId, useRef } from "react";
import { voiceMouth } from "../voice";
import { lookFor, type Look } from "./characters";

export type AvatarState = "idle" | "listening" | "thinking" | "talking";

const INK = "rgba(12, 14, 22, 0.82)";
const L = { x: 72, y: 94 };
const R = { x: 128, y: 94 };

// One agent on the ball. The props say who and in what state; the mouth,
// blinks and glances move every frame without re-rendering, reading the
// voice level for the mouth while the agent is talking.
export function Avatar({ seatId, color, state }: { seatId: string; color: string; state: AvatarState }) {
  const id = useId().replace(/:/g, "");
  const look = lookFor(seatId);
  const root = useRef<SVGSVGElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const svg = root.current;
    if (!svg) return;
    const mouth = svg.querySelector<SVGEllipseElement>("[data-part=mouth]");
    const eyes = [...svg.querySelectorAll<SVGGElement>("[data-part=eye]")];
    const pupils = svg.querySelector<SVGGElement>("[data-part=pupils]");
    let frame = 0;
    let nextBlink = performance.now() + 2000 + Math.random() * 3000;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const s = stateRef.current;
      const m = voiceMouth();
      if (mouth) {
        const open = s === "talking" ? m.open : 0;
        // Bright sounds ("ee") stretch the mouth wide; dark ones ("oo") keep it round.
        const width = 9 + open * 4 + m.wide * 8;
        mouth.setAttribute("ry", String(2.5 + open * 14));
        mouth.setAttribute("rx", String(s === "talking" ? width : 12));
      }
      let blink = 1;
      if (now > nextBlink) {
        const t = now - nextBlink;
        if (t < 140) blink = 0.12;
        else nextBlink = now + 2500 + Math.random() * 3500;
      }
      for (const e of eyes) e.style.transform = `scaleY(${blink})`;
      if (pupils) {
        const [dx, dy] =
          s === "thinking"
            ? [4, -5]
            : s === "listening"
              ? [0, 0]
              : [Math.sin(now / 1700) * 2.5, Math.sin(now / 2300) * 1.2];
        pupils.setAttribute("transform", `translate(${dx.toFixed(2)} ${dy.toFixed(2)})`);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <svg ref={root} className="avatar" viewBox="0 0 200 200" data-seat={seatId} data-state={state} role="img" aria-label={`${seatId} is ${state}`}>
      <defs>
        <radialGradient id={`${id}-shine`} cx="35%" cy="28%" r="60%">
          <stop offset="0%" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-shade`} cx="50%" cy="45%" r="55%">
          <stop offset="70%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.35" />
        </radialGradient>
      </defs>
      <circle cx="100" cy="100" r="94" fill={color} />
      <circle cx="100" cy="100" r="94" fill={`url(#${id}-shade)`} />
      <Brows look={look} state={state} />
      <Eyes look={look} color={color} state={state} />
      <Mouth state={state} />
      <FeatureMark look={look} />
      <circle cx="100" cy="100" r="94" fill={`url(#${id}-shine)`} pointerEvents="none" />
    </svg>
  );
}

function Eyes({ look, color, state }: { look: Look; color: string; state: AvatarState }) {
  const grow = state === "listening" ? 1.15 : 1;
  const white = (x: number, y: number) => {
    switch (look.eyes) {
      case "almond":
        return <ellipse cx={x} cy={y} rx={15 * grow} ry={10 * grow} fill="#fff" />;
      case "wide":
        return <circle cx={x} cy={y} r={16 * grow} fill="#fff" />;
      case "oval":
        return <ellipse cx={x} cy={y} rx={11 * grow} ry={14 * grow} fill="#fff" />;
      case "sleepy":
        return (
          <>
            <ellipse cx={x} cy={y} rx={14 * grow} ry={11 * grow} fill="#fff" />
            {state !== "listening" && <path d={`M${x - 15} ${y} A15 11 0 0 1 ${x + 15} ${y} Z`} fill={color} />}
          </>
        );
      default:
        return <circle cx={x} cy={y} r={13 * grow} fill="#fff" />;
    }
  };
  const pupil = look.eyes === "wide" ? 7 : 6;
  return (
    <g>
      <g data-part="eye" style={{ transformBox: "fill-box", transformOrigin: "center" }}>
        {white(L.x, L.y)}
      </g>
      <g data-part="eye" style={{ transformBox: "fill-box", transformOrigin: "center" }}>
        {white(R.x, R.y)}
      </g>
      <g data-part="pupils">
        {[L, R].map((p) => (
          <g key={p.x}>
            <circle cx={p.x} cy={p.y + (look.eyes === "sleepy" ? 3 : 1)} r={pupil * grow} fill={INK} />
            <circle cx={p.x + 2.5} cy={p.y - 2} r="2" fill="#fff" />
            {look.eyes === "spark" && <path d={`M${p.x - 3} ${p.y + 4}l1 -2l2 -1l-2 -1l-1 -2l-1 2l-2 1l2 1z`} fill="#fff" />}
          </g>
        ))}
      </g>
    </g>
  );
}

function Brows({ look, state }: { look: Look; state: AvatarState }) {
  if (look.brows === "none") return null;
  const lift = state === "thinking" ? -5 : state === "listening" ? -3 : 0;
  const y = 72 + lift;
  const brow = (x: number, side: -1 | 1) => {
    if (look.brows === "arched") return <path d={`M${x - 13} ${y + 3} Q${x} ${y - 7} ${x + 13} ${y + 3}`} />;
    if (look.brows === "angled") return <path d={`M${x - 12} ${y + (side < 0 ? -3 : 4)} L${x + 12} ${y + (side < 0 ? 4 : -3)}`} />;
    return <path d={`M${x - 12} ${y} L${x + 12} ${y}`} />;
  };
  return (
    <g stroke={INK} strokeWidth="4.5" strokeLinecap="round" fill="none">
      {brow(L.x, -1)}
      {brow(R.x, 1)}
    </g>
  );
}

function Mouth({ state }: { state: AvatarState }) {
  // Talking: the ellipse follows the voice. Otherwise a still expression,
  // with the ellipse kept (closed) so the frame loop always has it.
  return (
    <g>
      <ellipse data-part="mouth" cx="100" cy="138" rx="12" ry="2.5" fill={INK} opacity={state === "talking" ? 1 : 0} />
      {state === "idle" && <path d="M84 132 Q100 146 116 132" stroke={INK} strokeWidth="4.5" strokeLinecap="round" fill="none" />}
      {state === "listening" && <ellipse cx="100" cy="137" rx="6" ry="5" fill={INK} />}
      {state === "thinking" && <path d="M90 138 L110 135" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />}
    </g>
  );
}

function FeatureMark({ look }: { look: Look }) {
  switch (look.feature) {
    case "spark":
      return <path d="M100 38 l4 10 l10 4 l-10 4 l-4 10 l-4 -10 l-10 -4 l10 -4 z" fill="#fff" opacity="0.9" />;
    case "glasses":
      return (
        <g stroke={INK} strokeWidth="3.5" fill="none">
          <circle cx={L.x} cy={L.y} r="20" />
          <circle cx={R.x} cy={R.y} r="20" />
          <path d={`M${L.x + 20} ${L.y - 2} Q100 ${L.y - 8} ${R.x - 20} ${R.y - 2}`} />
        </g>
      );
    case "antenna":
      return (
        <g>
          <path d="M100 30 L100 50" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />
          <circle cx="100" cy="27" r="6" fill="#fff" />
        </g>
      );
    case "bolt":
      return <path d="M146 112 l-9 16 h8 l-5 14 l13 -19 h-8 l5 -11 z" fill="#fff" opacity="0.9" />;
    case "freckles":
      return (
        <g fill={INK} opacity="0.45">
          {[
            [54, 118],
            [61, 124],
            [52, 127],
            [146, 118],
            [139, 124],
            [148, 127],
          ].map(([x, y]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r="2.2" />
          ))}
        </g>
      );
    case "stars":
      return (
        <g fill="#fff" opacity="0.9">
          <path d="M58 52 l2.5 6 l6 2.5 l-6 2.5 l-2.5 6 l-2.5 -6 l-6 -2.5 l6 -2.5 z" />
          <path d="M144 46 l2 4.5 l4.5 2 l-4.5 2 l-2 4.5 l-2 -4.5 l-4.5 -2 l4.5 -2 z" />
        </g>
      );
    default:
      return null;
  }
}
