// A run's summary in the problem log (Copy diagnostics), kept up to date while the run goes on.

import type { RunEntry, RunOutcome } from '../shared/problemLog';
import type { RunStats } from '../shared/runStats';

/**
 * How often a running run's summary is saved. Copy diagnostics reads the saved summary, so a copy made early in a run
 * showed only the empty one saved at its start while this was 5 minutes (a user's report of 2026-12-18, copied 90 s
 * into the analysis). Each save is one small write.
 */
export const SAVE_RUN_EVERY_MS = 30_000;

export interface RunSummaryDeps {
  saveRun: (run: RunEntry) => Promise<void>;
  version: string;
  nowMs: () => number;
}

/**
 * Keeps the summary of this run of the job [jobId] in the problem log: now, every [SAVE_RUN_EVERY_MS] while it runs
 * ([refresh] first brings what may have changed meanwhile up to date), and once with its outcome.
 */
export function keepRun(deps: RunSummaryDeps, jobId: string, run: { stats: RunStats }, refresh: () => Promise<void> = async () => {}) {
  const startedAtMs = deps.nowMs();
  const save = async (outcome: RunOutcome) => {
    try {
      await refresh();
      await deps.saveRun({ type: 'run', runKey: `${jobId}@${startedAtMs}`, version: deps.version, startedAtMs, atMs: deps.nowMs(), outcome, stats: structuredClone(run.stats) });
    } catch (error) {
      console.warn('Photo Cleaner: could not save the run summary', error);
    }
  };
  const timer = setInterval(() => void save('running'), SAVE_RUN_EVERY_MS);
  void save('running');
  return {
    async end(outcome: RunOutcome): Promise<void> {
      clearInterval(timer);
      await save(outcome);
    },
  };
}

export type KeptRun = ReturnType<typeof keepRun>;
