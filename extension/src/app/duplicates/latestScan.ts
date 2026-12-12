// The latest library scan of an account, as the tabs that queue photos for the trash read it (Search,
// Clutter) and as the shared queueing step checks a selection against it (queueForTrash.ts): classified by
// the shared rules with the current protection choices and the photos the user kept (shared/kept.ts), with the photos
// already approved for the trash.
//
// Not scan/latestClassification.ts: that one keeps one classification at the time of asking for the trash
// queue's batches. The tabs need the scan itself (to build their photos) and the rule for a scan out of date
// (its albums read in full more than a day ago), which is shown as it was when it finished; the queueing step
// refuses one.

import type { InventorySnapshot } from '../scan/model';
import type { IndexedDbInventoryStore } from '../scan/inventoryStore';
import { asFinished, classify, type Classification } from '../scan/report';
import type { IndexedDbPreferences, ProtectionChoices } from '../shared/preferences';
import { loadKept, type KeptBy } from '../shared/kept';
import type { IndexedDbChoicesStore } from '../categories/choices';
import type { IndexedDbReviewStore } from './reviewStore';
import type { MediaKey } from '../../shared/ids';

/** The saved data the latest scan is read from. */
export interface LatestScanStores {
  inventory: IndexedDbInventoryStore;
  review: IndexedDbReviewStore;
  preferences: IndexedDbPreferences;
  /** Read for the kept photos, with [review]'s decisions. */
  choices: IndexedDbChoicesStore;
}

/** Why there is no usable scan: none yet, or the latest one is unfinished. */
export type ScanBlocked = 'NOT_SCANNED' | 'SCAN_UNFINISHED';

export type LatestScan =
  | { blocked: ScanBlocked; protection: ProtectionChoices }
  | {
    blocked: null;
    protection: ProtectionChoices;
    snapshot: InventorySnapshot;
    /**
     * Its albums were read in full more than a day ago (the shared rules' coverage.isStale): proves nothing now.
     * Shown as it was when it finished ([asFinished]); photos queued from it wait for a check for new photos (trash.ts).
     */
    scanOutOfDate: boolean;
    /** When [classification] is of: now, or the scan's finish time when it is out of date. */
    classifiedAtMs: number;
    classification: Classification;
    /** Photos in an active approval (queued for the trash or already there), by media key. */
    approved: ReadonlySet<MediaKey>;
    /** The photos the user kept, with why; [classification] has them protected (KEPT_BY_YOU). */
    kept: ReadonlyMap<MediaKey, KeptBy>;
  };

export async function loadLatestScan(stores: LatestScanStores, account: string, nowMs: number): Promise<LatestScan> {
  const { inventory, review, preferences } = stores;
  const protection = await preferences.protection(account);
  // The last finished scan, even while a newer one is being read: photos queued from it wait for that one (trash.ts).
  const run = await inventory.shownRun(account);
  if (!run) return { blocked: 'NOT_SCANNED', protection };
  const snapshot = await inventory.snapshot(run.id);
  const kept = await loadKept(stores, account);
  const current = classify(snapshot, nowMs, protection, kept);
  const coverage = current.report.coverage;
  if (!coverage.isComplete) return { blocked: 'SCAN_UNFINISHED', protection };
  // An old scan proves nothing now, so every photo would be unknown. It is shown as it was when it
  // finished, and protected photos stay protected; only the trash queue waits for a fresh scan.
  const finished = coverage.isStale ? asFinished(snapshot.run) : null;
  const classifiedAtMs = finished?.atMs ?? nowMs;
  const classification = finished === null ? current : classify(snapshot, finished.atMs, protection, kept, finished.maxAgeMs);
  const approved = new Set((await review.activeDecisions(account)).filter((d) => d.kind === 'APPROVED').flatMap((d) => d.items.map((i) => i.mediaKey)));
  return { blocked: null, protection, snapshot, scanOutOfDate: coverage.isStale, classifiedAtMs, classification, approved, kept };
}
