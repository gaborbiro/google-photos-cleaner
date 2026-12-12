// The Clutter tab's trashings while Google Photos keeps them (docs/categories-tab.md): "Recently trashed" on the list
// and a category's or tag's "Trashed from here" on its page, behind a history icon, each trashing with Restore while
// it can be. CategoriesModel keeps the trashings and which history is open; these work out what is shown.

import { TRASH_DAYS } from '../shared/constants';
import { count, n } from '../shared/format';
import type { Batch } from './categoriesModel';

const DAY_MS = 86_400_000;

const shortDay = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** When Google Photos empties [b] from its trash: [TRASH_DAYS] after it was trashed. */
export function trashEndsAt(b: Batch): number {
  return b.atMs + TRASH_DAYS * DAY_MS;
}

/** Whether Google Photos still has [b] in its trash at [nowMs], so it can be restored unless it was undone. */
export function inGoogleTrash(b: Batch, nowMs: number): boolean {
  return nowMs < trashEndsAt(b);
}

/** Whether [b] can still be restored: not undone, and still in Google Photos' trash. */
function restorable(b: Batch, nowMs: number): boolean {
  return !b.undone && inGoogleTrash(b, nowMs);
}

/** Every trashing still in Google Photos' trash, newest first: what Recently trashed lists. */
export function recentBatches(batches: readonly Batch[], nowMs: number): Batch[] {
  return batches.filter((b) => inGoogleTrash(b, nowMs)).sort((a, b) => b.atMs - a.atMs || b.decisionId - a.decisionId);
}

/** How many photos trashed from [placeId] can still be restored. */
export function restorableFrom(batches: readonly Batch[], placeId: string, nowMs: number): number {
  return batches.filter((b) => b.place === placeId && restorable(b, nowMs)).reduce((sum, b) => sum + b.photos, 0);
}

export interface BatchView {
  decisionId: number;
  text: string;
  canRestore: boolean;
}

/**
 * Trashings, each with Restore while it can be: "Recently trashed" (every trashing from this tab younger than Google's
 * trash days, newest first) on the list, and a category's or tag's "Trashed from here" on its page. Behind a history
 * icon at the top right, opened with a click: a line of its own on the page was too much (the user, 2026-12-07).
 */
export interface HistoryView {
  id: string;
  title: string;
  countText: string;
  /** On the icon: how many trashings can still be restored; null when none can. */
  badge: string | null;
  /** On hover over the icon: its title and what can be restored. */
  tooltip: string;
  /** Said above the trashings when open. */
  about: string | null;
  open: boolean;
  /** The history icon's class: drawn pressed while open. */
  buttonClassName: string;
  /** Empty while closed. */
  batches: BatchView[];
}

/**
 * The trashings [batches] behind a history icon, closed until clicked ([open]): how many can still be restored, and
 * each trashing's line when open, after [prefix] (its category's name, in Recently trashed). Null when there are none.
 */
export function historyView(
  id: string, title: string, about: string | null, batches: readonly Batch[], open: boolean, nowMs: number, prefix: (b: Batch) => string,
): HistoryView | null {
  if (batches.length === 0) return null;
  const canRestore = batches.filter((b) => restorable(b, nowMs));
  const photos = canRestore.reduce((sum, b) => sum + b.photos, 0);
  const countText = canRestore.length > 0 ? `${count(canRestore.length, 'trashing', 'trashings')} · ${count(photos, 'photo', 'photos')} can be restored` : 'Nothing left to restore';
  return {
    id,
    title,
    countText,
    badge: canRestore.length > 0 ? n(canRestore.length) : null,
    tooltip: `${title}: ${countText}`,
    about,
    open,
    buttonClassName: open ? 'history-button open' : 'history-button',
    batches: open ? batches.map((b) => batchView(b, nowMs, prefix(b))) : [],
  };
}

/** A trashing's line: [prefix], how many and when, and whether it can be restored. */
function batchView(b: Batch, nowMs: number, prefix: string): BatchView {
  const head = `${prefix}${count(b.photos, 'photo', 'photos')} · ${shortDay(b.atMs)}`;
  if (b.undone) {
    // Those never sent count as back too: "13 restored" of 26 read as half lost (the user, 2026-12-06).
    const back = b.restored + b.cancelled;
    const state = b.restoring > 0 ? `restoring, ${n(back)} of ${n(b.photos)} back in Google Photos so far`
      : back >= b.photos ? 'all back in Google Photos' : `${n(back)} of ${n(b.photos)} back in Google Photos`;
    // Photos Google Photos' trash no longer had when the restore came: the user emptied it.
    if (b.deletedForGood >= b.photos) {
      const they = b.photos === 1 ? 'it was' : 'they were';
      return { decisionId: b.decisionId, text: `${head} · undone, but ${they} deleted for good from Google Photos' trash, so can't be restored`, canRestore: false };
    }
    const gone = b.deletedForGood === 0 ? ''
      : ` · ${n(b.deletedForGood)} deleted for good from Google Photos' trash, so ${b.deletedForGood === 1 ? 'it' : 'they'} can't be restored`;
    return { decisionId: b.decisionId, text: `${head} · undone: ${state}${gone}`, canRestore: false };
  }
  const canRestore = inGoogleTrash(b, nowMs);
  return { decisionId: b.decisionId, text: canRestore ? `${head} · restore until ${shortDay(trashEndsAt(b))}` : `${head} · Google Photos has emptied its trash`, canRestore };
}
