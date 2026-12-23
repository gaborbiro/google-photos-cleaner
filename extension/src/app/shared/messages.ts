import { isReadOp, isWriteOp, type PageOp } from '../../shared/protocol';
import type { UsageEnvelope } from './usageSender';

// Messages from the surfaces (popup, panel, review tab) and the background page to the
// service worker. The service worker starts and stops the background page and talks to
// the Photos tabs; job state itself goes through the job store.

export type AppRequest =
  | { kind: 'app-usage-event'; input: UsageEnvelope }
  | { kind: 'app-usage-consent'; answer: 'yes' | 'no' }
  /** Which Google account a Photos tab is signed in to: the panel's tab [tabId], or else the best Photos tab. */
  | { kind: 'app-account'; tabId?: number }
  /** A job was started or resumed: make sure the background page is running. */
  | { kind: 'app-wake-engine' }
  /** The background page has nothing left to run and may be closed. */
  | { kind: 'app-engine-idle' }
  /**
   * From the background page's guard (engine/guard.ts): an error nobody caught there, as it was
   * thrown (the service worker scrubs it before keeping it). [started]: whether the page had got going.
   */
  | { kind: 'app-engine-error'; started: boolean; message: string; stack: string | null }
  /** The background page stopped responding: close it and start a new one, which carries on from the saved positions. */
  | { kind: 'app-restart-engine' }
  /** Gentle mode: has the keyboard or mouse been used in the last minute? Answers 'active', 'idle' or 'locked'. */
  | { kind: 'app-idle-state' }
  /** From the background page: keep the computer from going to sleep by itself while its work gets on, or no longer. */
  | { kind: 'app-keep-awake'; on: boolean }
  /**
   * One operation in a Photos tab signed in to [account]: a read for a scan or a preview, or a trash
   * request (only from the trash queue, which checks every photo again first).
   */
  | { kind: 'app-run-op'; account: string; op: PageOp; params: Record<string, unknown> }
  /**
   * Open the review tab for [account] on [tab], or bring the open one forward and switch it there.
   * [tab] null: the tab last open there; an open review tab for the account is only brought forward.
   */
  | { kind: 'app-open-review'; account: string | null; tab: ReviewTab | null }
  /**
   * The best Photos tab, or a new one opened behind the page asking (a popup closes as another tab
   * comes forward, and must stay to open the tab's panel); answers `{ tabId }`. See [photosTabOf].
   */
  | { kind: 'app-open-photos' }
  /** Bring Photos tab [tabId] forward: the popup has just opened its panel (see [panelOptions]). */
  | { kind: 'app-show-panel'; tabId: number }
  /** A Google Photos page has loaded (from its content script): jobs waiting for it may carry on. */
  | { kind: 'app-photos-ready' }
  /** Erase everything Photo Cleaner saved on this computer; answers `{ ok: true }` or `{ error }`. */
  | { kind: 'app-erase-all' }
  /** Erase what the AI worked out from the photos and the library scan, keeping the user's choices (shared/erase.ts); answers as app-erase-all. */
  | { kind: 'app-erase-ai' };

export type ReviewTab = 'scan' | 'duplicates' | 'categories' | 'search' | 'settings';
/** From the service worker's native image menu to the open review page. */
export const SHOW_EMBEDDING_STATS = 'app-show-embedding-stats';

export function isShowEmbeddingStats(value: unknown): value is { kind: typeof SHOW_EMBEDDING_STATS; tabId: number } {
  return typeof value === 'object' && value !== null &&
    (value as { kind?: unknown }).kind === SHOW_EMBEDDING_STATS &&
    Number.isInteger((value as { tabId?: unknown }).tabId);
}

/** The tabs for the work, in order; Settings stands apart from them at the far end. */
export const WORK_TABS: readonly ReviewTab[] = ['scan', 'duplicates', 'categories', 'search'];
export const REVIEW_TABS: readonly ReviewTab[] = [...WORK_TABS, 'settings'];

/**
 * The review tab's address for [account], opening [tab]: `review.html?account=…#duplicates`. Only the
 * part after # differs for the same account, so Chrome switches an open review tab without reloading it.
 * [tab] null: no #, so the page opens on the tab last open there.
 */
export function reviewUrl(page: string, account: string | null, tab: ReviewTab | null): string {
  return `${page}${account ? `?account=${encodeURIComponent(account)}` : ''}${tab ? `#${tab}` : ''}`;
}

const SCANNING_MARK = 'scanning';

/**
 * A page's [address] (without the part after #) with "scanning" added to its query, or taken out of it.
 * While a scan runs, the review tab's icon turns, and Chrome copies each new icon to the bookmarks of the
 * page's exact address: a bookmark of the review tab would flicker. The mark makes the address differ
 * from the bookmark's for the scan's length.
 */
export function markScanning(address: string, scanning: boolean): string {
  const at = address.indexOf('?');
  const path = at < 0 ? address : address.slice(0, at);
  const params = at < 0 ? [] : address.slice(at + 1).split('&').filter((p) => p !== '' && p !== SCANNING_MARK);
  if (scanning) params.push(SCANNING_MARK);
  return params.length === 0 ? path : `${path}?${params.join('&')}`;
}

/** The tab asked for in the review tab's address ("#duplicates"); null when none. */
export function requestedReviewTab(hash: string): ReviewTab | null {
  return REVIEW_TABS.find((t) => `#${t}` === hash) ?? null;
}

export interface AccountAnswer {
  /** null when no signed-in Photos tab answered. */
  account: { fingerprint: string; email: string | null } | null;
  /** Why there's no account, in plain words. */
  problem: string | null;
  /** Whether a Google Photos tab is open; null when unknown (the extension itself did not answer). */
  photosTabOpen: boolean | null;
  /** The Photos tab this answer is about (the popup opens its panel); null when none. */
  tabId: number | null;
  /** True when Photo Cleaner isn't allowed to use photos.google.com (shared/siteAccess.ts): the pages offer to allow it. */
  noSiteAccess?: boolean;
}

/**
 * The panel is Chrome's side panel, one for each Google Photos tab, beside the page rather than on
 * it. Its address names its tab (`panel.html?tab=42`): the panel asks about that tab's account.
 */
export function panelOptions(tabId: number): chrome.sidePanel.PanelOptions {
  return { tabId, path: `panel.html?tab=${tabId}`, enabled: true };
}

/** The panel's tab, from its address (see [panelOptions]). */
export function panelTab(search: string): number {
  const tabId = Number(new URLSearchParams(search).get('tab'));
  if (!Number.isInteger(tabId) || tabId <= 0) throw new Error(`The panel's address names no tab: "${search}"`);
  return tabId;
}

const EXTENSION_SILENT = 'The extension did not answer. Try again; if it keeps happening, reload the extension.';

/**
 * The background's reply to `app-account` as an answer. A failed request comes back as `{ error }`
 * (and nothing at all if nobody answered): then there's no account, and the error says why.
 */
export function accountAnswer(reply: unknown): AccountAnswer {
  if (typeof reply === 'object' && reply !== null && 'account' in reply && 'problem' in reply) return reply as AccountAnswer;
  const error = typeof reply === 'object' && reply !== null ? (reply as { error?: unknown }).error : undefined;
  return { account: null, problem: typeof error === 'string' ? error : EXTENSION_SILENT, photosTabOpen: null, tabId: null };
}

/** The Photos tab in the background's reply to `app-open-photos`; a failed request (`{ error }`, or no answer) throws, saying why. */
export function photosTabOf(reply: unknown): number {
  if (typeof reply === 'object' && reply !== null && typeof (reply as { tabId?: unknown }).tabId === 'number') return (reply as { tabId: number }).tabId;
  const error = typeof reply === 'object' && reply !== null ? (reply as { error?: unknown }).error : undefined;
  throw new Error(typeof error === 'string' ? error : EXTENSION_SILENT);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Whether [value] is a message to the service worker: its kind, and the fields that kind needs, each of the right type. */
export function isAppRequest(value: unknown): value is AppRequest {
  if (!isRecord(value)) return false;
  const m = value;
  switch (m.kind) {
    case 'app-usage-event':
      return isRecord(m.input);
    case 'app-usage-consent':
      return m.answer === 'yes' || m.answer === 'no';
    case 'app-account':
      return m.tabId === undefined || Number.isInteger(m.tabId);
    case 'app-wake-engine':
    case 'app-engine-idle':
    case 'app-restart-engine':
    case 'app-idle-state':
    case 'app-open-photos':
    case 'app-photos-ready':
    case 'app-erase-all':
    case 'app-erase-ai':
      return true;
    case 'app-keep-awake':
      return typeof m.on === 'boolean';
    case 'app-engine-error':
      return typeof m.started === 'boolean' && typeof m.message === 'string' && (m.stack === null || typeof m.stack === 'string');
    case 'app-run-op':
      return typeof m.account === 'string' && (isReadOp(m.op) || isWriteOp(m.op)) && isRecord(m.params);
    case 'app-open-review':
      return (m.account === null || typeof m.account === 'string') && (m.tab === null || (REVIEW_TABS as readonly unknown[]).includes(m.tab));
    case 'app-show-panel':
      return Number.isInteger(m.tabId);
    default:
      return false;
  }
}

/**
 * Whether [value] claims to be a message to the service worker (its kind starts "app-") without being
 * one [isAppRequest] accepts: a sender out of step with the service worker, which is logged, not ignored.
 * The service worker's own message to the review tab ([SHOW_EMBEDDING_STATS]) is not one.
 */
export function isMalformedAppRequest(value: unknown): boolean {
  return isRecord(value) && typeof value.kind === 'string' && value.kind.startsWith('app-') &&
    value.kind !== SHOW_EMBEDDING_STATS && !isAppRequest(value);
}
