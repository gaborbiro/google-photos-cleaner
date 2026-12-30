// What the developer page dev-faces.html reads: every duplicate group as if nothing had been decided, with the photos
// trashed from Duplicates put back, so the shared rules choose among what the user chose among. Only reads.

import { IndexedDbAnalysisStore } from '../ai/analysisStore';
import { FACE_MODEL } from '../ai/faces';
import { groupingSettings, reviewQueue, type ActiveDecision, type DuplicateGroup } from '../duplicates/rules';
import { ALL_STATES, IndexedDbReviewStore } from '../duplicates/reviewStore';
import { duplicatesStores, readAnalysed } from '../duplicates/session';
import type { InventoryItem } from '../scan/model';
import { asFinished } from '../scan/report';
import { decisionSource } from '../shared/usageClient';
import type { MediaKey } from '../../shared/ids';
import type { PhotoFaces } from './faceKeepers';

export interface FaceTrialData {
  groups: DuplicateGroup[];
  decisions: ActiveDecision[];
  facts: Map<MediaKey, PhotoFaces>;
}

/** Throws, saying why, when [account]'s library can't be grouped yet. */
export async function loadFaceTrial(account: string, factory: IDBFactory = indexedDB): Promise<FaceTrialData> {
  const stores = duplicatesStores(factory);
  const analysis = new IndexedDbAnalysisStore(factory);
  const review = new IndexedDbReviewStore(factory);
  const run = await stores.inventory.shownRun(account);
  if (!run) throw new Error('Scan this library first: there is no finished scan.');
  const snapshot = await stores.inventory.snapshot(run.id);
  const { settings, photos, vectors } = await readAnalysed(stores, account);
  if (!settings) throw new Error('Let the analysis run first: no photo is analysed yet.');
  const info = new Map(photos.map((p) => [p.mediaKey, p]));
  const decisions = await review.activeDecisions(account);

  const present = new Set(snapshot.items.map((i) => i.mediaKey));
  const approved = new Set(decisions.filter((d) => d.kind === 'APPROVED' && decisionSource(d.groupId) === 'duplicates').map((d) => d.id));
  const trashed: InventoryItem[] = [];
  for (const job of await review.jobs(account, ALL_STATES)) {
    if (!approved.has(job.decisionId) || job.takenAtMs === undefined || present.has(job.mediaKey)) continue;
    present.add(job.mediaKey);
    const { width = null, height = null } = info.get(job.mediaKey) ?? {};
    trashed.push({
      mediaKey: job.mediaKey, dedupKey: job.dedupKey, takenAtMs: job.takenAtMs, takenOffsetMs: null, locationField: null,
      mediaType: 'PHOTO', isFavourite: false, isArchived: false, isOwned: true, width, height, thumbUrl: null,
    });
  }

  // As the scan was when it finished: this page trashes nothing, so an older scan is good enough.
  const finished = asFinished(snapshot.run);
  const choices = await stores.preferences.protection(account);
  const queue = reviewQueue({ ...snapshot, items: [...snapshot.items, ...trashed] }, finished.atMs, photos, vectors, [], groupingSettings(settings.detail), choices, new Map(), finished.maxAgeMs);
  if (queue.blocked) throw new Error('Finish the scan first: the last one is not complete.');

  const faces = new Map((await analysis.faces(FACE_MODEL, account)).map((f) => [f.mediaKey, f.faces]));
  const screenshots = new Set(snapshot.googleScreenshotMediaKeys);
  const facts = new Map<MediaKey, PhotoFaces>(photos.map((p) => [p.mediaKey, {
    sharpness: p.sharpness,
    aspect: p.width && p.height ? p.width / p.height : null,
    faces: faces.get(p.mediaKey) ?? null,
    screenshot: screenshots.has(p.mediaKey),
  }]));
  return { groups: queue.pending, decisions, facts };
}
