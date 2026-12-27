import { describe, expect, it } from 'vitest';
import { LaneTuner } from '../../src/app/scan/laneTuner';

const policy = { albumLanes: 2, albumLanesMax: 4, albumLanesGrowEveryPages: 3 };

describe('how many albums are read at once', () => {
  it('starts at the policy’s number and adds a lane after each run of clean pages, up to the most', () => {
    const t = new LaneTuner(policy);
    expect(t.lanes).toBe(2);
    expect([t.cleanPage(), t.cleanPage(), t.cleanPage()]).toEqual([false, false, true]);
    expect(t.lanes).toBe(3);
    for (let i = 0; i < 3; i++) t.cleanPage();
    expect(t.lanes).toBe(4);
    for (let i = 0; i < 30; i++) expect(t.cleanPage()).toBe(false);
    expect(t.lanes).toBe(4);
    expect(t.summary).toEqual({ startLanes: 2, peakLanes: 4, lanesAdded: 2, backoffs: 0 });
  });

  it('a retry of any kind restarts the run of clean pages', () => {
    const t = new LaneTuner(policy);
    t.cleanPage();
    t.cleanPage();
    t.retried();
    expect([t.cleanPage(), t.cleanPage(), t.cleanPage()]).toEqual([false, false, true]);
  });

  it('a rate limit halves the lanes and they never grow back above that in the run', () => {
    const t = new LaneTuner({ ...policy, albumLanes: 4 });
    t.rateLimited();
    expect(t.lanes).toBe(2);
    for (let i = 0; i < 30; i++) t.cleanPage();
    expect(t.lanes).toBe(2);
    t.rateLimited();
    t.rateLimited();
    expect(t.lanes).toBe(1);
    expect(t.summary).toMatchObject({ startLanes: 4, peakLanes: 4, lanesAdded: 0, backoffs: 2 });
  });

  it('refuses numbers that make no sense', () => {
    expect(() => new LaneTuner({ ...policy, albumLanes: 0 })).toThrow(/albumLanes must/);
    expect(() => new LaneTuner({ ...policy, albumLanesMax: 1 })).toThrow(/albumLanesMax must/);
    expect(() => new LaneTuner({ ...policy, albumLanesGrowEveryPages: 0 })).toThrow(/albumLanesGrowEveryPages must/);
    expect(() => new LaneTuner({ ...policy, albumLanes: 1.5 })).toThrow(/albumLanes must/);
  });
});
