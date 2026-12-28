/**
 * How long the background page stays open once it has nothing to run, before it asks to be closed.
 * A new page loads the AI model again (10 to 20 seconds) and, in Firefox, leaves graphics memory behind
 * that is only given back when the browser restarts (measured 2026-12-27: about 0.2 GB a page). Someone
 * who pauses and resumes, or starts a scan after an analysis, thus reuses the page and its loaded model.
 * The cost is the model's memory (about 1.9 GB) for these minutes after the last job. The page keeps the
 * time itself: the service worker may be stopped by then, and could not be trusted to close it.
 */
export const IDLE_GRACE_MS = 10 * 60_000;
