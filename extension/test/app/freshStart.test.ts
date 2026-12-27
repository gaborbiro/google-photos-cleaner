// A fresh start for the AI after a failure before it got anywhere: once per cooldown, never in a loop.

import { describe, expect, it, vi } from 'vitest';
import { FRESH_START_COOLDOWN_MS, takeFreshStart } from '../../src/app/shared/freshStart';

const store = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

describe('takeFreshStart', () => {
  it('is allowed the first time, then not until the cooldown has passed', () => {
    const s = store();
    expect(takeFreshStart(1_000_000, s)).toBe(true);
    expect(takeFreshStart(1_000_000 + FRESH_START_COOLDOWN_MS - 1, s)).toBe(false);
    expect(takeFreshStart(1_000_000 + FRESH_START_COOLDOWN_MS, s)).toBe(true);
  });

  it('a clock that went back does not lock it for good', () => {
    const s = store();
    expect(takeFreshStart(5_000_000, s)).toBe(true);
    expect(takeFreshStart(1_000, s)).toBe(true);
  });

  it('a store that cannot be used means no fresh start, said in the log', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => {} };
    expect(takeFreshStart(1, broken)).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
