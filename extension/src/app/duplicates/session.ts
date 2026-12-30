// Connects the Duplicates review to the saved data of one account: the latest library scan, the
// analysis (fingerprints, quality, photo facts), the decisions and Google Photos' trash.

import { IndexedDbAnalysisStore, type AnalysisSettings } from '../ai/analysisStore';
import { PREFERRED_DETAIL, SIMILARITY_BREAKS } from '../ai/model';
import { IndexedDbInventoryStore } from '../scan/inventoryStore';
import { LatestClassification } from '../scan/latestClassification';
import { runPageOp } from '../shared/pageOps';
import { IndexedDbPreferences } from '../shared/preferences';
import { browserSizeMemory } from '../shared/photoSize';
import { previewDataUrl } from '../shared/previews';
import { timedPreview } from '../shared/previewTiming';
import { loadKept, type KeptBy } from '../shared/kept';
import { IndexedDbChoicesStore } from '../categories/choices';
import { GoogleTrash, type RunPageOp } from './googleTrash';
import { sharedTrashPause, type TrashPause } from './trashPause';
import { BUILT_VERSION } from '../shared/version';
import { asFinished } from '../scan/report';
import { DELETED_FOR_GOOD_SHOWN_MS, type TrashQueueProblems } from './queueProblems';
import { browserDoneMemory } from './monthProgress';
import type { LoadedQueue, ReviewDeps } from './reviewModel';
import { IndexedDbReviewStore, type TrashJob } from './reviewStore';
import { groupingSettings, reviewQueue, type AnalysedPhoto, type ReviewQueue } from './rules';
import { processTrashQueue, readTrashQueueStatus, type TrashQueueDeps, type TrashQueueStatus } from './trash';
import type { MediaKey } from '../../shared/ids';

/** The saved data the Duplicates review and the trash queue read and write; tests pass their own. */
export interface DuplicatesStores {
  inventory: IndexedDbInventoryStore;
  analysis: IndexedDbAnalysisStore;
  review: IndexedDbReviewStore;
  /** Google Photos' own trash. */
  trash: GoogleTrash;
  /** The developer's switch that pauses trashing for everyone (site/status.json); tests pass their own. */
  pause: TrashPause;
  preferences: IndexedDbPreferences;
  /** Keep and Stop keeping (shared/kept.ts), with Clutter's other choices. */
  choices: IndexedDbChoicesStore;
}

export function duplicatesStores(factory: IDBFactory = indexedDB, run: RunPageOp = runPageOp, pause: TrashPause = sharedTrashPause(BUILT_VERSION)): DuplicatesStores {
  return {
    inventory: new IndexedDbInventoryStore(factory),
    analysis: new IndexedDbAnalysisStore(factory),
    review: new IndexedDbReviewStore(factory),
    trash: new GoogleTrash(run),
    pause,
    preferences: new IndexedDbPreferences(factory),
    choices: new IndexedDbChoicesStore(factory),
  };
}

let shared: DuplicatesStores | null = null;
const sharedStores = () => (shared ??= duplicatesStores());

/** A saved approval or undo needs the offscreen page even when the review tab closes immediately. */
export function wakeTrashQueue(): void {
  void chrome.runtime.sendMessage({ kind: 'app-wake-engine' }).catch((error: unknown) => {
    console.error('Photo Cleaner: could not start the trash queue in the background', error);
  });
}

/** What [loadQueue] reads: the Clutter tab, with stores of its own, reads the moments too. */
type QueueStores = Pick<DuplicatesStores, 'inventory' | 'analysis' | 'review' | 'preferences' | 'choices'>;

/** An account's analysis as the groups are built from it: its settings, and each analysed photo with its fingerprint. */
export interface AnalysedLibrary {
  settings: AnalysisSettings | null;
  photos: AnalysedPhoto[];
  vectors: Float32Array[];
}

export async function readAnalysed({ analysis }: QueueStores, account: string): Promise<AnalysedLibrary> {
  const settings = await analysis.settings(account);
  const embeddings = settings ? await analysis.embeddings(settings.modelKey, account) : [];
  const info = new Map((await analysis.photoInfo(account)).map((i) => [i.mediaKey, i]));
  const photos: AnalysedPhoto[] = embeddings.map((e) => {
    const facts = info.get(e.mediaKey);
    return {
      mediaKey: e.mediaKey,
      sharpness: e.quality.sharpness,
      clipped: e.quality.clippedDark + e.quality.clippedBright,
      analysedAtMs: e.createdAtMs,
      uploadedAtMs: facts?.uploadedAtMs ?? null,
      width: facts?.width ?? null,
      height: facts?.height ?? null,
    };
  });
  return { settings, photos, vectors: embeddings.map((e) => e.vector) };
}

/** [analysed]: the analysis to build from, read now or as read for the last build. */
async function loadQueue(stores: QueueStores, account: string, nowMs: number, analysed: () => Promise<AnalysedLibrary>, decided = true): Promise<LoadedQueue> {
  const { inventory, review, preferences } = stores;
  // The last finished scan, even while a newer one is being read: approvals from it wait for that one (trash.ts).
  const run = await inventory.shownRun(account);
  const snapshot = run ? await inventory.snapshot(run.id) : null;
  const { settings, photos, vectors } = await analysed();
  // [decided] false: as if nothing were decided or kept, so every group is listed.
  const decisions = !decided ? [] : (await review.activeDecisions(account)).map(({ id, groupId, kind, items, members, createdAtMs }) => ({ id, groupId, kind, items, members, createdAtMs }));
  const kept: ReadonlyMap<MediaKey, KeptBy> = !decided ? new Map() : await loadKept(stores, account);
  const choices = await preferences.protection(account);
  const detail = settings?.detail ?? PREFERRED_DETAIL;
  // Where the words for "how close to the keeper" change, at the detail the threshold is for.
  const similarityBreaks = SIMILARITY_BREAKS[detail];
  const queueAt = (atMs: number, maxAgeMs?: number): ReviewQueue =>
    reviewQueue(snapshot, atMs, photos, vectors, decisions, groupingSettings(detail), choices, kept, maxAgeMs);
  const queue = queueAt(nowMs);
  if (queue.blocked !== 'SCAN_STALE') return { ...queue, blocked: queue.blocked, scanOutOfDate: false, similarityBreaks, kept };
  // An old scan proves nothing now, so every photo would be unknown. It is grouped as it was when it
  // finished, and protected photos stay kept; only approving waits for a fresh scan (the trash queue checks again).
  if (snapshot === null) throw new Error('An out-of-date library scan has no snapshot.');
  const finished = asFinished(snapshot.run);
  const asScanned = queueAt(finished.atMs, finished.maxAgeMs);
  if (asScanned.blocked === 'SCAN_STALE') throw new Error('A library scan is out of date even when it finished.');
  return { ...asScanned, blocked: asScanned.blocked, scanOutOfDate: true, similarityBreaks, kept };
}

export function reviewDeps(account: string, stores: DuplicatesStores = sharedStores(), now: () => number = Date.now, wake: () => void = wakeTrashQueue): ReviewDeps {
  // The analysis as read for the last build, for a build after decisions only (ReviewDeps.loadQueue).
  let lastAnalysed: AnalysedLibrary | null = null;
  const analysed = async (reuse: boolean) => (reuse && lastAnalysed) || (lastAnalysed = await readAnalysed(stores, account));
  return {
    loadQueue: (reuseAnalysis = false) => loadQueue(stores, account, now(), () => analysed(reuseAnalysis)),
    record: async (group, kind, items) => {
      // Each photo's taken time goes with its trash job, to find it in the library after a restore (googleTrash.ts).
      const takenAt = new Map(group.members.map((m) => [m.mediaKey, m.takenAtMs]));
      const dated = items.map((item) => {
        const takenAtMs = takenAt.get(item.mediaKey);
        if (takenAtMs === undefined) throw new Error('A photo decided on is not among its group’s photos.');
        return { ...item, takenAtMs };
      });
      await stores.review.recordDecision(account, group.id, kind, dated, group.members.map((m) => m.mediaKey), now());
      if (kind === 'APPROVED') wake();
    },
    undo: async () => {
      const undone = await stores.review.undoLast(account, now());
      if (undone?.kind === 'APPROVED') wake();
      return undone;
    },
    trashedGroups: () => stores.review.trashedGroups(account),
    restore: async (decisionIds) => {
      const undone = await stores.review.undoDecisions(account, decisionIds, now());
      if (undone.length > 0) wake();
      return undone;
    },
    now,
    stopKeeping: (groupId, mediaKey) => stores.choices.record(account, [{ mediaKey, kind: 'unkeep', atMs: now(), context: { tab: 'duplicates', groupId } }]),
    preview: timedPreview('duplicates', (thumbUrl, sizePx) => previewDataUrl(account, thumbUrl, sizePx)),
    groupsLeft: async (count) => stores.review.saveSummary({ account, groupsToReview: count, atMs: now(), protection: await stores.preferences.protection(account) }),
    sizeMemory: browserSizeMemory('photo-cleaner.duplicates-photo-size'),
    doneMemory: browserDoneMemory(account),
  };
}

/**
 * Every moment of near-duplicates in [account]'s library, by the shared grouping rules, decided ones too (as
 * media keys): the Clutter tab keeps each moment's photos together, and the developer clutter page copies a label to a
 * photo's near-duplicates. Empty while the groups can't be built (no finished scan).
 */
export async function duplicateMoments(account: string, stores: QueueStores = sharedStores(), now: () => number = Date.now): Promise<MediaKey[][]> {
  const queue = await loadQueue(stores, account, now(), () => readAnalysed(stores, account), false);
  return queue.blocked ? [] : queue.pending.map((g) => g.members.map((m) => m.mediaKey));
}

/**
 * Works out how many groups [account] has waiting and saves it, so the popup can say so before the
 * review tab is opened (the background page does this when an analysis finishes). Nothing is saved
 * while the groups can't be built (no finished scan).
 */
export async function refreshReviewSummary(account: string, stores: DuplicatesStores = sharedStores(), now: () => number = Date.now): Promise<void> {
  const queue = await loadQueue(stores, account, now(), () => readAnalysed(stores, account));
  if (queue.blocked) return;
  await stores.review.saveSummary({ account, groupsToReview: queue.pending.length, atMs: now(), protection: await stores.preferences.protection(account) });
}

/**
 * The latest library scan, classified with each account's current protection choices and kept photos: worked out
 * once per scan, protection choices and kept photos, not once per batch of the trash queue (scan/latestClassification.ts).
 */
const latestClassifications = new WeakMap<DuplicatesStores, LatestClassification>();

function latestClassification(stores: DuplicatesStores): LatestClassification {
  let latest = latestClassifications.get(stores);
  if (!latest) latestClassifications.set(stores, (latest = new LatestClassification(stores.inventory, stores.preferences, (account) => loadKept(stores, account))));
  return latest;
}

export function trashQueueDeps(account: string, stores: DuplicatesStores = sharedStores(), now: () => number = Date.now, checkForNewPhotos?: () => Promise<void>): TrashQueueDeps {
  return { account, review: stores.review, trash: stores.trash, classify: () => latestClassification(stores).get(account, now()), paused: () => stores.pause.reason(), now, checkForNewPhotos };
}

/**
 * One pass of [account]'s trash queue. [checkForNewPhotos] starts a check when queued photos wait on a scan out of
 * date (the background page passes it; see [TrashQueueDeps.checkForNewPhotos]).
 */
export function trashQueuePass(account: string, stores: DuplicatesStores = sharedStores(), now: () => number = Date.now, checkForNewPhotos?: () => Promise<void>): Promise<TrashQueueStatus> {
  return processTrashQueue(trashQueueDeps(account, stores, now, checkForNewPhotos));
}

/** The queue's saved counts and any scan reason it is waiting, without running it. */
export function trashQueueStatus(account: string, stores: DuplicatesStores = sharedStores(), now: () => number = Date.now): Promise<TrashQueueStatus> {
  return readTrashQueueStatus(trashQueueDeps(account, stores, now));
}

/**
 * What went wrong in [account]'s trash queue, from its saved jobs: a stop, failed sends, restores that keep failing,
 * and restores of photos deleted for good (in the last [DELETED_FOR_GOOD_SHOWN_MS]).
 */
export async function trashQueueProblems(account: string, stores: DuplicatesStores = sharedStores(), now: () => number = Date.now): Promise<TrashQueueProblems> {
  const latestError = (jobs: TrashJob[]) => jobs.reduce<TrashJob | null>((latest, job) => (latest === null || job.updatedAtMs >= latest.updatedAtMs ? job : latest), null)?.lastError ?? null;
  const failed = await stores.review.jobs(account, ['FAILED']);
  // A restore that failed stays requested, with its error, and is tried again.
  const restoreFailing = (await stores.review.jobs(account, ['RESTORE_REQUESTED'])).filter((job) => job.lastError !== null && !job.stoppedReason);
  return {
    stopped: (await stores.review.stoppedTrashReason(account)) !== null,
    failed: failed.length,
    failedReason: latestError(failed),
    restoreFailing: restoreFailing.length,
    restoreReason: latestError(restoreFailing),
    deletedForGood: (await stores.review.jobs(account, ['DELETED_FOR_GOOD'])).filter((job) => job.updatedAtMs > now() - DELETED_FOR_GOOD_SHOWN_MS).length,
  };
}
