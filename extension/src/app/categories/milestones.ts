// While the analysis runs (an hour for a large library), Clutter is sorted again at milestones, so what the tab shows
// grows with the analysis instead of waiting for its end (the user, 2026-12-27: "milestone Clutter sorting").
// Sorting takes the processor for seconds, and the analysis shares it, so it is not done on every batch.

/** The first sorting, and the least that must be analysed since the last one. */
export const MILESTONE_MIN_PHOTOS = 1_000;

/** Of the whole library, the share that must be analysed since the last sorting, when that is more than the least. */
export const MILESTONE_SHARE = 0.1;

/** Clutter's tab appears when one clutter category first has this many photos (the user, 2026-12-27). */
export const BIG_CATEGORY_PHOTOS = 200;

/** How many newly analysed photos make the next sorting due: a tenth of the library, never under 1,000. */
export function milestoneStep(photosInLibrary: number): number {
  return Math.max(MILESTONE_MIN_PHOTOS, Math.ceil(photosInLibrary * MILESTONE_SHARE));
}

/**
 * Whether the categories should be worked out again now: [analysed] photos are analysed, [sortedCount] were in the
 * last sorting (0 before the first), and the library has [photosInLibrary] photos (0 while not yet read).
 */
export function sortingDue(analysed: number, sortedCount: number, photosInLibrary: number): boolean {
  // The first sorting does not wait for a tenth of the library: it is what makes the tab worth showing.
  if (sortedCount === 0) return analysed >= MILESTONE_MIN_PHOTOS;
  return analysed - sortedCount >= milestoneStep(photosInLibrary);
}
