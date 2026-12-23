// Whether the computer should be kept from going to sleep by itself: while a scan, an analysis or trashing is
// getting on. Windows doesn't count a busy graphics card as use, so a laptop left alone to analyse went to sleep
// after its hour (the user, 2026-12-23). The screen may still turn off, and closing the lid still puts it to sleep.
// On battery it may sleep, unless the user chose Full speed.

import type { Job } from '../shared/job';
import type { TrashQueueStatus } from '../duplicates/trash';

/** Trashing counts as getting on this long after its queue last changed: longer than a batch takes. */
export const TRASH_STILL_MS = 2 * 60_000;

/**
 * When the trash queues last got anywhere. A queue that waits (trashing is paused, no Google Photos tab, the scan is
 * unfinished) or keeps failing stays the same from pass to pass, perhaps for days: it must not keep the computer awake.
 */
export class TrashProgress {
  private readonly seen = new Map<string, string>();
  private changedAtMs: number | null = null;

  /** One pass of [account]'s queue is done, leaving [counts]. The first pass only says what there is. */
  passed(account: string, counts: TrashQueueStatus['counts'], nowMs: number): void {
    const now = JSON.stringify(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
    const before = this.seen.get(account);
    if (before !== undefined && before !== now) this.changedAtMs = nowMs;
    this.seen.set(account, now);
  }

  gettingOn(nowMs: number): boolean {
    return this.changedAtMs !== null && nowMs - this.changedAtMs < TRASH_STILL_MS;
  }
}

/** [running]: the jobs the background page has in hand. */
export function shouldStayAwake(running: Job[], trashGettingOn: boolean, onBattery: boolean): boolean {
  if (onBattery) return running.some((job) => job.kind === 'analysis' && job.fullSpeed);
  return running.length > 0 || trashGettingOn;
}