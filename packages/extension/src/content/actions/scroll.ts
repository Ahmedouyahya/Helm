import { locateTarget } from "../await.ts";
import { describe, resolve, type TargetArgs, targetOf } from "../dom.ts";
import { type ActionResult, scrolling } from "../input.ts";
import { overlay, scrollSettled } from "../overlay.ts";
import { waitIdle } from "../wait.ts";

/** The element that actually scrolls the page (app shells often scroll an inner container). */
export function scrollTarget(): Element | Window {
  const se = document.scrollingElement ?? document.documentElement;
  // a modal or app shell may lock the page (overflow hidden) while an inner element scrolls
  const locked = [document.documentElement, document.body].some((e) => e && getComputedStyle(e).overflowY === "hidden");
  if (se.scrollHeight > innerHeight + 4 && !locked) return window;
  let best: Element | null = null;
  let bestArea = 0;
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    if (el.scrollHeight <= el.clientHeight + 4) continue;
    const st = getComputedStyle(el);
    if (!/(auto|scroll|overlay)/.test(st.overflowY)) continue;
    const r = el.getBoundingClientRect();
    const area =
      Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    if (area > bestArea) {
      best = el;
      bestArea = area;
    }
  }
  return best ?? window;
}

export async function scroll(
  a: Omit<TargetArgs, "ref"> & {
    direction?: "up" | "down" | "left" | "right";
    amount?: number;
    to?: "top" | "bottom";
    ref?: string;
    container?: string;
  },
): Promise<ActionResult> {
  // demo mode scrolls at a pace the viewer can follow; fast mode jumps
  const behavior = (overlay.demo ? "smooth" : "instant") as ScrollBehavior;
  if ((a.ref || a.selector || a.label) && !a.direction && !a.to) {
    const { el } = await locateTarget(a);
    scrolling(el, () => el.scrollIntoView({ block: "center", inline: "nearest", behavior }));
    if (overlay.demo) await scrollSettled(() => el.getBoundingClientRect().top);
    await overlay.point(el, "Scroll");
    await waitIdle(200, 1500);
    return { summary: `Scrolled ${describe(el)} into view`, target: targetOf(el) };
  }
  const target: Element | Window = a.container ? resolve({ ref: a.container }).el : scrollTarget();
  const isWin = target === window;
  const box = isWin ? null : (target as Element);
  const viewportH = isWin ? innerHeight : (target as Element).clientHeight;
  if (a.to) {
    scrolling(box, () => target.scrollTo({ top: a.to === "top" ? 0 : 1e9, behavior }));
  } else {
    const dir = a.direction ?? "down";
    const amt = a.amount ?? Math.round(viewportH * 0.85);
    const dx = dir === "left" ? -amt : dir === "right" ? amt : 0;
    const dy = dir === "up" ? -amt : dir === "down" ? amt : 0;
    scrolling(box, () => target.scrollBy({ left: dx, top: dy, behavior }));
  }
  if (overlay.demo) await scrollSettled(() => (isWin ? scrollX + scrollY : (target as Element).scrollLeft + (target as Element).scrollTop));
  await waitIdle(200, 1500);
  const y = isWin ? scrollY : (target as Element).scrollTop;
  const max = isWin
    ? (document.scrollingElement?.scrollHeight ?? 0) - innerHeight
    : (target as Element).scrollHeight - (target as Element).clientHeight;
  return {
    summary: `Scrolled ${a.to ? `to ${a.to}` : (a.direction ?? "down")}${isWin ? "" : ` inside ${describe(target as Element)}`} · now at ${Math.round(y)}/${Math.max(0, Math.round(max))}`,
  };
}
