/**
 * The file chooser a page opens. Browsers show one only after a real click, and a native window is no use
 * to an agent anyway, so while the agent acts Helm keeps it closed and remembers the field it was for:
 * browser_upload attaches files there, and a click that opened it can say so.
 *
 * The page's own click on a file field is an ordinary event, seen here before anything else. A field that
 * was never put on the page sends its events nowhere; the hook in the page's world takes care of those
 * (background/services/page-hooks.ts).
 */

/** How long after an agent action started a chooser is still the action's. */
const ARMED_MS = 10_000;
/** This soon after, it is the agent's even if the user clicked the page just now (trusted clicks look the same). */
const SURE_MS = 3_000;

let armedAt = 0;
let asked: HTMLInputElement | undefined;

export const isFileInput = (n: unknown): n is HTMLInputElement => n instanceof HTMLInputElement && n.type === "file";

function onClick(e: Event): void {
  const field = e.composedPath()[0];
  if (!isFileInput(field)) return;
  const age = Date.now() - armedAt;
  if (age > ARMED_MS || (age > SURE_MS && navigator.userActivation?.isActive)) return;
  e.preventDefault();
  asked = field;
}

/** An agent action is starting. */
export function armChooser(): void {
  armedAt = Date.now();
  asked = undefined;
  addEventListener("click", onClick, true);
}

/** The field a chooser was asked for since the action started; asking again returns nothing. */
export function takeChooser(): HTMLInputElement | undefined {
  const field = asked;
  asked = undefined;
  return field;
}
