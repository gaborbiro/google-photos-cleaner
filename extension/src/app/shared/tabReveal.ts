// When the review tab's work tabs appear (2026-12-27): not before there is something in them, and with a burst the user
// can see. A library that has never been scanned shows Scan alone; Duplicates comes with its first duplicate group, Search
// at about 1,000 photos analysed and Clutter once there is something to sort (see [revealDue]). A tab that is due while
// nobody looks at the Scan tab waits, and the browser tab's icon blinks; it bursts in once the Scan tab is shown and
// visible. (The tab bar is always in view, so the page does not scroll to it.) A tab that was due when the page opened, or burst in before, is simply there.

import type { ReviewTab } from './messages';

export const REVEAL_TABS = ['duplicates', 'search', 'categories'] as const;
export type RevealTab = (typeof REVEAL_TABS)[number];

/** Search appears once this many photos are analysed (the user, 2026-12-27). */
export const SEARCH_AT_PHOTOS = 1_000;
/**
 * Clutter appears at this many photos analysed, for now. The user wants it with its first big category (about 200 photos
 * in one clutter category), which needs Clutter sorted while the analysis runs; until that is built this stands in.
 */
export const CLUTTER_AT_PHOTOS = 1_000;
/** How long the burst plays before the tab counts as shown. */
export const BURST_MS = 1_800;

export interface RevealInput {
  /** Photos analysed so far. */
  analysed: number;
  /** The analysis is done: whatever is in the tabs, they are there to open. */
  analysisFinished: boolean;
  /** Duplicate groups found so far. */
  duplicateGroups: number;
}

/** Which tabs have something to show. */
export function revealDue(input: RevealInput): Record<RevealTab, boolean> {
  return {
    duplicates: input.analysisFinished || input.duplicateGroups > 0,
    search: input.analysisFinished || input.analysed >= SEARCH_AT_PHOTOS,
    categories: input.analysisFinished || input.analysed >= CLUTTER_AT_PHOTOS,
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
  /** The first update after the page opened shows what is due at once, without a burst. */
  private started = false;
  private readonly timers_ = new Map<RevealTab, unknown>();
  private current: RevealView;

  constructor(private readonly memory: RevealMemory, private readonly timers: RevealTimers) {
    for (const tab of memory.load()) this.state[tab] = 'shown';
    this.current = this.view();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): RevealView => this.current;

  /** The tabs due now, and whether the Scan tab is shown and visible. Called whenever either may have changed. */
  update(due: Record<RevealTab, boolean>, watching: boolean): void {
    let changed = false;
    if (!this.started) {
      this.started = true;
      for (const tab of REVEAL_TABS) {
        if (due[tab] && this.state[tab] !== 'shown') {
          this.state[tab] = 'shown';
          changed = true;
        }
      }
      if (changed) this.save();
    } else {
      for (const tab of REVEAL_TABS) {
        if (this.state[tab] === 'hidden' && due[tab]) {
          this.state[tab] = watching ? this.play(tab) : 'waiting';
          changed = true;
        } else if (this.state[tab] === 'waiting' && watching) {
          this.state[tab] = this.play(tab);
          changed = true;
        }
      }
    }
    if (changed) this.publish();
  }

  /** A library never scanned (or erased): nothing shown, and what was remembered forgotten, so the tabs burst in again. */
  reset(): void {
    const remembered = REVEAL_TABS.some((tab) => this.state[tab] !== 'hidden');
    for (const handle of this.timers_.values()) this.timers.clear(handle);
    this.timers_.clear();
    this.state = ALL_HIDDEN();
    this.started = false;
    this.memory.clear();
    if (remembered) this.publish();
  }

  /**
   * [tab] is the open tab (a link or the last visit asked for it): a tab someone is on never vanishes, so if it has not appeared
   * yet it is simply there, without a burst.
   */
  open(tab: ReviewTab): void {
    if (!isRevealTab(tab) || this.state[tab] === 'shown' || this.state[tab] === 'playing') return;
    this.state[tab] = 'shown';
    this.save();
    this.publish();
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

/** The tabs shown so far, kept in this browser per account: a hint about the screen, not data about photos. */
export function browserRevealMemory(account: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage): RevealMemory {
  const key = `${KEY}${account}`;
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
    clear: () => {
      try {
        storage.removeItem(key);
      } catch (error) {
        console.warn('Photo Cleaner: could not forget which tabs were shown', error);
      }
    },
  };
}
