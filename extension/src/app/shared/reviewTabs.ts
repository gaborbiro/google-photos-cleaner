// Which of the review tab's tabs is open, and which were opened: a tab, once opened, stays alive while
// hidden, so its groups, selections and place are kept. The tab last open is remembered in this
// browser. The popup asks for a tab in the address ("#duplicates"), as the page opens or
// while it is open; the request is then taken out of the address, so asking for the same tab again works.

import { REVIEW_TABS, requestedReviewTab, type ReviewTab } from './messages';

/** Where the tab last open is remembered; tests pass their own. */
export interface TabMemory {
  load(): string | null;
  save(tab: ReviewTab): void;
}

export interface ReviewTabsView {
  tab: ReviewTab;
  /** Every tab opened since the page opened, the open one included. */
  opened: ReadonlySet<ReviewTab>;
}

export class ReviewTabs {
  private readonly listeners = new Set<() => void>();
  private current: ReviewTabsView;

  /** Opens on the tab the address [hash] asks for, else the one last open, else Scan. */
  constructor(private readonly memory: TabMemory, hash: string) {
    const saved = memory.load();
    const tab = requestedReviewTab(hash) ?? REVIEW_TABS.find((t) => t === saved) ?? 'scan';
    this.current = { tab, opened: new Set([tab]) };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): ReviewTabsView => this.current;

  /** A click on a tab (or a request for one): it opens, and is remembered. */
  open(next: ReviewTab): void {
    if (next === this.current.tab) return;
    this.current = { tab: next, opened: new Set(this.current.opened).add(next) };
    this.memory.save(next);
    for (const listener of this.listeners) listener();
  }

  /**
   * The address [hash] may ask for a tab: opens it (remembered even when it is the open one). Returns
   * whether the request should now be taken out of the address.
   */
  followAddress(hash: string): boolean {
    const asked = requestedReviewTab(hash);
    if (asked === null) return false;
    this.memory.save(asked);
    this.open(asked);
    return true;
  }
}

const TAB_KEY = 'photo-cleaner.review-tab';

/** The tab last open in this browser, in its local storage; Scan when storage is unavailable. */
export function browserTabMemory(): TabMemory {
  return {
    load() {
      try {
        return localStorage.getItem(TAB_KEY);
      } catch (error) {
        console.warn('Photo Cleaner: could not read which tab was open last', error);
        return null;
      }
    },
    save(tab) {
      try {
        localStorage.setItem(TAB_KEY, tab);
      } catch (error) {
        // Only a convenience: the tab simply isn't remembered.
        console.warn('Photo Cleaner: could not remember the open tab', error);
      }
    },
  };
}
