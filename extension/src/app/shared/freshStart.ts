// A fresh start for the AI after it failed before getting anywhere (2026-12-27). The graphics connection of a background page
// can go bad (seen after the extension was reloaded mid-run: every Resume failed at once with "WebGPU validation failed", and
// only a reload of the extension helped, which gives the page a new connection). So that failure may start a new background
// page by itself, once in a while: a page that fails again straight away still pauses, saying so, instead of looping.

/** After one such fresh start, the next waits this long. */
export const FRESH_START_COOLDOWN_MS = 10 * 60_000;

const KEY = 'photo-cleaner.ai-fresh-start-at';

/** Whether a fresh start may be tried now; if so, it is recorded as taken. A broken store means no (the AI then pauses as before). */
export function takeFreshStart(nowMs: number, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): boolean {
  try {
    const last = Number(storage.getItem(KEY));
    if (Number.isFinite(last) && last > 0 && nowMs - last < FRESH_START_COOLDOWN_MS && nowMs >= last) return false;
    storage.setItem(KEY, String(nowMs));
    return true;
  } catch (error) {
    console.warn('Photo Cleaner: could not check whether the AI had a fresh start lately', error);
    return false;
  }
}
