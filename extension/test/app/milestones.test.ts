import { describe, expect, it } from 'vitest';
import { milestoneStep, sortingDue } from '../../src/app/categories/milestones';

describe('when Clutter is sorted again while the analysis runs', () => {
  it('a tenth of the library, never under 1,000 photos', () => {
    expect(milestoneStep(0)).toBe(1_000);
    expect(milestoneStep(3_000)).toBe(1_000);
    expect(milestoneStep(10_000)).toBe(1_000);
    expect(milestoneStep(17_275)).toBe(1_728);
    expect(milestoneStep(100_000)).toBe(10_000);
  });

  it('first at 1,000 photos analysed, then each step after the last sorting', () => {
    expect(sortingDue(999, 0, 17_275)).toBe(false);
    expect(sortingDue(1_000, 0, 17_275)).toBe(true);
    expect(sortingDue(2_000, 1_000, 17_275)).toBe(false);
    expect(sortingDue(2_727, 1_000, 17_275)).toBe(false);
    expect(sortingDue(2_728, 1_000, 17_275)).toBe(true);
  });

  it('a small library is sorted at 1,000 and then each further 1,000', () => {
    expect(sortingDue(1_000, 0, 2_500)).toBe(true);
    expect(sortingDue(1_999, 1_000, 2_500)).toBe(false);
    expect(sortingDue(2_000, 1_000, 2_500)).toBe(true);
  });

  it('a library under 1,000 photos is left to the end of the analysis', () => {
    expect(sortingDue(900, 0, 900)).toBe(false);
  });
});
