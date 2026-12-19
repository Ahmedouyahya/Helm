import { HelmError } from "@helm/shared/errors";

/**
 * Lets the worker stop long page-side work (human-paced typing and clicking) mid-way. Each abort
 * starts a new generation; a loop that began in an older generation stops at its next step.
 */
let generation = 0;

export function abortPageWork(): void {
  generation++;
}

/** A checkpoint for a paced loop: call it between steps; it throws once the worker aborted. */
export function abortCheck(): () => void {
  const started = generation;
  return () => {
    if (generation !== started) throw new HelmError("PAUSED", "Stopped by the user.");
  };
}
