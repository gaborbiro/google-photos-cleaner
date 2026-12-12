import { describe, expect, it } from 'vitest';
import { DAY_MS, installPretendClock, parseDaysAhead, pretendClockBanner } from '../scripts/pretendClock.mjs';

/** A scope of its own with the real Date, so the test runner's own clock is never moved. */
const scope = () => ({ Date } as { Date: DateConstructor });

describe('the pretend clock of local builds', () => {
  it('moves now forward, and leaves dates built from a time or text as they are', () => {
    const s = scope();
    installPretendClock(s, 2 * DAY_MS);
    const before = Date.now();
    const pretend = s.Date.now();
    expect(pretend - before).toBeGreaterThanOrEqual(2 * DAY_MS);
    expect(pretend - before).toBeLessThan(2 * DAY_MS + 1000);
    expect(new s.Date().getTime() - Date.now()).toBeGreaterThanOrEqual(2 * DAY_MS - 1000);
    expect(new s.Date(2026, 11, 12, 9).getTime()).toBe(new Date(2026, 11, 12, 9).getTime());
    expect(new s.Date(1_000).getTime()).toBe(1_000);
    expect(new s.Date('2026-12-12T09:00:00Z').getTime()).toBe(Date.parse('2026-12-12T09:00:00Z'));
  });

  it('still behaves as Date: instanceof, its own methods, Date() as text, UTC and parse', () => {
    const s = scope();
    installPretendClock(s, DAY_MS);
    const d = new s.Date();
    expect(d).toBeInstanceOf(Date);
    expect(d).toBeInstanceOf(s.Date);
    expect(typeof d.toISOString()).toBe('string');
    expect(typeof (s.Date as unknown as () => string)()).toBe('string');
    expect(s.Date.UTC(2026, 0, 1)).toBe(Date.UTC(2026, 0, 1));
    expect(s.Date.parse('2026-01-01T00:00:00Z')).toBe(Date.UTC(2026, 0, 1));
    expect(s.Date.name).toBe('Date');
  });

  it('moves a scope once, however many bundles start with it', () => {
    const s = scope();
    installPretendClock(s, DAY_MS);
    installPretendClock(s, DAY_MS);
    expect(s.Date.now() - Date.now()).toBeLessThan(DAY_MS + 1000);
  });

  it('puts the clock first in a bundle that runs on its own, and nothing for the real time', () => {
    expect(pretendClockBanner(0)).toBe('');
    const s = scope();
    new Function('globalThis', pretendClockBanner(3))(s);
    expect(s.Date.now() - Date.now()).toBeGreaterThanOrEqual(3 * DAY_MS);
  });

  it('takes a whole number of days from 1 to 365, and nothing without the option', () => {
    expect(parseDaysAhead(['--release'])).toBe(0);
    expect(parseDaysAhead(['--days-ahead', '1'])).toBe(1);
    expect(parseDaysAhead(['--days-ahead', '365'])).toBe(365);
    for (const bad of [[], ['0'], ['366'], ['-1'], ['two'], ['1.5']]) {
      expect(() => parseDaysAhead(['--days-ahead', ...bad]), bad.join(' ')).toThrow('--days-ahead needs a whole number');
    }
  });
});
