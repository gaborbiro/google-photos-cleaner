import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepRun, SAVE_RUN_EVERY_MS } from '../../src/app/engine/runSummary';
import type { AnalysisRunStats } from '../../src/app/shared/runStats';
import { AnalysisStats } from '../../src/app/shared/runStats';
import type { RunEntry } from '../../src/app/shared/problemLog';

describe('a run summary kept while the run goes on', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 18, 20, 29) }));
  afterEach(() => vi.useRealTimers());

  function kept() {
    const saved: RunEntry[] = [];
    const stats = new AnalysisStats();
    const run = keepRun({ saveRun: async (entry) => void saved.push(entry), version: '0.6.21.1', nowMs: () => Date.now() }, 'analysis:a', stats);
    return { saved, stats, run };
  }
  const done = (entry: RunEntry | undefined) => (entry?.stats as AnalysisRunStats | undefined)?.photosDone;

  it('is saved within half a minute with the figures so far, so Copy diagnostics a minute in is not empty', async () => {
    const { saved, stats, run } = kept();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ outcome: 'running', version: '0.6.21.1' });
    expect(done(saved[0])).toBe(0);

    stats.stats.photosDone = 222;
    stats.stats.detail = 140;
    await vi.advanceTimersByTimeAsync(SAVE_RUN_EVERY_MS);
    expect(SAVE_RUN_EVERY_MS).toBeLessThanOrEqual(30_000);
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject({ outcome: 'running', runKey: saved[0]!.runKey, atMs: saved[0]!.startedAtMs + SAVE_RUN_EVERY_MS });
    expect(done(saved[1])).toBe(222);
    expect((saved[1]!.stats as AnalysisRunStats).detail).toBe(140);
    // Each save is a copy: later progress does not change what was saved before.
    expect(done(saved[0])).toBe(0);
    await run.end('completed');
  });

  it('is saved once more with its outcome, and no more after that', async () => {
    const { saved, stats, run } = kept();
    stats.stats.photosDone = 5;
    await run.end('paused');
    expect(saved.at(-1)).toMatchObject({ outcome: 'paused' });
    expect(done(saved.at(-1))).toBe(5);
    const count = saved.length;
    await vi.advanceTimersByTimeAsync(SAVE_RUN_EVERY_MS * 3);
    expect(saved).toHaveLength(count);
  });

  it('brings what changed meanwhile up to date before each save', async () => {
    const saved: RunEntry[] = [];
    const stats = new AnalysisStats();
    let fullSpeed = false;
    const run = keepRun({ saveRun: async (entry) => void saved.push(entry), version: 'v', nowMs: () => Date.now() }, 'analysis:a', stats, async () => {
      stats.stats.fullSpeedNow = fullSpeed;
    });
    await vi.advanceTimersByTimeAsync(0);
    fullSpeed = true;
    await vi.advanceTimersByTimeAsync(SAVE_RUN_EVERY_MS);
    expect((saved[0]!.stats as AnalysisRunStats).fullSpeedNow).toBe(false);
    expect((saved[1]!.stats as AnalysisRunStats).fullSpeedNow).toBe(true);
    await run.end('completed');
  });

  it('a summary that cannot be saved does not stop the run', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const run = keepRun({ saveRun: async () => { throw new Error('disk full'); }, version: 'v', nowMs: () => Date.now() }, 'analysis:a', new AnalysisStats());
    await vi.advanceTimersByTimeAsync(SAVE_RUN_EVERY_MS);
    await expect(run.end('completed')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('Photo Cleaner: could not save the run summary', expect.any(Error));
    warn.mockRestore();
  });
});
