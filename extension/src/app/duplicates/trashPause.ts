// The developer's switch that pauses trashing for everyone: site/status.json on Photo Cleaner's website, read by
// the trash queue before it sends anything to Google (docs/pause-switch.md). Should Google change something that
// would make trashing unsafe, flipping it stops every installation within minutes, before an update can reach them.
//
// Only trashing and restoring pause; reading the library does not. The file fails open: when it can't be fetched or
// read, trashing carries on (a blocked website must not stop everyone), with a console warning. Nothing but the
// request itself is sent: no identifier, cookie or account detail (GitHub sees the computer's IP address).

import { CHANGES_CHANNEL } from '../shared/constants';

export const STATUS_URL = 'https://photocleaner.org/status.json';
/** How long one reading of the file counts, in each page that reads it. */
export const STATUS_CACHE_MS = 3 * 60_000;
/** A website that doesn't answer in this time counts as unreachable. */
const STATUS_TIMEOUT_MS = 10_000;
/** A longer message is cut short: the banner is one line or two. */
const MAX_MESSAGE_CHARS = 400;
const VERSION = /^\d+(\.\d+){0,3}$/;

/** Said when the file gives no message of its own. */
export const DEFAULT_PAUSE_MESSAGE = 'Photo Cleaner is checking a change in Google Photos.';

/** The banner line while trashing is paused, around the file's [message]. */
export function pausedText(message: string): string {
  const said = message.trim() === '' ? DEFAULT_PAUSE_MESSAGE : message.trim();
  return `Trashing is paused for now. ${/[.!?]$/.test(said) ? said : `${said}.`} ` +
    'Nothing in your library was changed; approved photos wait here and go to the trash once it resumes.';
}

/** The file's contents could not be used. */
export class MalformedStatus extends Error {}

/** -1, 0 or 1 as [a] is below, equal to or above [b] ("0.6.16.1" < "0.6.17"; missing parts count as 0). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/**
 * Whether the file's [status] pauses trashing for this [version]: the banner text, or null. Throws [MalformedStatus]
 * when it isn't an object with a true or false `pauseTrashing`. Once that says pause, it pauses: a missing or unusable
 * `message` gives the default words, and an unusable `pauseVersionsBelow` pauses every version (a warning says so).
 */
export function pauseFrom(status: unknown, version: string): string | null {
  if (typeof status !== 'object' || status === null || Array.isArray(status)) throw new MalformedStatus('not an object');
  const { pauseTrashing, message, pauseVersionsBelow } = status as Record<string, unknown>;
  if (typeof pauseTrashing !== 'boolean') throw new MalformedStatus('pauseTrashing is not true or false');
  if (!pauseTrashing) return null;
  if (pauseVersionsBelow !== undefined && pauseVersionsBelow !== null) {
    if (typeof pauseVersionsBelow !== 'string' || !VERSION.test(pauseVersionsBelow)) {
      console.warn('Photo Cleaner: the status file’s pauseVersionsBelow is not a version, so every version pauses');
    } else if (VERSION.test(version) && compareVersions(version, pauseVersionsBelow) >= 0) {
      return null;
    }
    // A version of our own that can't be compared (never in a real build) pauses, to be safe.
  }
  return pausedText(typeof message === 'string' ? message.slice(0, MAX_MESSAGE_CHARS) : '');
}

export interface TrashPauseDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  /** This extension's version (shared/version.ts). */
  version: string;
  /**
   * Shares a change in what the file says with every open Photo Cleaner page, so the review tab's banner follows the
   * background page's queue without waiting for its own reading to expire; null in tests that don't need it.
   */
  channel: PauseChannel | null;
}

/** What of a BroadcastChannel the switch uses. */
export type PauseChannel = Pick<BroadcastChannel, 'postMessage' | 'addEventListener'>;

interface Reading {
  reason: string | null;
  atMs: number;
}

/** A change in the pause, as shared over [CHANGES_CHANNEL]. */
interface PauseMessage {
  kind: 'trash-pause';
  reason: string | null;
  atMs: number;
}

const isPauseMessage = (data: unknown): data is PauseMessage => {
  const m = data as Partial<PauseMessage> | null;
  return typeof m === 'object' && m !== null && m.kind === 'trash-pause' && (m.reason === null || typeof m.reason === 'string') && typeof m.atMs === 'number';
};

export class TrashPause {
  private reading: Reading | null = null;
  private pending: Promise<string | null> | null = null;

  constructor(private readonly deps: TrashPauseDeps) {
    deps.channel?.addEventListener('message', (event: MessageEvent<unknown>) => {
      // Another page read the file more recently: its reading counts here too.
      if (isPauseMessage(event.data) && (this.reading === null || event.data.atMs > this.reading.atMs)) {
        this.reading = { reason: event.data.reason, atMs: event.data.atMs };
      }
    });
  }

  /** Why trashing and restoring wait for everyone (the banner text), or null. Never throws: it fails open. */
  async reason(): Promise<string | null> {
    const now = this.deps.now();
    if (this.reading !== null && now - this.reading.atMs < STATUS_CACHE_MS && now >= this.reading.atMs) return this.reading.reason;
    this.pending ??= this.read().finally(() => (this.pending = null));
    return this.pending;
  }

  private async read(): Promise<string | null> {
    const before = this.reading?.reason ?? null;
    let reason: string | null;
    try {
      reason = pauseFrom(await this.fetchStatus(), this.deps.version);
    } catch (error) {
      console.warn('Photo Cleaner: the pause switch could not be read, so trashing carries on', error);
      reason = null;
    }
    const atMs = this.deps.now();
    this.reading = { reason, atMs };
    if (reason !== before) this.deps.channel?.postMessage({ kind: 'trash-pause', reason, atMs } satisfies PauseMessage);
    return reason;
  }

  private async fetchStatus(): Promise<unknown> {
    // A query string that changes every minute skips GitHub Pages' ten-minute cache; it says nothing about who asks.
    const url = `${STATUS_URL}?minute=${Math.floor(this.deps.now() / 60_000)}`;
    const response = await this.deps.fetch(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return JSON.parse(await response.text()) as unknown;
  }
}

/** The page's own switch, made when first asked: one reading per page, shared with the others. */
let shared: TrashPause | null = null;
export function sharedTrashPause(version: string): TrashPause {
  shared ??= new TrashPause({
    fetch: (url, init) => fetch(url, init),
    now: Date.now,
    version,
    channel: typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANGES_CHANNEL),
  });
  return shared;
}
