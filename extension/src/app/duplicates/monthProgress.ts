// Duplicates by month: a library of a thousand groups is reviewed one month at a time, so there is always a finish in
// sight, and finishing a month or a year is worth a small celebration (the user, 2026-12-30). Works out which month is
// being reviewed, how far each one is, the order the groups come in, and the texts. Months are in this computer's time
// zone, as the photos' dates are shown, which is why this is not in the shared Kotlin rules.

import { count, n } from '../shared/format';
import type { DuplicateGroup, ReviewQueue } from './rules';

/** "2026-12"; [NO_DATE] for photos without a real date. They sort as text, oldest first. */
export type MonthKey = string;
/** "2026". */
export type YearKey = string;

export const NO_DATE: MonthKey = '0000-00';

/** Factory-default camera dates (1 Jan 1970 and 1 Jan 1980) are not when a photo was taken. */
export function isFactoryDate(ms: number): boolean {
  return [0, 315_532_800_000].some((d) => Math.abs(ms - d) <= 14 * 3_600_000);
}

export function monthOf(takenAtMs: number): MonthKey {
  if (isFactoryDate(takenAtMs)) return NO_DATE;
  const date = new Date(takenAtMs);
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

const yearOf = (month: MonthKey): YearKey => month.slice(0, 4);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (month: MonthKey) => MONTHS[Number(month.slice(5)) - 1]!;

/** "December 2026", or "photos without a date". */
export function goalText(month: MonthKey): string {
  return month === NO_DATE ? 'photos without a date' : `${monthName(month)} ${yearOf(month)}`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** How many groups of each month were reviewed, kept in this browser: only counts, nothing about a photo. */
export interface DoneMemory {
  load(): Map<MonthKey, number>;
  save(done: ReadonlyMap<MonthKey, number>): void;
}

/** Remembered per account (erased with Photo Cleaner's data). */
export function browserDoneMemory(account: string): DoneMemory {
  const key = `photo-cleaner.duplicates-months-done.${account}`;
  return {
    load() {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
        const entries = typeof saved === 'object' && saved !== null ? Object.entries(saved) : [];
        return new Map(entries.filter((e): e is [string, number] => /^\d{4}-\d{2}$/.test(e[0]) && Number.isInteger(e[1]) && (e[1] as number) > 0));
      } catch (error) {
        console.warn('Photo Cleaner: could not read how many groups of each month were reviewed', error);
        return new Map();
      }
    },
    save(done) {
      try {
        localStorage.setItem(key, JSON.stringify(Object.fromEntries(done)));
      } catch (error) {
        // Only for the counts shown: the decisions themselves are saved elsewhere.
        console.warn('Photo Cleaner: could not remember how many groups of each month were reviewed', error);
      }
    },
  };
}

export function memoryDoneMemory(saved: Iterable<[MonthKey, number]> = []): DoneMemory {
  let kept = new Map(saved);
  return { load: () => new Map(kept), save: (done) => void (kept = new Map(done)) };
}

/** What was just finished; `all`: nothing is left to review or to analyse. */
export interface Milestone {
  kind: 'month' | 'year' | 'all';
  month: MonthKey;
}

export interface MilestoneView {
  kind: Milestone['kind'];
  title: string;
  lines: string[];
  /** "Carry on with November 2026 · 31 groups"; null when nothing is left. */
  buttonText: string | null;
}

/** One month on the map of the library. */
export interface MonthView {
  key: MonthKey;
  /**
   * `to-go`: groups wait (the only one that can be opened); `reviewed`: it had duplicates, and all were decided on;
   * `none`: photos but no duplicates; `not-ready`: none wait, but its photos are not all analysed yet.
   */
  state: 'to-go' | 'reviewed' | 'none' | 'not-ready';
  /** "9" groups to go, "✓", "·" or "…". */
  badge: string;
  /** How much waits, 1 to 4, drawn as a stronger colour; 0 when nothing does. */
  weight: 0 | 1 | 2 | 3 | 4;
  /** "December 2026: 9 groups to go". */
  title: string;
  /** The month being reviewed. */
  current: boolean;
}

export interface YearView {
  key: YearKey;
  /** Had duplicates, and nothing is left in any of its months. */
  reviewed: boolean;
  /** January to December; null for a month without photos. */
  months: (MonthView | null)[];
}

export interface ProgressView {
  /** The month being reviewed; null when none is (a milestone is shown, or nothing is left). */
  goal: { title: string; countText: string; percent: number } | null;
  /** On the button that opens the map: the month being reviewed, or "All months" between two. */
  pickerText: string;
  /** The map of the library: every year with photos, newest first. */
  years: YearView[];
  /** Photos without a date, only while they have groups to go. */
  noDate: MonthView | null;
  /** There is something on the map (not for a library of photos without a date, all reviewed). */
  canChoose: boolean;
}

/** The map's column heads. */
export const MONTH_HEADS: readonly string[] = MONTHS.map((m) => m.slice(0, 3));

/** From how many groups to go a month is drawn stronger. */
const WEIGHTS_FROM = [1, 5, 15, 40] as const;

/** A few photos whose preview never came don't keep a month from being finished: up to 2, or this share of its photos. */
const NOT_ANALYSED_ALLOWED = 0.05;

const add = (counts: Map<MonthKey, number>, month: MonthKey, by = 1) => counts.set(month, (counts.get(month) ?? 0) + by);

function countByMonth(times: readonly number[]): Map<MonthKey, number> {
  const counts = new Map<MonthKey, number>();
  for (const ms of times) add(counts, monthOf(ms));
  return counts;
}

export class MonthProgress {
  /**
   * Groups reviewed, per month. Once a group's photos are in the trash and the library was read again it is no longer
   * among the groups; what was reviewed before is remembered, so "14 of 23" never falls back to "0 of 9".
   */
  private done: Map<MonthKey, number>;
  private analysed = new Map<MonthKey, number>();
  private notAnalysed = new Map<MonthKey, number>();
  private oldestAnalysed: MonthKey | null = null;

  constructor(private readonly memory: DoneMemory) {
    this.done = memory.load();
  }

  /** The groups were built again. */
  loaded(queue: Pick<ReviewQueue, 'decidedTakenAtMs' | 'analysedTakenAtMs' | 'notAnalysedTakenAtMs'>): void {
    this.analysed = countByMonth(queue.analysedTakenAtMs);
    this.notAnalysed = countByMonth(queue.notAnalysedTakenAtMs);
    this.oldestAnalysed = [...this.analysed.keys()].sort()[0] ?? null;
    for (const [month, decided] of countByMonth(queue.decidedTakenAtMs)) if (decided > (this.done.get(month) ?? 0)) this.done.set(month, decided);
    this.memory.save(this.done);
  }

  decided(group: DuplicateGroup): void {
    const month = monthOf(group.takenAtMs);
    add(this.done, month);
    this.memory.save(this.done);
  }

  /** [group]'s decision was undone (when the groups were built again since, [loaded] has already counted the others). */
  undone(group: DuplicateGroup): void {
    this.undoneIn(monthOf(group.takenAtMs));
  }

  /** A group of [month] was restored: it is no longer reviewed. */
  undoneIn(month: MonthKey): void {
    this.done.set(month, Math.max((this.done.get(month) ?? 0) - 1, 0));
    this.memory.save(this.done);
  }

  /**
   * The order the groups are reviewed in: [goal]'s first, then back in time, then the months newer than it (newest
   * first), and the skipped ones last. Within a month the largest groups first: they clear the most. With only skipped
   * groups left in [goal], those come first.
   */
  inOrder(groups: readonly DuplicateGroup[], skipped: ReadonlySet<string>, goal: MonthKey | null): DuplicateGroup[] {
    const goalHasOther = groups.some((g) => !skipped.has(g.id) && monthOf(g.takenAtMs) === goal);
    const ranked = groups.map((group, index) => {
      const month = monthOf(group.takenAtMs);
      const last = skipped.has(group.id) && (goalHasOther || month !== goal);
      return { group, index, month, rank: last ? 2 : goal !== null && month > goal ? 1 : 0, last };
    });
    ranked.sort((a, b) => a.rank - b.rank
      || (a.last ? a.index - b.index
        : a.month !== b.month ? (a.month > b.month ? -1 : 1)
          : b.group.members.length - a.group.members.length || b.group.takenAtMs - a.group.takenAtMs || a.index - b.index));
    return ranked.map((r) => r.group);
  }

  /** Whether enough of [month]'s photos were analysed to say that nothing is left in it. */
  private lookedAt(month: MonthKey): boolean {
    const missing = this.notAnalysed.get(month) ?? 0;
    if (missing === 0) return true;
    // The analysis goes back in time: it has not come to this month yet.
    if (this.oldestAnalysed === null || month < this.oldestAnalysed) return false;
    return missing <= Math.max(2, (missing + (this.analysed.get(month) ?? 0)) * NOT_ANALYSED_ALLOWED);
  }

  /** Every month with photos, oldest first. */
  private allMonths(left: ReadonlyMap<MonthKey, number>): MonthKey[] {
    return [...new Set([...this.analysed.keys(), ...this.notAnalysed.keys(), ...left.keys()])].sort();
  }

  private clean(month: MonthKey, left: ReadonlyMap<MonthKey, number>): boolean {
    return !left.has(month) && this.lookedAt(month);
  }

  /** What deciding on [group] finished; [pending] are the groups left, skipped ones included. */
  finishedBy(group: DuplicateGroup, pending: readonly DuplicateGroup[]): Milestone | null {
    const month = monthOf(group.takenAtMs);
    const milestones = (['all', 'year', 'month'] as const).map((kind) => ({ kind, month }));
    return milestones.find((m) => this.stands(m, pending)) ?? null;
  }

  /** Whether what [milestone] says is finished (still) is. */
  stands({ kind, month }: Milestone, pending: readonly DuplicateGroup[]): boolean {
    const left = countByMonth(pending.map((g) => g.takenAtMs));
    if (kind === 'month') return this.clean(month, left);
    if (kind === 'year' && month === NO_DATE) return false;
    return this.allMonths(left).filter((m) => kind === 'all' || yearOf(m) === yearOf(month)).every((m) => this.clean(m, left));
  }

  milestoneView({ kind, month }: Milestone, pending: readonly DuplicateGroup[]): MilestoneView {
    const left = countByMonth(pending.map((g) => g.takenAtMs));
    const next = pending[0] ? monthOf(pending[0].takenAtMs) : null;
    const reviewed = [...this.done].filter(([m]) => kind === 'all' || (kind === 'year' ? yearOf(m) === yearOf(month) : m === month)).reduce((sum, [, done]) => sum + done, 0);
    const since = kind === 'all' ? null : this.sinceText(left);
    return {
      kind,
      title: kind === 'all' ? 'All your duplicates are reviewed!'
        : kind === 'year' ? `${yearOf(month)} is clean!`
          : month === NO_DATE ? 'The photos without a date are clean!' : `${goalText(month)} is clean!`,
      lines: [
        `${count(reviewed, 'group of duplicates', 'groups of duplicates')} reviewed.`,
        ...(since ? [since] : []),
        ...(next === null && kind !== 'all' ? ['Nothing else is left to review for now. More may turn up once the rest of your photos are analysed.'] : []),
      ],
      buttonText: next === null ? null : `Carry on with ${goalText(next)} · ${count(left.get(next)!, 'group', 'groups')}`,
    };
  }

  /** How far back everything is clean, from the newest month on. */
  private sinceText(left: ReadonlyMap<MonthKey, number>): string | null {
    const newestFirst = this.allMonths(left).filter((m) => m !== NO_DATE).reverse();
    const firstNotClean = newestFirst.findIndex((m) => !this.clean(m, left));
    const run = firstNotClean < 0 ? newestFirst : newestFirst.slice(0, firstNotClean);
    return run.length < 2 ? null : `Everything since ${goalText(run.at(-1)!)} is clean.`;
  }

  /** [group]: the one on screen, whose month is being reviewed. */
  view(pending: readonly DuplicateGroup[], skipped: ReadonlySet<string>, group: DuplicateGroup | null): ProgressView | null {
    const left = countByMonth(pending.map((g) => g.takenAtMs));
    const months = this.allMonths(left);
    if (months.length === 0) return null;
    const goal = group ? monthOf(group.takenAtMs) : null;
    const views = new Map(months.map((m) => [m, this.monthView(m, left, m === goal)]));
    const years = [...new Set(months.filter((m) => m !== NO_DATE).map(yearOf))].reverse();
    return {
      goal: goal === null ? null : this.goalView(goal, left.get(goal)!, pending.filter((g) => skipped.has(g.id) && monthOf(g.takenAtMs) === goal).length),
      pickerText: goal === null ? 'All months' : capital(goalText(goal)),
      years: years.map((year) => {
        const row = MONTHS.map((_, i) => views.get(`${year}-${String(i + 1).padStart(2, '0')}`) ?? null);
        const states = row.flatMap((m) => (m ? [m.state] : []));
        return { key: year, reviewed: states.includes('reviewed') && states.every((s) => s === 'reviewed' || s === 'none'), months: row };
      }),
      noDate: left.has(NO_DATE) ? views.get(NO_DATE)! : null,
      canChoose: years.length > 0 || left.has(NO_DATE),
    };
  }

  private goalView(month: MonthKey, left: number, skipped: number): NonNullable<ProgressView['goal']> {
    const done = this.done.get(month) ?? 0;
    return {
      title: capital(goalText(month)),
      countText: `${n(left)} to go${skipped > 0 ? ` (${n(skipped)} skipped)` : ''}`,
      percent: Math.round((done / (done + left)) * 100),
    };
  }

  private monthView(month: MonthKey, left: ReadonlyMap<MonthKey, number>, current: boolean): MonthView {
    const toGo = left.get(month) ?? 0;
    const state = toGo > 0 ? 'to-go' : !this.lookedAt(month) ? 'not-ready' : (this.done.get(month) ?? 0) > 0 ? 'reviewed' : 'none';
    const [badge, says] = {
      'to-go': [n(toGo), `${count(toGo, 'group', 'groups')} to go`], reviewed: ['✓', 'reviewed'], none: ['·', 'no duplicates'], 'not-ready': ['…', 'not all analysed yet'],
    }[state] as [string, string];
    return { key: month, state, badge, weight: WEIGHTS_FROM.filter((from) => toGo >= from).length as MonthView['weight'], title: `${capital(goalText(month))}: ${says}`, current };
  }
}
