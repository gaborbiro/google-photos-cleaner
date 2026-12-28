// When the work tabs appear: what is due, waiting for the Scan tab to be looked at, the burst, and not playing twice.

import { describe, expect, it } from 'vitest';
import { BIG_CATEGORY_PHOTOS } from '../../src/app/categories/milestones';
import { browserRevealMemory, BURST_MS, isRevealTab, REVEAL_TABS, revealDue, SEARCH_AT_PHOTOS, TabReveal, type RevealMemory, type RevealTab, type RevealTimers } from '../../src/app/shared/tabReveal';

class FakeTimers implements RevealTimers {
  private next = 1;
  readonly pending = new Map<number, { fn: () => void; ms: number }>();
  set(fn: () => void, ms: number) {
    this.pending.set(this.next, { fn, ms });
    return this.next++;
  }
  clear(handle: unknown) {
    this.pending.delete(handle as number);
  }
  /** Runs every timer that was set. */
  runAll() {
    for (const [handle, timer] of [...this.pending]) {
      this.pending.delete(handle);
      timer.fn();
    }
  }
}

class FakeMemory implements RevealMemory {
  seen: Set<RevealTab> | null = null;
  constructor(public shown: Set<RevealTab> = new Set()) {}
  load() { return new Set(this.shown); }
  save(shown: ReadonlySet<RevealTab>) { this.shown = new Set(shown); }
  loadSeen() { return this.seen && new Set(this.seen); }
  saveSeen(seen: ReadonlySet<RevealTab>) { this.seen = new Set(seen); }
  clear() { this.shown = new Set(); this.seen = null; }
}

const NOTHING = { duplicates: false, search: false, categories: false };
const only = (...tabs: RevealTab[]) => ({ ...NOTHING, ...Object.fromEntries(tabs.map((t) => [t, true])) }) as Record<RevealTab, boolean>;

function make(memory = new FakeMemory()) {
  const timers = new FakeTimers();
  const reveal = new TabReveal(memory, timers);
  return { reveal, timers, memory, state: () => reveal.getView().state };
}

describe('what is due', () => {
  it('Duplicates with its first group, Search at about 1,000 photos, Clutter with its first big category; all once the analysis is done', () => {
    const due = (analysed: number, duplicateGroups: number, biggestClutter: number, analysisFinished = false) => revealDue({ analysed, analysisFinished, duplicateGroups, biggestClutter });
    expect(due(0, 0, 0)).toEqual(NOTHING);
    expect(due(400, 1, 0)).toEqual(only('duplicates'));
    expect(due(SEARCH_AT_PHOTOS - 1, 0, 0)).toEqual(NOTHING);
    expect(due(SEARCH_AT_PHOTOS, 0, 0)).toEqual(only('search'));
    expect(due(SEARCH_AT_PHOTOS, 0, BIG_CATEGORY_PHOTOS - 1)).toEqual(only('search'));
    expect(due(SEARCH_AT_PHOTOS, 0, BIG_CATEGORY_PHOTOS)).toEqual(only('search', 'categories'));
    expect(due(300, 0, BIG_CATEGORY_PHOTOS)).toEqual(only('categories'));
    expect(due(10, 0, 0, true)).toEqual({ duplicates: true, search: true, categories: true });
  });
});

describe('the reveal', () => {
  it('shows nothing before anything is due, and Scan and Settings are never held back', () => {
    const { reveal } = make();
    reveal.update(NOTHING, true);
    expect(reveal.shownTabs(['scan', 'duplicates', 'categories', 'search', 'settings'])).toEqual(['scan', 'settings']);
    expect(reveal.getView().waiting).toBe(false);
  });

  it('what is due when the page opens is simply there: no burst, and remembered', () => {
    const { reveal, memory, timers } = make();
    reveal.update(only('duplicates', 'search'), true);
    expect(reveal.getView().state).toEqual({ duplicates: 'shown', search: 'shown', categories: 'hidden' });
    expect(reveal.getView().bursts).toBe(0);
    expect(timers.pending.size).toBe(0);
    expect(memory.shown).toEqual(new Set(['duplicates', 'search']));
  });

  it('while the analysis still runs, a tab due when the page opens (a reload) bursts in or waits like any other', () => {
    const watched = make();
    watched.reveal.update(only('duplicates'), true, false);
    expect(watched.state().duplicates).toBe('playing');
    expect(watched.reveal.isNew('duplicates')).toBe(true);
    const away = make();
    away.reveal.update(only('duplicates'), false, false);
    expect(away.state().duplicates).toBe('waiting');
    away.reveal.update(only('duplicates'), true, false);
    expect(away.state().duplicates).toBe('playing');
  });

  it('a tab that becomes due while the Scan tab is watched bursts in, then counts as shown and is remembered', () => {
    const { reveal, memory, timers, state } = make();
    reveal.update(NOTHING, true);
    reveal.update(only('duplicates'), true);
    expect(state().duplicates).toBe('playing');
    expect(reveal.getView().bursts).toBe(1);
    expect(reveal.shownTabs(['scan', 'duplicates'])).toEqual(['scan', 'duplicates']); // there while it plays
    expect([...timers.pending.values()].map((t) => t.ms)).toEqual([BURST_MS]);
    timers.runAll();
    expect(state().duplicates).toBe('shown');
    expect(memory.shown).toEqual(new Set(['duplicates']));
    // Never again, however often it is due.
    reveal.update(only('duplicates'), true);
    expect(reveal.getView().bursts).toBe(1);
  });

  it('a tab due while nobody looks at the Scan tab waits (the icon blinks), and bursts in when they do', () => {
    const { reveal, state } = make();
    reveal.update(NOTHING, true);
    reveal.update(only('duplicates'), false);
    expect(state().duplicates).toBe('waiting');
    expect(reveal.getView().waiting).toBe(true);
    expect(reveal.shownTabs(['scan', 'duplicates'])).toEqual(['scan']);
    reveal.update(only('duplicates'), false);
    expect(state().duplicates).toBe('waiting');
    reveal.update(only('duplicates'), true);
    expect(state().duplicates).toBe('playing');
    expect(reveal.getView().waiting).toBe(false);
    expect(reveal.getView().bursts).toBe(1);
  });

  it('tabs due together burst together, each once', () => {
    const { reveal } = make();
    reveal.update(NOTHING, true);
    reveal.update(only('search', 'categories'), true);
    expect(reveal.getView().state).toMatchObject({ search: 'playing', categories: 'playing', duplicates: 'hidden' });
  });

  it('a tab remembered as shown is there on a reload, even before it is due again', () => {
    const { reveal } = make(new FakeMemory(new Set<RevealTab>(['duplicates'])));
    expect(reveal.getView().state.duplicates).toBe('shown');
    reveal.update(NOTHING, true);
    expect(reveal.shownTabs(['scan', 'duplicates'])).toEqual(['scan', 'duplicates']);
  });

  it('a library never scanned (or erased) is reset: nothing shown, nothing remembered, so the tabs burst in again', () => {
    const { reveal, memory, timers, state } = make();
    reveal.update(only('duplicates'), true);
    reveal.update(NOTHING, true);
    reveal.reset();
    expect(state()).toEqual({ duplicates: 'hidden', search: 'hidden', categories: 'hidden' });
    expect(memory.shown.size).toBe(0);
    reveal.update(NOTHING, true);
    reveal.update(only('duplicates'), true);
    expect(state().duplicates).toBe('playing');
    reveal.reset();
    timers.runAll();
    expect(state().duplicates).toBe('hidden'); // a burst's timer does not bring it back
  });

  it('a tab someone is on is simply there, without a burst; Scan and Settings change nothing', () => {
    const { reveal, memory, state } = make();
    reveal.update(NOTHING, true);
    reveal.open('scan');
    reveal.open('settings');
    expect(state()).toEqual({ duplicates: 'hidden', search: 'hidden', categories: 'hidden' });
    reveal.open('duplicates');
    expect(state().duplicates).toBe('shown');
    expect(memory.shown).toEqual(new Set(['duplicates']));
    expect(reveal.getView().bursts).toBe(0);
    reveal.update(only('duplicates'), true);
    expect(reveal.getView().bursts).toBe(0);
  });

  it('a tab that burst in wears the new dot until it is opened; the dot is remembered, so a reload keeps it', () => {
    const { reveal, memory } = make();
    reveal.update(NOTHING, true);
    reveal.update(only('duplicates', 'search', 'categories'), true);
    expect(reveal.isNew('duplicates')).toBe(true);
    expect(reveal.isNew('categories')).toBe(true);
    expect(reveal.isNew('search')).toBe(false); // there, but it never wears the dot
    expect(reveal.isNew('scan')).toBe(false);
    // After a reload the same two are still new, and only the one opened loses its dot.
    const again = new TabReveal(memory, new FakeTimers());
    expect(again.isNew('duplicates')).toBe(true);
    let heard = 0;
    again.subscribe(() => heard++);
    again.open('duplicates');
    expect(again.isNew('duplicates')).toBe(false);
    expect(again.isNew('categories')).toBe(true);
    expect(heard).toBe(1);
    again.open('duplicates');
    expect(heard).toBe(1);
  });

  it('tabs there when the page opens, or shown before "new" was kept, are not new', () => {
    const first = make();
    first.reveal.update(only('duplicates'), true);
    expect(first.reveal.isNew('duplicates')).toBe(false);
    const upgraded = make(new FakeMemory(new Set<RevealTab>(['search']))); // no record of what was opened
    expect(upgraded.reveal.isNew('search')).toBe(false);
  });

  it('an erased library forgets the dots too', () => {
    const { reveal, memory } = make();
    reveal.update(NOTHING, true);
    reveal.update(only('duplicates'), true);
    reveal.reset();
    expect(reveal.isNew('duplicates')).toBe(false);
    expect(memory.seen).toBeNull();
  });

  it('tells its listeners when the view changes', () => {
    const { reveal } = make();
    let heard = 0;
    const stop = reveal.subscribe(() => heard++);
    reveal.update(NOTHING, true);
    expect(heard).toBe(0);
    reveal.update(only('search'), true);
    reveal.update(only('search'), true);
    expect(heard).toBe(1);
    stop();
  });
});

describe('the remembered tabs in the browser', () => {
  const storage = () => {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
  };

  it('are kept per account, and only the tabs this knows', () => {
    const s = storage();
    const memory = browserRevealMemory('acc1', s);
    expect(memory.load().size).toBe(0);
    memory.save(new Set<RevealTab>(['search']));
    expect([...browserRevealMemory('acc1', s).load()]).toEqual(['search']);
    expect(browserRevealMemory('acc2', s).load().size).toBe(0);
    s.data.set('photo-cleaner.revealed.acc1', JSON.stringify(['search', 'scan', 'nonsense']));
    expect([...memory.load()]).toEqual(['search']);
    memory.clear();
    expect(memory.load().size).toBe(0);
  });

  it('a broken value is nothing remembered, not a crash', () => {
    const s = storage();
    s.data.set('photo-cleaner.revealed.acc1', '{not json');
    expect(browserRevealMemory('acc1', s).load().size).toBe(0);
  });

  it('says which tabs are held back', () => {
    expect(REVEAL_TABS.every(isRevealTab)).toBe(true);
    expect(isRevealTab('scan')).toBe(false);
    expect(isRevealTab('settings')).toBe(false);
  });
});
