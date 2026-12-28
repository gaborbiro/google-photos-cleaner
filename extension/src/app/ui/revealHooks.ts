// Feeds the work tabs' appearing (shared/tabReveal.ts) with what the page knows: the jobs, the duplicate groups found and
// whether the Scan tab is shown and visible. The model decides; this only passes it on.

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { CategoriesModel } from '../categories/categoriesModel';
import type { DuplicatesReview } from '../duplicates/reviewModel';
import type { ReviewPageView } from '../shared/jobView';
import type { ReviewTab } from '../shared/messages';
import { browserRevealMemory, revealDue, TabReveal } from '../shared/tabReveal';

const NO_MEMORY = { load: () => new Set<never>(), save: () => {}, loadSeen: () => null, saveSeen: () => {}, clear: () => {} };
const NO_STORE = () => () => {};

/**
 * Whether this page is being looked at: visible (not behind another browser tab or minimised) and in front (the browser is
 * the window in use: a page can be visible behind another program's window, where nobody sees a burst).
 */
function usePageVisible(): boolean {
  return useSyncExternalStore(
    (notify) => {
      document.addEventListener('visibilitychange', notify);
      window.addEventListener('focus', notify);
      window.addEventListener('blur', notify);
      return () => {
        document.removeEventListener('visibilitychange', notify);
        window.removeEventListener('focus', notify);
        window.removeEventListener('blur', notify);
      };
    },
    () => document.visibilityState === 'visible' && document.hasFocus(),
  );
}

/**
 * The reveal for [account]: updated whenever the jobs, the groups found, the open tab or the page's visibility change.
 * While Duplicates hasn't appeared and the analysis runs, its groups are built again each step to find the first one.
 * Returns the model; read its view with [useRevealView].
 */
export function useTabReveal(account: string | null, facts: ReviewPageView['revealFacts'], duplicates: DuplicatesReview | null, categories: CategoriesModel | null, duplicatesStep: number | null, openTab: ReviewTab): TabReveal {
  const reveal = useMemo(
    () => new TabReveal(account === null ? NO_MEMORY : browserRevealMemory(account), { set: (fn, ms) => setTimeout(fn, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) }),
    [account],
  );
  const visible = usePageVisible();
  const groups = useSyncExternalStore(duplicates?.subscribe ?? NO_STORE, () => duplicates?.groupsFound() ?? 0);
  const biggestClutter = useSyncExternalStore(categories?.subscribe ?? NO_STORE, () => categories?.biggestClutterPhotos() ?? 0);
  const firstRun = facts?.firstRun ?? null;
  const analysed = facts?.analysed ?? 0;
  const analysisFinished = facts?.analysisFinished ?? false;
  useEffect(() => {
    if (firstRun === null) return;
    if (firstRun) {
      reveal.reset();
      return;
    }
    reveal.update(revealDue({ analysed, analysisFinished, duplicateGroups: groups, biggestClutter }), openTab === 'scan' && visible, analysisFinished);
  }, [reveal, firstRun, analysed, analysisFinished, groups, biggestClutter, openTab, visible]);
  // A tab someone is on never vanishes.
  useEffect(() => {
    if (firstRun === false) reveal.open(openTab);
  }, [reveal, firstRun, openTab]);
  // Until Duplicates appears, its groups are looked for as the analysis goes.
  const hidden = useSyncExternalStore(reveal.subscribe, () => reveal.getView().state.duplicates === 'hidden');
  useEffect(() => {
    if (hidden && duplicatesStep !== null) duplicates?.buildForReveal();
  }, [hidden, duplicates, duplicatesStep]);
  return reveal;
}

/** The reveal's view, redrawn when it changes. */
export function useRevealView(reveal: TabReveal) {
  return useSyncExternalStore(reveal.subscribe, reveal.getView);
}
