import { useRef } from "react";
import { useStore } from "../store.ts";
import { cx } from "./ui.tsx";

/** One period of a gentle swell, repeated: the wave layers slide by one period and loop without a seam. */
function swell(y: number, amp: number, width = 400, period = 80): string {
  let d = `M0 ${y}`;
  for (let x = 0; x < width; x += period) d += ` Q${x + period / 4} ${y - amp} ${x + period / 2} ${y} T${x + period} ${y}`;
  return d;
}

const BACK = swell(62, 2.4);
const MID = swell(70, 3);
const FRONT = swell(78, 3.6);
const FILL = `${FRONT} V120 H0 Z`;

/**
 * A small boat on a calm sea. Pure SVG and CSS transforms, so it costs the page nothing to keep;
 * eco mode and reduced motion keep it still. Sail number 137, for the fine-structure constant.
 * Three taps on the boat (or "antigravity" in the command palette) lift it off the water.
 */
export function Sea({ className, label = "A small boat on a calm sea" }: { className?: string; label?: string }) {
  const lift = useStore((s) => s.lift);
  const taps = useRef<number[]>([]);
  const tap = () => {
    const now = Date.now();
    taps.current = [...taps.current.filter((t) => now - t < 900), now];
    if (taps.current.length >= 3) {
      taps.current = [];
      useStore.getState().setLift(!useStore.getState().lift);
    }
  };
  return (
    <svg viewBox="0 0 320 112" className={cx("sea block w-full overflow-visible", lift && "up", className)} role="img" aria-label={label}>
      <defs>
        <linearGradient id="sea-depth" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity=".16" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
        <mask id="sea-moon">
          <rect x="240" y="0" width="50" height="50" fill="#fff" />
          <circle cx="266" cy="21" r="7.6" fill="#000" />
        </mask>
        <clipPath id="sea-frame">
          <rect x="0" y="0" width="320" height="112" rx="10" />
        </clipPath>
      </defs>
      <g clipPath="url(#sea-frame)">
        <circle cx="262" cy="24" r="9" fill="var(--accent)" fillOpacity=".55" mask="url(#sea-moon)" />
        <circle className="sea-star" cx="48" cy="20" r="1" fill="var(--faint)" />
        <circle className="sea-star" cx="88" cy="34" r=".8" fill="var(--faint)" style={{ animationDelay: "1.2s" }} />
        <circle className="sea-star" cx="206" cy="14" r=".9" fill="var(--faint)" style={{ animationDelay: "2.1s" }} />
        <path
          className="sea-wave"
          d={BACK}
          fill="none"
          stroke="var(--accent)"
          strokeOpacity=".22"
          strokeWidth="1.1"
          style={{ ["--d" as string]: "22s" }}
        />
        <path
          className="sea-wave"
          d={MID}
          fill="none"
          stroke="var(--accent)"
          strokeOpacity=".38"
          strokeWidth="1.2"
          style={{ ["--d" as string]: "15s" }}
        />
      </g>
      {/* the boat sits between the middle and front swell, so the front water passes in front of its hull */}
      <g className="sea-lift">
        <g className="sea-boat" onClick={tap} style={{ cursor: "default" }}>
          <path d="M146 73 L192 73 L186 80 L152 80 Z" fill="var(--fg)" fillOpacity=".86" />
          <path d="M168 72 V36" stroke="var(--fg)" strokeOpacity=".8" strokeWidth="1.3" strokeLinecap="round" />
          <path d="M170 38 L170 70 L190 70 Z" fill="var(--accent)" fillOpacity=".9" />
          <path d="M166 42 L166 70 L151 70 Z" fill="var(--fg)" fillOpacity=".55" />
          <text
            x="176.5"
            y="64"
            fontSize="5.4"
            fontWeight="700"
            fill="var(--surface)"
            textAnchor="middle"
            style={{ letterSpacing: ".02em" }}
          >
            137
          </text>
          <path d="M168 36 L175 38.5 L168 41" fill="var(--accent)" fillOpacity=".7" />
        </g>
        <text className="sea-tag" x="169" y="26" fontSize="7" fill="var(--faint)" textAnchor="middle">
          import antigravity
        </text>
      </g>
      <g clipPath="url(#sea-frame)">
        <path className="sea-wave" d={FILL} fill="url(#sea-depth)" style={{ ["--d" as string]: "11s" }} />
        <path
          className="sea-wave"
          d={FRONT}
          fill="none"
          stroke="var(--accent)"
          strokeOpacity=".7"
          strokeWidth="1.4"
          style={{ ["--d" as string]: "11s" }}
        />
        <path d="M120 88 h18 M206 94 h12 M64 100 h10" stroke="var(--accent)" strokeOpacity=".22" strokeWidth="1" strokeLinecap="round" />
      </g>
    </svg>
  );
}
