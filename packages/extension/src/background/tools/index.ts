import { captureTools } from "./capture.ts";
import { extraTools } from "./extras.ts";
import { inputTools } from "./input.ts";
import { jsTools } from "./js.ts";
import { pageTools } from "./page.ts";
import { powerTools } from "./power.ts";
import { tabTools } from "./tabs.ts";
import type { Registry } from "./types.ts";

/** Every catalogue tool's handler. Typed as complete: adding a tool to the catalogue without a spec fails to compile. */
export const REGISTRY: Registry = {
  ...tabTools,
  ...pageTools,
  ...inputTools,
  ...captureTools,
  ...jsTools,
  ...powerTools,
  ...extraTools,
};
