// When Photo Cleaner keeps the computer from going to sleep by itself: while its work gets on, never while it only waits.

import { describe, expect, it } from 'vitest';
import { NO_ANALYSIS } from '../../src/app/ai/analysis';
import { shouldStayAwake, TRASH_STILL_MS, TrashProgress } from '../../src/app/engine/stayAwake';
import { startAnalysisJob, startScanJob } from '../../src/app/shared/job';

const scan = startScanJob('account-a', 1_000);
const analysis = (fullSpeed: boolean) => ({ ...startAnalysisJob('account-a', 1_000, null, NO_ANALYSIS), fullSpeed });

describe('keeping the computer awake', () => {
  it('plugged in: while a scan, an analysis or trashing gets on, at any speed', () => {
    expect(shouldStayAwake([scan], false, false)).toBe(true);
    expect(shouldStayAwake([analysis(false)], false, false)).toBe(true);
    expect(shouldStayAwake([], true, false)).toBe(true);
    expect(shouldStayAwake([], false, false)).toBe(false);
  });

  it('on battery: only for an analysis at Full speed', () => {
    expect(shouldStayAwake([analysis(true)], false, true)).toBe(true);
    expect(shouldStayAwake([scan, analysis(false)], true, true)).toBe(false);
    expect(shouldStayAwake([], false, true)).toBe(false);
  });
});

describe('whether trashing gets on', () => {
  it('it does while the queue changes, and for a while after', () => {
    const progress = new TrashProgress();
    expect(progress.gettingOn(0)).toBe(false);
    progress.passed('account-a', { QUEUED: 50 }, 1_000);
    progress.passed('account-a', { QUEUED: 25, COMPLETED: 25 }, 3_000);
    expect(progress.gettingOn(3_000 + TRASH_STILL_MS - 1)).toBe(true);
    expect(progress.gettingOn(3_000 + TRASH_STILL_MS)).toBe(false);
  });

  it('a queue that only waits, or keeps failing, does not, however often it is tried', () => {
    const progress = new TrashProgress();
    for (let ms = 0; ms < 10 * TRASH_STILL_MS; ms += 2_000) {
      progress.passed('account-a', { QUEUED: 50 }, ms);
      progress.passed('account-b', { RESTORE_REQUESTED: 1 }, ms);
      expect(progress.gettingOn(ms)).toBe(false);
    }
  });

  it('the same counts in another order are no change', () => {
    const progress = new TrashProgress();
    progress.passed('account-a', { QUEUED: 1, COMPLETED: 2 }, 0);
    progress.passed('account-a', { COMPLETED: 2, QUEUED: 1 }, 1_000);
    expect(progress.gettingOn(1_000)).toBe(false);
  });
});