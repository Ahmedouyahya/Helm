import {
  AppWindow,
  ArrowLeftRight,
  BookOpen,
  Bug,
  Camera,
  CheckCheck,
  Clipboard,
  Code2,
  Cookie,
  Database,
  Download,
  FileText,
  Gauge,
  Globe,
  History,
  Hourglass,
  Keyboard,
  Layers,
  ListChecks,
  type LucideIcon,
  MessageSquare,
  MousePointer2,
  MousePointerClick,
  Move,
  MoveVertical,
  Network,
  Save,
  ScanLine,
  Search,
  ShieldCheck,
  Smartphone,
  SquareTerminal,
  Upload,
  Wand2,
} from "lucide-react";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(" ");
}

// ───────── tooltip ─────────

export function Tip({ label, children, side = "bottom" }: { label: string; children: ReactNode; side?: "top" | "bottom" }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = () => {
    timer.current = setTimeout(() => {
      const r = ref.current?.getBoundingClientRect();
      if (r) setPos({ x: r.left + r.width / 2, y: side === "bottom" ? r.bottom + 6 : r.top - 6 });
    }, 380);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setPos(null);
  };
  return (
    <span ref={ref} className="inline-flex" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {pos && createPortal(<TipBubble x={pos.x} y={pos.y} side={side} label={label} />, document.body)}
    </span>
  );
}

function TipBubble({ x, y, side, label }: { x: number; y: number; side: "top" | "bottom"; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(x);
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 0;
    setLeft(Math.min(Math.max(x - w / 2, 6), innerWidth - w - 6));
  }, [x]);
  return (
    <div
      ref={ref}
      role="tooltip"
      className="pointer-events-none fixed z-[100] whitespace-nowrap rounded-md border hairline bg-raised px-2 py-1 text-[11px] font-medium text-fg shadow-soft"
      style={{ left, top: side === "bottom" ? y : undefined, bottom: side === "top" ? innerHeight - y : undefined }}
    >
      {label}
    </div>
  );
}

// ───────── buttons ─────────

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: "primary" | "ghost" | "danger" | "warn" | "subtle";
  size?: "sm" | "md";
};

export function Button({ tone = "ghost", size = "md", className, children, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-semibold transition-[background,color,transform] duration-150 ease-out active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45",
        size === "sm" ? "h-7 px-2.5 text-[12px]" : "h-8 px-3 text-[13px]",
        tone === "primary" && "accent-grad text-[#04211f] hover:opacity-90",
        tone === "ghost" && "border hairline bg-surface text-fg hover-bg",
        tone === "subtle" && "text-muted hover-bg hover:text-fg",
        tone === "danger" && "bg-bad/12 text-bad hover:bg-bad/22",
        tone === "warn" && "bg-warn/14 text-warn hover:bg-warn/24",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className,
  active,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        {...rest}
        className={cx(
          "grid size-8 place-items-center rounded-lg text-muted transition-colors duration-150 hover-bg hover:text-fg active:scale-95",
          active && "bg-[var(--press)] text-fg",
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative h-[20px] w-[34px] shrink-0 rounded-full transition-colors duration-200 disabled:opacity-40",
        checked ? "accent-grad" : "bg-[var(--line)]",
      )}
    >
      <span
        className={cx(
          "absolute left-0 top-[2px] size-4 rounded-full bg-white shadow transition-transform duration-200 ease-out-soft",
          checked ? "translate-x-[14px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border hairline bg-raised px-1 py-px font-mono text-[11px] text-muted">{children}</kbd>;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("spin size-3.5", className)} aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".2" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// ───────── brand ─────────

/** The Helm wheel (same geometry as the toolbar icon, scripts/gen-icons.mjs), in the accent colour. */
export function Mark({ size = 20, spin = false }: { size?: number; spin?: boolean }) {
  const spokes = Array.from({ length: 8 }, (_, i) => (i / 8) * Math.PI * 2 - Math.PI / 2);
  const at = 13.4;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className={spin ? "[animation:spin_14s_linear_infinite]" : undefined}>
      <g stroke="var(--accent, #5EEAD4)" strokeLinecap="round" fill="none">
        <circle cx="16" cy="16" r="7.4" strokeWidth="2.3" />
        {spokes.map((a) => (
          <line key={a} x1="16" y1="16" x2={16 + Math.cos(a) * at} y2={16 + Math.sin(a) * at} strokeWidth="1.5" />
        ))}
      </g>
      <g fill="var(--accent, #5EEAD4)">
        {spokes.map((a) => (
          <circle key={a} cx={16 + Math.cos(a) * at} cy={16 + Math.sin(a) * at} r="1.75" />
        ))}
        <circle cx="16" cy="16" r="2.9" />
      </g>
    </svg>
  );
}

export function Favicon({ url, className }: { url?: string; className?: string }) {
  const [broken, setBroken] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the favicon url changes
  useEffect(() => setBroken(false), [url]);
  if (!url || broken || url.startsWith("chrome://")) return <Globe className={cx("size-3.5 shrink-0 text-faint", className)} aria-hidden />;
  return <img src={url} alt="" className={cx("size-3.5 shrink-0 rounded-[3px]", className)} onError={() => setBroken(true)} />;
}

// ───────── tool icons ─────────

const ICONS: [RegExp, LucideIcon][] = [
  [/tab_claim/, ShieldCheck],
  [/tab|window/, AppWindow],
  [/navigate|history$/, Globe],
  [/snapshot|diff|frames/, ScanLine],
  [/find/, Search],
  [/read|extract|inspect/, BookOpen],
  [/click/, MousePointerClick],
  [/type|press/, Keyboard],
  [/scroll/, MoveVertical],
  [/hover|focus/, MousePointer2],
  [/select/, ListChecks],
  [/drag/, Move],
  [/upload/, Upload],
  [/download/, Download],
  [/screenshot/, Camera],
  [/pdf/, FileText],
  [/console/, SquareTerminal],
  [/eval|inject|cdp/, Code2],
  [/cookies/, Cookie],
  [/storage/, Database],
  [/checkpoint/, Save],
  [/network|intercept/, Network],
  [/throttle/, Gauge],
  [/emulate/, Smartphone],
  [/dialogs/, MessageSquare],
  [/wait_for/, Hourglass],
  [/expect/, CheckCheck],
  [/batch/, Layers],
  [/deep_mode/, Bug],
  [/clipboard/, Clipboard],
  [/search_history/, History],
  [/move/, ArrowLeftRight],
];

export function toolIcon(tool: string): LucideIcon {
  for (const [re, icon] of ICONS) if (re.test(tool)) return icon;
  return Wand2;
}

export function shortTool(tool: string): string {
  return tool.replace(/^browser_/, "");
}

/** A duration as "224 ms", "4.5 s" or "2m 5s", isolated left to right so a right-to-left panel keeps the number first. */
export function fmtMs(ms?: number): string {
  if (ms === undefined) return "";
  const ltr = (s: string) => `\u2066${s}\u2069`;
  if (ms < 1000) return ltr(`${ms} ms`);
  if (ms < 60_000) return ltr(`${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
  return ltr(`${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);
}

export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host || url;
  } catch {
    return url;
  }
}

export function useNow(active: boolean, every = 250): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [active, every]);
  return now;
}

export function SectionTitle({ title, right, className }: { title: string; right?: React.ReactNode; className?: string }) {
  return (
    <div className={cx("mb-1.5 flex h-7 items-center justify-between", className)}>
      <span className="text-[11px] font-medium text-muted">{title}</span>
      {right}
    </div>
  );
}
