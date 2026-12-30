import { describe, expect, it } from 'vitest';
import type { TrashedGroup } from '../../src/app/duplicates/reviewStore';
import { restorable, trashHistoryView, type HistoryState } from '../../src/app/duplicates/trashHistory';

const DAY = 86_400_000;
const now = new Date(2026, 11, 30, 12).getTime();
let id = 0;
const trashed = (year: number, month: number, photos: number, daysAgo = 0): TrashedGroup =>
  ({ decisionId: ++id, takenAtMs: new Date(year, month - 1, 15, 12).getTime(), photos, atMs: now - daysAgo * DAY });
const open: HistoryState = { open: true, years: new Map(), asking: null };

describe('what was trashed from Duplicates, by month', () => {
  const groups = [trashed(2026, 8, 5, 2), trashed(2026, 8, 9), trashed(2026, 7, 1), trashed(2025, 3, 20)];

  it('adds up each month and year, newest first, with the earliest day Google empties any of it; only the newest year is unfolded', () => {
    const view = trashHistoryView(groups, open, now)!;
    expect(view).toMatchObject({ tooltip: 'Trashed from Duplicates: 35 photos can be restored', confirm: null, noDate: null });
    expect(view.years.map((y) => [y.name, y.text, y.restoreText, y.open])).toEqual([
      ['2026', '15 photos · restore until 27 Jan', 'Restore year', true], ['2025', '20 photos · restore until 29 Jan', 'Restore year', false],
    ]);
    expect(view.years[0]!.months.map((m) => [m.key, m.name, m.text])).toEqual([
      ['2026-08', 'August', '14 photos · restore until 27 Jan'], ['2026-07', 'July', '1 photo · restore until 29 Jan'],
    ]);
    expect(view.years[1]!.months).toEqual([]);
    expect(trashHistoryView(groups, { ...open, years: new Map([['2026', false], ['2025', true]]) }, now)!.years.map((y) => y.months.length)).toEqual([0, 1]);
    expect(trashHistoryView(groups, { ...open, open: false }, now)!.years).toEqual([]);
  });

  it('leaves out what Google has emptied from its trash, and says so where only a part has gone', () => {
    const old = [trashed(2026, 8, 5, 31), trashed(2026, 8, 9, 27), trashed(2026, 6, 4, 31)];
    const view = trashHistoryView(old, open, now)!;
    expect(view.countText).toBe('9 photos can be restored');
    expect(view.years[0]!.months.map((m) => m.text)).toEqual(['9 of 14 photos can still be restored, until 2 Jan']);
    expect(restorable(old, '2026', now)).toEqual([old[1]]);
    expect(trashHistoryView([old[0]!], open, now)).toBeNull();
    expect(trashHistoryView([], open, now)).toBeNull();
  });

  it('puts photos without a date on a line of their own', () => {
    const undated = { ...trashed(2026, 1, 3), takenAtMs: null };
    const view = trashHistoryView([undated, { ...trashed(2026, 1, 2), takenAtMs: 0 }], open, now)!;
    expect(view.years).toEqual([]);
    expect(view.noDate).toMatchObject({ key: '0000-00', name: 'Photos without a date', text: '5 photos · restore until 29 Jan' });
  });

  it('asks first, with how many photos and groups', () => {
    const asking = (key: string) => trashHistoryView(groups, { ...open, asking: { key, groups: restorable(groups, key, now) } }, now)!.confirm;
    expect(asking('2026-08')).toEqual({ text: 'Restore 14 photos from August 2026? Their 2 groups come back to review.', buttonText: 'Restore 14 photos' });
    expect(asking('2025')).toEqual({ text: 'Restore 20 photos from 2025? Their group comes back to review.', buttonText: 'Restore 20 photos' });
  });
});
