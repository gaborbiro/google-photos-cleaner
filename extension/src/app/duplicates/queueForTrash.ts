// Queueing a selection for the trash, the one way Search and Clutter do it: every photo is checked again,
// just before it is queued, against a fresh classification of the latest scan with the current protection
// choices and the photos kept now (a kept photo is protected). The trash queue (trash.ts) checks each batch once more
// before sending it.

import type { MediaKey } from '../../shared/ids';
import { loadLatestScan, type LatestScanStores } from './latestScan';

export interface QueuedForTrash {
  /** The photos queued, in the selection's order. */
  queued: MediaKey[];
  /** The rest of the selection, in its order: protected, gone, not a photo or approved elsewhere since. */
  leftOut: MediaKey[];
  /** The approval recorded for [queued]; null when nothing was. */
  decisionId: number | null;
}

/** The empty selection's refusal. */
export const NOTHING_SELECTED = 'Nothing is selected for the trash.';

/**
 * Queues the photos of [mediaKeys] still trashable as one approval under [groupId] (`sweep:<time>`,
 * `category:<id>:<time>`; never 24 hex characters, a duplicate group's), and wakes the queue. A photo is
 * still trashable when the latest scan has it as a photo the shared rules call ELIGIBLE with the current
 * protection choices and the photos kept now, and no other approval has it. Nothing is queued while the scan is unusable
 * (refused with [unusableScanText]). Out of date (its albums read in full more than a day ago, latestScan.ts), the
 * photos are queued as that scan had them, and the trash queue checks for new photos before it sends any (trash.ts).
 */
export async function queueForTrash(
  stores: LatestScanStores,
  account: string,
  mediaKeys: MediaKey[],
  groupId: string,
  nowMs: number,
  wake: () => void,
  unusableScanText: string,
): Promise<QueuedForTrash> {
  if (mediaKeys.length === 0) throw new Error(NOTHING_SELECTED);
  const latest = await loadLatestScan(stores, account, nowMs);
  if (latest.blocked) throw new Error(unusableScanText);
  // On a scan out of date, [latest.classification] is the scan as it was when it finished: the photos it then called
  // trashable are queued, and the trash queue checks for new photos and sends only those a fresh scan still calls so.
  const trashable = new Map(
    latest.classification.items
      .filter((i) => i.mediaType === 'PHOTO' && i.eligibility === 'ELIGIBLE' && !latest.approved.has(i.mediaKey))
      .map((i) => [i.mediaKey, i.dedupKey]),
  );
  const queued = mediaKeys.filter((k) => trashable.has(k));
  const leftOut = mediaKeys.filter((k) => !trashable.has(k));
  if (queued.length === 0) return { queued, leftOut, decisionId: null };
  // Each photo's taken time goes with its trash job, to find it in the library after a restore (googleTrash.ts).
  const takenAt = new Map(latest.snapshot.items.map((i) => [i.mediaKey, i.takenAtMs]));
  const items = [...queued].sort().map((k) => {
    const takenAtMs = takenAt.get(k);
    if (takenAtMs === undefined) throw new Error('A photo the latest scan calls trashable is not in that scan.');
    return { mediaKey: k, dedupKey: trashable.get(k)!, takenAtMs };
  });
  const decisionId = await stores.review.recordDecision(account, groupId, 'APPROVED', items, queued, nowMs);
  wake();
  return { queued, leftOut, decisionId };
}
