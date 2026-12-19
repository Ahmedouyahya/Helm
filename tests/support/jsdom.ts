/**
 * jsdom has no layout. Give every rendered element a box and honour display:none / hidden, and
 * fill in the few browser APIs content scripts use that jsdom lacks. Call from a jsdom test file
 * before importing content modules.
 */
export function installLayout(): void {
  const rendered = (el: Element) => {
    for (let n: Element | null = el; n; n = n.parentElement ?? (n.getRootNode() as ShadowRoot).host ?? null) {
      if ((n as HTMLElement).hidden || getComputedStyle(n).display === "none") return false;
    }
    return true;
  };
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return rendered(this)
      ? ({ x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, right: 110, bottom: 30, toJSON() {} } as DOMRect)
      : ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() {} } as DOMRect);
  };
  (Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = function (this: Element) {
    return rendered(this);
  };
  Element.prototype.scrollIntoView = () => {};
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g.CSS) g.CSS = { escape: (s: string) => s.replace(/["\\]/g, "\\$&") };
  // jsdom refuses `view: window` from code that is not its own window object; drop it
  const BaseMouse = MouseEvent;
  const BasePointer = (g.PointerEvent as typeof MouseEvent | undefined) ?? MouseEvent;
  g.MouseEvent = class extends BaseMouse {
    constructor(type: string, init: MouseEventInit = {}) {
      const { view: _view, ...rest } = init;
      super(type, rest);
    }
  };
  g.PointerEvent = class extends BasePointer {
    constructor(type: string, init: MouseEventInit = {}) {
      const { view: _view, ...rest } = init;
      super(type, rest);
    }
  };
  if (!Object.getOwnPropertyDescriptor(HTMLElement.prototype, "innerText"))
    Object.defineProperty(HTMLElement.prototype, "innerText", {
      get(this: HTMLElement) {
        return this.textContent ?? "";
      },
      configurable: true,
    });
  if (!g.DragEvent) g.DragEvent = MouseEvent;
  if (!document.elementFromPoint) document.elementFromPoint = () => null;
  if (!g.DataTransfer)
    g.DataTransfer = class {
      items = { add: () => {} };
      files = [];
    };
  // the overlay pointer animation waits on frames; keep it instant in tests
  g.requestAnimationFrame = (fn: FrameRequestCallback) => setTimeout(() => fn(performance.now()), 0);
  g.chrome = { runtime: { sendMessage: async () => undefined, id: "test" } };
}
