// What went wrong in the trash queue, and whether it checks for new photos first, for the banner above the review
// tab's tabs. The queue is shared by Duplicates, Clutter and Search, so this shows whichever tab is open, not inside one of them.

import { INCOMPATIBLE_TEXT } from '../shared/googleProblems';
import { count } from '../shared/format';
import type { TrashQueueStatus } from './trash';

/** What the trash queue's saved jobs say went wrong (read by trashQueueProblems in session.ts). */
export interface TrashQueueProblems {
  /** Google answered in a way Photo Cleaner can't use, and the queue stopped (see StopTrashQueue). */
  stopped: boolean;
  /** Photos that could not be moved to the trash, and the latest one's reason. */
  failed: number;
  failedReason: string | null;
  /** Photos whose restore (after an undo) failed and is being tried again, and the latest one's reason. */
  restoreFailing: number;
  restoreReason: string | null;
  /**
   * Photos whose trashing was undone but that were deleted for good, as Google Photos' trash was emptied, so they can't
   * be restored (DELETED_FOR_GOOD), found in the last [DELETED_FOR_GOOD_SHOWN_MS].
   */
  deletedForGood: number;
}

export const NO_QUEUE_PROBLEMS: TrashQueueProblems = { stopped: false, failed: 0, failedReason: null, restoreFailing: 0, restoreReason: null, deletedForGood: 0 };

/** How long the banner says that photos whose trashing was undone were deleted for good: a week. */
export const DELETED_FOR_GOOD_SHOWN_MS = 7 * 86_400_000;

export const QUEUE_STOPPED_TEXT = `Photos waiting for the trash were not moved. ${INCOMPATIBLE_TEXT}`;
/** Queued photos wait while the queue's own check for new photos runs (trash.ts): Google Photos must stay open. */
export const checkingFirstText = (photos: number) =>
  `Checking for new photos before moving ${count(photos, 'photo', 'photos')} to the trash. Keep Google Photos open until they're in the trash.`;
/** Undone photos that Google Photos' trash no longer had: the user emptied it, and they are gone for good. */
export const deletedForGoodText = (photos: number) => photos === 1
  ? "1 photo whose trashing you undid was deleted for good from Google Photos' trash (it was emptied), so it can't be restored."
  : `${count(photos, 'photo', 'photos')} whose trashing you undid were deleted for good from Google Photos' trash (it was emptied), so they can't be restored.`;
export const QUEUE_UNREADABLE_TEXT = "The trash queue could not be read, so what it is doing isn't shown. Reload this tab to try again.";

/** "(Google Photos accepted the request, but the photo is not in its trash)", without a doubled full stop. */
const reasonOf = (reason: string | null) => (reason === null ? '' : ` (${reason.replace(/\.$/, '')})`);

export interface QueueProblemsView {
  /** One warning each, in the banner above the tabs; empty when nothing is wrong. */
  lines: string[];
}

/** The trash queue's problems as last read (useTrashQueueStatus reads them again whenever the queue changes). */
export class QueueProblemsModel {
  private readonly listeners = new Set<() => void>();
  private problems: TrashQueueProblems = NO_QUEUE_PROBLEMS;
  /** Photos queued while the queue checks for new photos first; 0 when it isn't. */
  private checkingFirst = 0;
  /** Why trashing is paused for everyone (trashPause.ts), or null. */
  private paused: string | null = null;
  private unreadable = false;
  private view: QueueProblemsView = { lines: [] };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): QueueProblemsView => this.view;

  /** The problems and the queue's status were read. */
  set(problems: TrashQueueProblems, status: Pick<TrashQueueStatus, 'counts' | 'checkingFirst' | 'paused' | 'waitingReason'>): void {
    this.problems = problems;
    this.checkingFirst = status.checkingFirst ? status.counts.QUEUED ?? 0 : 0;
    this.paused = status.paused ? status.waitingReason : null;
    this.unreadable = false;
    this.publish();
  }

  /** The queue could not be read: the problems last read stay, and the banner says they may be out of date. */
  readFailed(): void {
    this.unreadable = true;
    this.publish();
  }

  private publish(): void {
    const p = this.problems;
    this.view = {
      lines: [
        ...(this.unreadable ? [QUEUE_UNREADABLE_TEXT] : []),
        ...(this.paused !== null ? [this.paused] : []),
        ...(this.checkingFirst > 0 ? [checkingFirstText(this.checkingFirst)] : []),
        ...(p.stopped ? [QUEUE_STOPPED_TEXT] : []),
        ...(p.failed > 0 ? [`${count(p.failed, 'photo', 'photos')} could not be moved to the trash${reasonOf(p.failedReason)}.`] : []),
        ...(p.restoreFailing > 0
          ? [`${count(p.restoreFailing, 'photo', 'photos')} could not be restored from the trash yet; trying again${reasonOf(p.restoreReason)}.`]
          : []),
        ...(p.deletedForGood > 0 ? [deletedForGoodText(p.deletedForGood)] : []),
      ],
    };
    for (const listener of this.listeners) listener();
  }
}
