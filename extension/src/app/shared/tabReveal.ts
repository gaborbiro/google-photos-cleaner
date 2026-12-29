// When the review tab's work tabs appear (2026-12-27): not before there is something in them, and with a burst the user
// can see. A library that has never been scanned shows Scan alone; Duplicates comes with its first duplicate group, Search
// at about 1,000 photos analysed and Clutter once one category has about 200 clutter photos (see [revealDue]). A tab that is due while
// the page is not looked at (behind another browser tab or program) waits, and the browser tab's icon blinks; it bursts in once the
// page is in front, whichever tab is open (decided 2026-12-29: it waited for the Scan tab before, which hid it from someone on Duplicates). (The tab bar is always in view, so the page does not scroll to it.) A tab that was due when the page opened, or burst in before, is simply there.

import { BIG_CATEGORY_PHOTOS } from '../categories/milestones';
import type { ReviewTab } from './messages';

export const REVEAL_TABS = ['duplicates', 'search', 'categories'] as const;
export type RevealTab = (typeof REVEAL_TABS)[number];

/** Search appears once this many photos are analysed (the user, 2026-12-27). */
export const SEARCH_AT_PHOTOS = 1_000;
/** How long the burst plays before the tab counts as shown. */
export const BURST_MS = 1_800;

/** The tab is there to click: bursting in, or shown. */
export const isThere = (state: RevealState): boolean => state === 'playing' || state === 'shown';

export interface RevealInput {
  /** Photos analysed so far. */
  analysed: number;
  /** The analysis is done: whatever is in the tabs, they are there to open. */
  analysisFinished: boolean;
  /** Duplicate groups found so far. */
  duplicateGroups: number;
  /** Photos in the largest clutter category so far (0 before Clutter is first sorted). */
  biggestClutter: number;
}

/** Which tabs have something to show. */
export function revealDue(input: RevealInput): Record<RevealTab, boolean> {
  return {
    duplicates: input.analysisFinished || input.duplicateGroups > 0,
    search: input.analysisFinished || input.analysed >= SEARCH_AT_PHOTOS,
    categories: input.analysisFinished || input.biggestClutter >= BIG_CATEGORY_PHOTOS,
  };
}

export type RevealState = 'hidden' | 'waiting' | 'playing' | 'shown';

export interface RevealView {
  state: Record<RevealTab, RevealState>;
  /** Counts the bursts started. */
  bursts: number;
  /** A tab is due but not looked at yet: the browser tab's icon blinks. */
  waiting: boolean;
}

/** Where the tabs already shown are kept, for this account, so a reload doesn't play them again. */
export interface RevealMemory {
  load(): ReadonlySet<RevealTab>;
  save(shown: ReadonlySet<RevealTab>): void;
  /** The tabs the user has opened since they appeared (the rest wear a "new" dot); null before any was kept. */
  loadSeen(): ReadonlySet<RevealTab> | null;
  saveSeen(seen: ReadonlySet<RevealTab>): void;
  clear(): void;
}

export interface RevealTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const ALL_HIDDEN = (): Record<RevealTab, RevealState> => ({ duplicates: 'hidden', search: 'hidden', categories: 'hidden' });

export class TabReveal {
  private readonly listeners = new Set<() => void>();
  private state = ALL_HIDDEN();
  private bursts = 0;
  /** The tabs opened since they appeared; one that is there and not in this wears the "new" dot until it is opened. */
  private seen: Set<RevealTab>;
  /** The first update after the page opened shows what is due at once, without a burst. */
  private started = false;
  private readonly timers_ = new Map<RevealTab, unknown>();
  private current: RevealView;

  constructor(private readonly memory: RevealMemory, private readonly timers: RevealTimers) {
    const remembered = memory.load();
    for (const tab of remembered) this.state[tab] = 'shown';
    // Tabs shown before "new" was kept (an update) are not new.
    this.seen = new Set(memory.loadSeen() ?? remembered);
    this.current = this.view();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): RevealView => this.current;

  /**
   * The tabs due now, and whether the page is being looked at (visible and in front). Called whenever either may have changed.
   * [settled]: the analysis is done, so what is due is simply there when the page opens; while it still runs, a tab that is
   * due when the page opens (the extension was reloaded, or the browser reopened the page) bursts in or waits like any other,
   * as the user has not seen it appear.
   */
  update(due: Record<RevealTab, boolean>, watching: boolean, settled = true): void {
    let changed = false;
    if (!this.started && settled) {
      this.started = true;
      for (const tab of REVEAL_TABS) {
        if (due[tab] && this.state[tab] !== 'shown') {
          this.state[tab] = 'shown';
          this.seen.add(tab); // there when the page opened: not a surprise, so not new
          changed = true;
        }
      }
      if (changed) {
        this.save();
        this.memory.saveSeen(this.seen);
      }
    } else {
      this.started = true;
      for (const tab of REVEAL_TABS) {
        if (this.state[tab] === 'hidden' && due[tab]) {
          this.state[tab] = watching ? this.play(tab) : 'waiting';
          changed = true;
        } else if (this.state[tab] === 'waiting' && watching) {
          this.state[tab] = this.play(tab);
          changed = true;
        }
      }
      if (changed) this.save(); // a reload during the burst finds the tab there, and new
    }
    if (changed) this.publish();
  }

  /** A library never scanned (or erased): nothing shown, and what was remembered forgotten, so the tabs burst in again. */
  reset(): void {
    const remembered = REVEAL_TABS.some((tab) => this.state[tab] !== 'hidden');
    for (const handle of this.timers_.values()) this.timers.clear(handle);
    this.timers_.clear();
    this.state = ALL_HIDDEN();
    this.seen = new Set();
    this.started = false;
    this.memory.clear();
    if (remembered) this.publish();
  }

  /**
   * [tab] is the open tab (a link or the last visit asked for it): a tab someone is on never vanishes, so if it has not appeared
   * yet it is simply there, without a burst.
   */
  open(tab: ReviewTab): void {
    if (!isRevealTab(tab)) return;
    let changed = false;
    if (this.state[tab] === 'hidden' || this.state[tab] === 'waiting') {
      this.state[tab] = 'shown';
      this.save();
      changed = true;
    }
    if (!this.seen.has(tab)) {
      this.seen.add(tab);
      this.memory.saveSeen(this.seen);
      changed = true;
    }
    if (changed) this.publish();
  }

  /** Whether [tab] is there and the user has not opened it yet: it wears a pulsing dot. Search never does (the user, 2026-12-27). */
  isNew(tab: ReviewTab): boolean {
    return isRevealTab(tab) && tab !== 'search' && isThere(this.state[tab]) && !this.seen.has(tab);
  }

  /** Whether [tab] is bursting in now. */
  playing(tab: ReviewTab): boolean {
    return isRevealTab(tab) && this.state[tab] === 'playing';
  }

  /** [allowed] tabs, less the work tabs that haven't appeared. A tab that is playing is there. */
  shownTabs(allowed: readonly ReviewTab[]): ReviewTab[] {
    return allowed.filter((tab) => !isRevealTab(tab) || this.state[tab] === 'playing' || this.state[tab] === 'shown');
  }

  private play(tab: RevealTab): RevealState {
    this.bursts++;
    this.timers_.set(tab, this.timers.set(() => {
      this.timers_.delete(tab);
      if (this.state[tab] !== 'playing') return;
      this.state[tab] = 'shown';
      this.save();
      this.publish();
    }, BURST_MS));
    return 'playing';
  }

  private save(): void {
    this.memory.save(new Set(REVEAL_TABS.filter((tab) => this.state[tab] === 'shown' || this.state[tab] === 'playing')));
    this.memory.saveSeen(this.seen); // so a record exists from the first burst on: what is not in it is new
  }

  private view(): RevealView {
    return { state: { ...this.state }, bursts: this.bursts, waiting: REVEAL_TABS.some((tab) => this.state[tab] === 'waiting') };
  }

  private publish(): void {
    this.current = this.view();
    for (const listener of this.listeners) listener();
  }
}

export function isRevealTab(tab: ReviewTab): tab is RevealTab {
  return (REVEAL_TABS as readonly string[]).includes(tab);
}

const KEY = 'photo-cleaner.revealed.';
const SEEN_KEY = 'photo-cleaner.revealed-seen.';

/** The tabs shown so far, kept in this browser per account: a hint about the screen, not data about photos. */
export function browserRevealMemory(account: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage): RevealMemory {
  const key = `${KEY}${account}`;
  const seenKey = `${SEEN_KEY}${account}`;
  return {
    load: () => {
      try {
        const parsed: unknown = JSON.parse(storage.getItem(key) ?? '[]');
        return new Set(Array.isArray(parsed) ? REVEAL_TABS.filter((tab) => parsed.includes(tab)) : []);
      } catch (error) {
        console.warn('Photo Cleaner: could not read which tabs were shown', error);
        return new Set();
      }
    },
    save: (shown) => {
      try {
        storage.setItem(key, JSON.stringify([...shown]));
      } catch (error) {
        console.warn('Photo Cleaner: could not keep which tabs were shown', error);
      }
    },
    loadSeen: () => {
      try {
        const raw = storage.getItem(seenKey);
        if (raw === null) return null;
        const parsed: unknown = JSON.parse(raw);
        return new Set(Array.isArray(parsed) ? REVEAL_TABS.filter((tab) => parsed.includes(tab)) : []);
      } catch (error) {
        console.warn('Photo Cleaner: could not read which tabs were opened', error);
        return null;
      }
    },
    saveSeen: (seen) => {
      try {
        storage.setItem(seenKey, JSON.stringify([...seen]));
      } catch (error) {
        console.warn('Photo Cleaner: could not keep which tabs were opened', error);
      }
    },
    clear: () => {
      try {
        storage.removeItem(seenKey);
        storage.removeItem(key);
      } catch (error) {
        console.warn('Photo Cleaner: could not forget which tabs were shown', error);
      }
    },
  };
}
