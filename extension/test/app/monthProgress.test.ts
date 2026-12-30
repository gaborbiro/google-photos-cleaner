// Duplicates by month: the order of the groups, how far each month is, and what finishes a month or a year.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserDoneMemory, memoryDoneMemory, monthOf, MonthProgress, NO_DATE } from '../../src/app/duplicates/monthProgress';
import type { DuplicateGroup, GroupMember } from '../../src/app/duplicates/rules';

const at = (year: number, month: number, day = 10) => new Date(year, month - 1, day, 12).getTime();
const group = (id: string, takenAtMs: number, photos = 2): DuplicateGroup => ({ id, takenAtMs, defaultSelection: [], members: Array.from({ length: photos }, () => ({}) as GroupMember) });
const none = new Set<string>();
const ids = (groups: DuplicateGroup[]) => groups.map((g) => g.id);

function months(photos: { analysed?: number[]; not?: number[]; decided?: number[] } = {}, memory = memoryDoneMemory()) {
  const progress = new MonthProgress(memory);
  progress.loaded({ analysedTakenAtMs: photos.analysed ?? [], notAnalysedTakenAtMs: photos.not ?? [], decidedTakenAtMs: photos.decided ?? [] });
  return progress;
}

describe('duplicates by month', () => {
  it('months are in this computer’s time zone; factory dates are no month', () => {
    expect(monthOf(new Date(2026, 11, 31, 23, 59).getTime())).toBe('2026-12');
    expect(monthOf(new Date(2027, 0, 1, 0, 1).getTime())).toBe('2027-01');
    expect(monthOf(0)).toBe(NO_DATE);
    expect(monthOf(315_532_800_000)).toBe(NO_DATE);
  });

  it('goes back in time month by month, the largest groups of each first, skipped ones and photos without a date last', () => {
    const groups = [group('dec-2', at(2026, 12, 20)), group('dec-5', at(2026, 12, 3), 5), group('nov-9', at(2026, 11), 9), group('undated', 0, 30), group('skipped', at(2026, 12), 40)];
    expect(ids(months().inOrder(groups, new Set(['skipped']), null))).toEqual(['dec-5', 'dec-2', 'nov-9', 'undated', 'skipped']);
  });

  it('from a chosen month on it goes back in time, then takes the newer ones', () => {
    const groups = [group('dec', at(2026, 12)), group('nov', at(2026, 11)), group('may', at(2019, 5)), group('apr', at(2019, 4))];
    expect(ids(months().inOrder(groups, none, '2019-05'))).toEqual(['may', 'apr', 'dec', 'nov']);
    // Its skipped groups come only when nothing else is left in it.
    expect(ids(months().inOrder(groups, new Set(['may']), '2019-05'))).toEqual(['may', 'apr', 'dec', 'nov']);
    expect(ids(months().inOrder([...groups, group('may-2', at(2019, 5))], new Set(['may']), '2019-05'))).toEqual(['may-2', 'apr', 'dec', 'nov', 'may']);
  });

  it('says how far the month and the year are, a skipped group still to go', () => {
    const dec = [group('a', at(2026, 12)), group('b', at(2026, 12))];
    const progress = months({ analysed: [at(2026, 12), at(2026, 11), at(2026, 10), at(2025, 7)], decided: [at(2026, 12), at(2026, 12), at(2026, 12)] });
    const view = progress.view([...dec, group('c', at(2026, 10))], new Set(['b']), dec[0]!)!;
    expect(view.goal).toEqual({ title: 'December 2026', countText: '2 to go (1 skipped)', percent: 60 });
    expect(view.years.map((y) => y.key)).toEqual(['2026', '2025']);
    const [y2026, y2025] = view.years;
    expect(y2026!.months.slice(0, 9)).toEqual(Array(9).fill(null)); // no photos in them
    expect(y2026!.months.slice(9)).toEqual([
      { key: '2026-10', state: 'to-go', badge: '1', weight: 1, title: 'October 2026: 1 group to go', current: false },
      { key: '2026-11', state: 'none', badge: '·', weight: 0, title: 'November 2026: no duplicates', current: false },
      { key: '2026-12', state: 'to-go', badge: '2', weight: 1, title: 'December 2026: 2 groups to go', current: true },
    ]);
    expect(y2025!.reviewed).toBe(false); // never had any
    const after = progress.view([], none, null)!;
    expect(view.pickerText).toBe('December 2026');
    expect(after).toMatchObject({ goal: null, pickerText: 'All months' });
    expect(after.years.map((y) => y.reviewed)).toEqual([true, false]);
    expect(after.years[0]!.months[11]).toMatchObject({ state: 'reviewed', badge: '✓', title: 'December 2026: reviewed' });
  });

  it('a month with more groups to go weighs more; photos without a date have a place only while they have groups', () => {
    const progress = months({ analysed: [0, at(2026, 12)] });
    const weight = (groups: number) => progress.view(Array.from({ length: groups }, () => group('g', at(2026, 12))), none, null)!.years[0]!.months[11]!.weight;
    expect([1, 4, 5, 14, 15, 39, 40, 500].map(weight)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(progress.view([], none, null)!.noDate).toBeNull();
    expect(progress.view([group('g', 0)], none, null)!.noDate).toMatchObject({ badge: '1', title: 'Photos without a date: 1 group to go' });
  });

  it('finishing the last group of a month, of a year, and of everything', () => {
    const progress = months({ analysed: [at(2026, 12), at(2026, 11), at(2025, 7)] });
    const dec = group('dec', at(2026, 12));
    const nov = group('nov', at(2026, 11));
    const jul = group('jul', at(2025, 7));
    expect(progress.finishedBy(dec, [group('dec-2', at(2026, 12)), nov, jul])).toBeNull();
    progress.decided(dec);
    expect(progress.finishedBy(dec, [nov, jul])).toEqual({ kind: 'month', month: '2026-12' });
    expect(progress.milestoneView({ kind: 'month', month: '2026-12' }, [nov, jul])).toEqual({
      kind: 'month', title: 'December 2026 is clean!',
      lines: ['1 group of duplicates reviewed.', 'A good place for a break: what you have done is saved.'],
      buttonText: 'Carry on with November 2026 · 1 group',
    });
    progress.decided(nov);
    expect(progress.finishedBy(nov, [jul])).toEqual({ kind: 'year', month: '2026-11' });
    expect(progress.milestoneView({ kind: 'year', month: '2026-11' }, [jul])).toMatchObject({
      title: '2026 is clean!',
      lines: ['2 groups of duplicates reviewed.', 'Everything since November 2026 is clean.', 'A good place for a break: what you have done is saved.'],
    });
    progress.decided(jul);
    expect(progress.finishedBy(jul, [])).toEqual({ kind: 'all', month: '2025-07' });
    expect(progress.milestoneView({ kind: 'all', month: '2025-07' }, [])).toEqual({ kind: 'all', title: 'All your duplicates are reviewed!', lines: ['3 groups of duplicates reviewed.'], buttonText: null });
  });

  it('a month whose photos are not all analysed is not finished; one whose few previews never came is', () => {
    const dec = group('dec', at(2026, 12));
    const many = (count: number, ms: number) => Array.from({ length: count }, () => ms);
    // The analysis has not come to the rest of December yet.
    const halfway = months({ analysed: many(50, at(2026, 12)), not: many(50, at(2026, 12)) });
    expect(halfway.finishedBy(dec, [])).toBeNull();
    expect(halfway.view([], none, null)!.years[0]!.months[11]).toMatchObject({ state: 'not-ready', badge: '…', title: 'December 2026: not all analysed yet' });
    // November is still to be analysed: December is finished, not the year.
    expect(months({ analysed: many(50, at(2026, 12)), not: [at(2026, 11)] }).finishedBy(dec, [])).toEqual({ kind: 'month', month: '2026-12' });
    // Two of December's failed, and November's only photo, while older ones are done.
    expect(months({ analysed: [...many(10, at(2026, 12)), at(2026, 10)], not: [...many(2, at(2026, 12)), at(2026, 11)] }).finishedBy(dec, [])!.kind).toBe('all');
  });

  it('what was reviewed is still counted once its photos have left the library; an undo takes it back', () => {
    const memory = memoryDoneMemory();
    const dec = group('dec', at(2026, 12));
    const first = months({ analysed: [at(2026, 12)] }, memory);
    for (let i = 0; i < 14; i++) first.decided(dec);
    // Read again after the trash: none of those groups exist any more.
    const later = months({ analysed: [at(2026, 12)] }, memory);
    expect(later.view([dec], none, dec)!.goal).toMatchObject({ countText: '1 to go', percent: 93 });
    later.undone(dec);
    expect(later.view([dec, dec], none, dec)!.goal).toMatchObject({ countText: '2 to go', percent: 87 });
  });
});

describe('the counts remembered in the browser', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are kept per account, and anything unreadable is left out', () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
    browserDoneMemory('a').save(new Map([['2026-12', 3]]));
    expect(browserDoneMemory('a').load()).toEqual(new Map([['2026-12', 3]]));
    expect(browserDoneMemory('b').load()).toEqual(new Map());
    for (const key of saved.keys()) saved.set(key, '{"2026-12":"x","other":2,"2026-11":4}');
    expect(browserDoneMemory('a').load()).toEqual(new Map([['2026-11', 4]]));
  });
});
