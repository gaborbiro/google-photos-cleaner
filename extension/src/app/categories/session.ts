// Connects the Categories tab to the saved data of one account: the latest library scan classified by the shared
// protection rules, the analysis's fingerprints and faces, the shipped list and its description fingerprints, the trash queue
// and the choices store.

import { IndexedDbAnalysisStore, type StoredEmbedding, type StoredFaces } from '../ai/analysisStore';
import { FACE_MODEL } from '../ai/faces';
import { IndexedDbReviewStore } from '../duplicates/reviewStore';
import { loadLatestScan } from '../duplicates/latestScan';
import { queueForTrash } from '../duplicates/queueForTrash';
import { duplicateMoments, wakeTrashQueue } from '../duplicates/session';
import { IndexedDbInventoryStore } from '../scan/inventoryStore';
import { classify } from '../scan/report';
import { ALL_PROTECTED, IndexedDbPreferences } from '../shared/preferences';
import { n } from '../shared/format';
import { browserSizeMemory } from '../shared/photoSize';
import { previewDataUrl } from '../shared/previews';
import { timedPreview } from '../shared/previewTiming';
import type { AxisList } from '../search/clutterAxes';
import { ABOUT } from './about';
import type { Batch, CategoriesDeps, CategoriesLibrary, CategoriesPhoto, CategoryTrashResult, PlaceInfo, ProtectionReason } from './categoriesModel';
import { IndexedDbChoicesStore, trashedLabels, type NewChoice } from './choices';
import { SHIPPED, type ShippedList } from './shipped';
import { HARD_TO_SAY, type Place } from './places';
import { sortLibrary } from './sorting';
import type { MediaKey } from '../../shared/ids';

/** The saved data the tab reads and writes; tests pass their own. */
export interface CategoriesStores {
  inventory: IndexedDbInventoryStore;
  analysis: IndexedDbAnalysisStore;
  review: IndexedDbReviewStore;
  preferences: IndexedDbPreferences;
  choices: IndexedDbChoicesStore;
}

export function categoriesStores(factory: IDBFactory = indexedDB): CategoriesStores {
  return {
    inventory: new IndexedDbInventoryStore(factory),
    analysis: new IndexedDbAnalysisStore(factory),
    review: new IndexedDbReviewStore(factory),
    preferences: new IndexedDbPreferences(factory),
    choices: new IndexedDbChoicesStore(factory),
  };
}

/** A batch's group id in the trash queue: `category:<id>:<time>` (a duplicate group's is 24 hex characters, a sweep's `sweep:<time>`). */
export const BATCH_PREFIX = 'category:';

/**
 * Every category and tag [list] can show, in its order, then Hard to say: subjects and settings by their verdict,
 * each tag's clutter forms as tags. Counter-forms (Not a screenshot) never show. Each needs its line for users.
 */
export function placesOf(list: AxisList): PlaceInfo[] {
  const about = (id: string) => {
    const line = ABOUT[id];
    if (line === undefined) throw new Error(`The category ${id} has no line for users in categories/about.ts`);
    return line;
  };
  const shown = list.categories.filter((c) => c.axis !== 'form' || c.verdict === 'clutter');
  return [
    ...shown.map((c): PlaceInfo => ({ id: c.id, label: c.label, about: about(c.id), kind: c.axis === 'form' ? 'tag' : c.verdict })),
    { id: HARD_TO_SAY, label: 'Hard to say', about: about(HARD_TO_SAY), kind: 'hard' },
  ];
}

/** A short fingerprint of what ships (the list and its settings), kept with each choice: equal only when they are. */
export function listVersion(shipped: Pick<ShippedList, 'list' | 'settings'>): string {
  const text = JSON.stringify([shipped.list, shipped.settings]);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b ^ text.charCodeAt(i), 2246822507);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** An account's analysed photos: each one's fingerprint (with its quality) and faces, by media key. */
interface AnalysedPhotos {
  analysed: ReadonlyMap<MediaKey, StoredEmbedding>;
  facesOf: ReadonlyMap<MediaKey, StoredFaces['faces']>;
}

async function readAnalysed({ analysis }: CategoriesStores, account: string): Promise<AnalysedPhotos> {
  const settings = await analysis.settings(account);
  const analysed = new Map((settings ? await analysis.embeddings(settings.modelKey, account) : []).map((e) => [e.mediaKey, e]));
  const facesOf = new Map((await analysis.faces(FACE_MODEL, account)).map((f) => [f.mediaKey, f.faces]));
  return { analysed, facesOf };
}

/** [analysedPhotos]: read only once the scan is usable, as a blocked library needs none. */
async function loadLibrary(stores: CategoriesStores, account: string, nowMs: number, analysedPhotos: () => Promise<AnalysedPhotos>): Promise<CategoriesLibrary> {
  const latest = await loadLatestScan(stores, account, nowMs);
  if (latest.blocked) return { blocked: latest.blocked, scanOutOfDate: false, photos: new Map(), photosInLibrary: 0, protection: latest.protection, kept: new Map() };
  const { snapshot, classification } = latest;
  // With every protection on, at the same time: what would protect the photos a switched-off protection lets through.
  const allOn = classify(snapshot, latest.classifiedAtMs, ALL_PROTECTED, latest.kept);
  const { analysed, facesOf } = await analysedPhotos();
  const classified = new Map(classification.items.map((i) => [i.mediaKey, i]));
  const wouldProtect = new Map(allOn.items.map((i) => [i.mediaKey, i.protectionReasons as ProtectionReason[]]));
  const googleScreenshots = new Set(snapshot.googleScreenshotMediaKeys);
  const photos = new Map<MediaKey, CategoriesPhoto>();
  let photosInLibrary = 0;
  for (const item of snapshot.items) {
    if (item.mediaType !== 'PHOTO') continue;
    photosInLibrary++;
    const embedding = analysed.get(item.mediaKey);
    const faces = facesOf.get(item.mediaKey);
    // Sorted once both parts of its analysis are in: the faces vote for People, as on the developer page.
    if (!embedding || !faces) continue;
    const c = classified.get(item.mediaKey);
    const status = c?.eligibility === 'ELIGIBLE' ? 'trashable' : c?.eligibility === 'PROTECTED' ? 'protected' : 'unknown';
    photos.set(item.mediaKey, {
      mediaKey: item.mediaKey,
      dedupKey: item.dedupKey,
      takenAtMs: item.takenAtMs,
      takenOffsetMs: item.takenOffsetMs,
      thumbUrl: item.thumbUrl,
      vector: embedding.vector,
      faces,
      status,
      protectedBy: status === 'protected' ? (c!.protectionReasons as ProtectionReason[]) : [],
      unprotected: status === 'trashable' ? reasonsWithAllOn(wouldProtect, item.mediaKey) : [],
      approved: latest.approved.has(item.mediaKey),
      googleScreenshot: googleScreenshots.has(item.mediaKey),
      quality: embedding.quality,
    });
  }
  return { blocked: null, scanOutOfDate: latest.scanOutOfDate, photos, photosInLibrary, protection: latest.protection, kept: latest.kept };
}

/**
 * What would protect a photo with every protection on. Both classifications are of the same scan, so every photo has an
 * entry; a missing one is a bug, not "nothing would protect it".
 */
export function reasonsWithAllOn(wouldProtect: ReadonlyMap<string, ProtectionReason[]>, mediaKey: MediaKey): ProtectionReason[] {
  const reasons = wouldProtect.get(mediaKey);
  if (!reasons) throw new Error('A photo of the scan is missing from its classification with every protection on.');
  return reasons;
}

/**
 * Moves the photos to the trash queue as one batch of [place], after checking each again against a fresh
 * classification (duplicates/queueForTrash.ts), as Search's sweep does: one protected, gone or queued elsewhere since is left out, never trashed.
 * Nothing goes while the scan can't be trusted. The batch's photos are recorded as trashed from [place], with its name.
 */
async function trash(stores: CategoriesStores, account: string, place: PlaceInfo, mediaKeys: MediaKey[], list: string, nowMs: number, wake: () => void): Promise<CategoryTrashResult> {
  const result = await queueForTrash(stores, account, mediaKeys, `${BATCH_PREFIX}${place.id}:${nowMs}`, nowMs, wake, UNUSABLE_SCAN);
  const { queued, decisionId } = result;
  if (decisionId === null) return result;
  const trashed: NewChoice[] = queued.map((mediaKey) => ({ mediaKey, kind: 'trashed', atMs: nowMs, context: { place: place.id, list, label: place.label, decisionId } }));
  // The batch is queued whatever happens here; without these records it shows under the category's name of today.
  await stores.choices.record(account, trashed).catch((error: unknown) => console.error('Photo Cleaner: a trashing could not be recorded with its category', error));
  return result;
}

/** The tab's refusal while the latest scan can't be used. */
const UNUSABLE_SCAN = 'The library scan is no longer usable; check for new photos on the Scan tab first.';

async function batches(stores: CategoriesStores, account: string, places: PlaceInfo[]): Promise<Batch[]> {
  const [found, choices] = await Promise.all([stores.review.batches(account, BATCH_PREFIX), stores.choices.all(account)]);
  const labels = trashedLabels(choices);
  const names = new Map(places.map((p) => [p.id, p.label]));
  return found.map(({ decision, states }) => {
    const place = decision.groupId.slice(BATCH_PREFIX.length, decision.groupId.lastIndexOf(':'));
    return {
      decisionId: decision.id,
      place,
      label: labels.get(decision.id) ?? names.get(place) ?? place,
      photos: decision.items.length,
      atMs: decision.createdAtMs,
      undone: decision.undoneAtMs !== null,
      restoring: states.RESTORE_REQUESTED ?? 0,
      restored: states.RESTORED ?? 0,
      deletedForGood: states.DELETED_FOR_GOOD ?? 0,
      cancelled: states.CANCELLED ?? 0,
    };
  });
}

/** The descriptions' fingerprints: the shipped ones, and (once per visit) the text model's for any they lack. */
let described: Promise<Map<string, Float32Array>> | null = null;

async function fingerprintsFor(shipped: ShippedList, embed: CategoriesDeps['embedQuery'], say: (text: string) => void): Promise<Map<string, Float32Array>> {
  const list: AxisList = shipped.list;
  described ??= shipped.fingerprints().catch((error: unknown) => {
    described = null;
    throw error;
  });
  const known = await described;
  const missing = [...new Set(list.categories.flatMap((c) => c.descriptions))].filter((d) => !known.has(d));
  for (const [i, text] of missing.entries()) {
    say(`Getting the categories ready: ${n(i + 1)} of ${n(missing.length)} descriptions (once per visit)…`);
    known.set(text, await embed(text, (f) => say(`Downloading the AI model (once): ${Math.floor(f * 100)}%`)));
  }
  return known;
}

/** The search field's AI model, loaded when the Like box or missing fingerprints need it (search-ai.js). */
type TextModel = { embedQuery(text: string, onProgress: (fraction: number) => void): Promise<Float32Array> };
let textModel: Promise<TextModel> | null = null;

const embedQuery: CategoriesDeps['embedQuery'] = async (text, onProgress) => {
  textModel ??= import(/* @vite-ignore */ chrome.runtime.getURL('search-ai.js')) as Promise<TextModel>;
  return (await textModel).embedQuery(text, onProgress);
};

let shared: CategoriesStores | null = null;

export function categoriesDeps(account: string, stores: CategoriesStores = (shared ??= categoriesStores()), shipped: ShippedList = SHIPPED, now: () => number = Date.now, wake: () => void = wakeTrashQueue): CategoriesDeps {
  const places = placesOf(shipped.list);
  const version = listVersion(shipped);
  // The analysed photos as last read, for a read after decisions only (CategoriesDeps.loadLibrary).
  let lastAnalysed: AnalysedPhotos | null = null;
  const analysedPhotos = async (reuse: boolean) => (reuse && lastAnalysed) || (lastAnalysed = await readAnalysed(stores, account));
  return {
    places,
    listVersion: version,
    loadLibrary: (reuseAnalysis = false) => loadLibrary(stores, account, now(), () => analysedPhotos(reuseAnalysis)),
    sort: async (photos, say): Promise<Place[]> => {
      const fingerprints = await fingerprintsFor(shipped, embedQuery, say);
      return sortLibrary(photos, shipped.list, shipped.settings, fingerprints, (done, of) => say(`Sorting your photos into categories: ${n(done)} of ${n(of)}…`));
    },
    moments: () => duplicateMoments(account, stores, now),
    recordChoices: (choices) => stores.choices.record(account, choices),
    trash: (place, mediaKeys) => trash(stores, account, place, mediaKeys, version, now(), wake),
    undoBatch: async (decisionId) => {
      const undone = await stores.review.undoDecision(account, decisionId, now());
      if (undone?.kind === 'APPROVED') wake();
      return undone !== null;
    },
    batches: () => batches(stores, account, places),
    embedQuery,
    preview: timedPreview('clutter', (thumbUrl, sizePx) => previewDataUrl(account, thumbUrl, sizePx)),
    sizeMemory: browserSizeMemory('photo-cleaner.categories-photo-size'),
    now,
    random: Math.random,
  };
}
