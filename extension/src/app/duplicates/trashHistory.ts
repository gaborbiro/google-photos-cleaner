// What was trashed from Duplicates while Google Photos keeps it, by the month its photos were taken: a line for every
// group would be hundreds, and nobody thinks of their trashing that way (the user, 2026-12-30). A month, or a whole
// year, is restored at once. DuplicatesReview keeps the groups and what is open; this works out what is shown.

import { TRASH_DAYS } from '../shared/constants';
import { count, n } from '../shared/format';
import { goalText, monthOf, NO_DATE, type MonthKey, type YearKey } from './monthProgress';
import type { TrashedGroup } from './reviewStore';

const TRASH_MS = TRASH_DAYS * 86_400_000;
const shortDay = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** A month ("2026-08") or a whole year ("2026"). */
export type RestoreKey = MonthKey | YearKey;

/** Groups trashed before photos' dates were kept with them count as without a date. */
export const trashedMonth = (g: TrashedGroup): MonthKey => (g.takenAtMs === null ? NO_DATE : monthOf(g.takenAtMs));

export const inGoogleTrash = (g: TrashedGroup, nowMs: number): boolean => nowMs < g.atMs + TRASH_MS;

const within = (key: RestoreKey) => (g: TrashedGroup) => trashedMonth(g).startsWith(key);

/** The groups that restoring [key] brings back at [nowMs]. */
export function restorable(groups: readonly TrashedGroup[], key: RestoreKey, nowMs: number): TrashedGroup[] {
  return groups.filter((g) => within(key)(g) && inGoogleTrash(g, nowMs));
}

export const photosOf = (groups: readonly TrashedGroup[]) => groups.reduce((sum, g) => sum + g.photos, 0);

/** "August 2026", "2026" or "photos without a date". */
export const placeText = (key: RestoreKey) => (key.length === 4 ? key : goalText(key));

export interface HistoryLine {
  key: RestoreKey;
  name: string;
  /** "14 photos · restore until 29 Jan", or "9 of 14 photos can still be restored, until 3 Jan". */
  text: string;
  restoreText: string;
}

export interface HistoryYear extends HistoryLine {
  open: boolean;
  /** Newest first; empty while folded. */
  months: HistoryLine[];
}

export interface RestoreConfirm {
  text: string;
  buttonText: string;
}

export interface TrashHistoryView {
  title: string;
  tooltip: string;
  countText: string;
  open: boolean;
  /** Newest first; empty while closed. */
  years: HistoryYear[];
  /** Photos without a date: a line of its own, after the years. */
  noDate: HistoryLine | null;
  /** Asked before anything is restored, in place of the lines. */
  confirm: RestoreConfirm | null;
}

export interface HistoryState {
  open: boolean;
  /** Years folded or unfolded by hand; otherwise only the newest is open. */
  years: ReadonlyMap<YearKey, boolean>;
  /** What Restore was pressed for, and exactly the groups it was offered for. */
  asking: { key: RestoreKey; groups: readonly TrashedGroup[] } | null;
}

/** Null when nothing from Duplicates can be restored: a month that Google has emptied from its trash is not listed. */
export function trashHistoryView(groups: readonly TrashedGroup[], state: HistoryState, nowMs: number): TrashHistoryView | null {
  const live = groups.filter((g) => inGoogleTrash(g, nowMs));
  if (live.length === 0) return null;
  const line = (key: RestoreKey, name: string, restoreText: string): HistoryLine => {
    const left = restorable(groups, key, nowMs);
    const all = photosOf(groups.filter(within(key)));
    const until = shortDay(Math.min(...left.map((g) => g.atMs)) + TRASH_MS);
    const text = photosOf(left) < all
      ? `${n(photosOf(left))} of ${count(all, 'photo', 'photos')} can still be restored, until ${until}`
      : `${count(all, 'photo', 'photos')} · restore until ${until}`;
    return { key, name, text, restoreText };
  };
  const months = [...new Set(live.map(trashedMonth))].sort().reverse();
  const years = [...new Set(months.filter((m) => m !== NO_DATE).map((m) => m.slice(0, 4)))];
  const countText = `${count(photosOf(live), 'photo', 'photos')} can be restored`;
  const { asking } = state;
  return {
    title: 'Trashed from Duplicates',
    tooltip: `Trashed from Duplicates: ${countText}`,
    countText,
    open: state.open,
    years: !state.open ? [] : years.map((year, i) => {
      const open = state.years.get(year) ?? i === 0;
      return {
        ...line(year, year, 'Restore year'),
        open,
        months: open ? months.filter((m) => m.startsWith(year)).map((m) => line(m, goalText(m).split(' ')[0]!, 'Restore')) : [],
      };
    }),
    noDate: state.open && months.includes(NO_DATE) ? line(NO_DATE, 'Photos without a date', 'Restore') : null,
    confirm: asking && {
      text: `Restore ${count(photosOf(asking.groups), 'photo', 'photos')} from ${placeText(asking.key)}? ` +
        `${asking.groups.length === 1 ? 'Their group comes' : `Their ${n(asking.groups.length)} groups come`} back to review.`,
      buttonText: `Restore ${count(photosOf(asking.groups), 'photo', 'photos')}`,
    },
  };
}
