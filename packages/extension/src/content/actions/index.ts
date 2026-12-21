/** Page actions, one module per kind; the content router dispatches to these. */
export { click, clickAt } from "./click.ts";
export { press } from "./keyboard.ts";
export { drag, focus, hover, locate, whatIs } from "./pointer.ts";
export { scroll } from "./scroll.ts";
export { select } from "./select.ts";
export { type, typeFocus } from "./type.ts";
export { upload } from "./upload.ts";
