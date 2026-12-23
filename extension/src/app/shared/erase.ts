// Erasing everything Photo Cleaner saved on this computer, as uninstalling would, while the
// extension stays installed: the browser database (library scans, fingerprints, review progress,
// trash queue, choices), the developer clutter page's own databases (local builds only) and the AI
// model's downloaded files. Or, once the cleaning is done, only the sensitive part (eraseAiData): what the AI worked
// out from the photos and the library scan with its preview addresses, keeping the user's choices. Photos in Google
// Photos are not touched either way.

import { CLUTTER_CACHE_DB_NAME, DB_NAME, LAB_DB_NAME } from './constants';
import { committed, openDatabase, STORES } from './db';
import { PlainError } from './errors';

/** How long to wait for other Photo Cleaner pages to let go of the database. */
const BLOCKED_TIMEOUT_MS = 15_000;

export async function eraseAllData(factory: IDBFactory = indexedDB, cacheStorage: CacheStorage = caches, blockedTimeoutMs = BLOCKED_TIMEOUT_MS): Promise<void> {
  for (const name of [DB_NAME, LAB_DB_NAME, CLUTTER_CACHE_DB_NAME]) await deleteDatabase(factory, name, blockedTimeoutMs);
  for (const name of await cacheStorage.keys()) await cacheStorage.delete(name);
}

type StoreName = (typeof STORES)[keyof typeof STORES];

/**
 * "Erase the AI data, keep my choices" empties these stores: what was worked out from looking at the photos, and the
 * library scan, which holds every photo's preview address (`thumbUrl`, which shows the photo to whoever has it) and
 * the album names. Without the preview addresses nothing can be analysed again, so the scan goes as a whole and the
 * next one starts afresh; its jobs go with it, so no screen shows a scan or an analysis whose data is gone.
 */
export const AI_DATA_STORES: readonly StoreName[] = [
  // What the AI saw: fingerprints (and quality), the faces found, and the upload time and size the analysis copies.
  STORES.fingerprints,
  STORES.faces,
  STORES.photoInfo,
  // The detail chosen by the speed check: only the fingerprints tied the library to it. With them gone the next analysis
  // measures again, so a faster graphics card or browser gets its better detail (kept until 2026-12-23).
  STORES.analysisSettings,
  // How many duplicate groups wait, worked out from the fingerprints (the popup shows it).
  STORES.reviewSummaries,
  // The library scan: its runs, resume points, photos (with their preview addresses), albums (with their names).
  STORES.runs,
  STORES.cursors,
  STORES.items,
  STORES.favourites,
  STORES.archive,
  STORES.googleScreenshots,
  STORES.albums,
  STORES.albumMembers,
  // The scan's and the analysis's progress (a scan or analysis under way stops: the background page is closed first).
  STORES.jobs,
];

/**
 * What it keeps, and why: the user's decisions and settings, none of them worked out from looking at a photo. They
 * name photos by their media key only (Google's identifier, which shows nothing without the signed-in account), which
 * is what keeps a kept photo protected after a new scan (shared/kept.ts).
 */
export const KEPT_STORES: readonly StoreName[] = [
  // Duplicates' decisions (Keep, trashed, skipped): kept photos and review progress, and the trash queue's batches.
  STORES.decisions,
  // The trash queue and its history: Photo Cleaner can still restore what it trashed. Queued photos wait for a new
  // scan and are checked against it before anything is sent (duplicates/trash.ts).
  STORES.trashJobs,
  // Keep and Stop keeping from Clutter and Duplicates, and what was trashed from a category.
  STORES.choices,
  // Protection choices and the automatic analysis limit.
  STORES.preferences,
  // The usage answer and the events kept until it (nothing about photos, by design).
  STORES.usage,
  // The problem log: the structure of Google's answers, never their values (shared/problemLog.ts).
  STORES.problems,
];

/**
 * Erases the AI data (see [AI_DATA_STORES]) in one transaction, so no page ever reads half of it, and the developer
 * clutter page's cache of scores and faces (local builds only). The AI model's files stay in the Cache Storage: they
 * come from the model's publisher, nothing in them is about the user's photos. Pages still connected see the stores
 * empty at once, and start over when told (background/main.ts).
 */
export async function eraseAiData(factory: IDBFactory = indexedDB, blockedTimeoutMs = BLOCKED_TIMEOUT_MS): Promise<void> {
  const db = await openDatabase(factory);
  try {
    const tx = db.transaction([...AI_DATA_STORES], 'readwrite');
    for (const name of AI_DATA_STORES) tx.objectStore(name).clear();
    await committed(tx);
  } finally {
    db.close();
  }
  await deleteDatabase(factory, CLUTTER_CACHE_DB_NAME, blockedTimeoutMs);
}

/**
 * Open connections close by themselves when asked (see openDatabase); one that doesn't (a page of
 * an older version) holds the deletion back, and is reported instead of waited for forever.
 */
function deleteDatabase(factory: IDBFactory, name: string, blockedTimeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    let timer: ReturnType<typeof setTimeout> | undefined;
    request.onsuccess = () => {
      clearTimeout(timer);
      resolve();
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error ?? new Error('The saved data could not be erased'));
    };
    request.onblocked = () => {
      timer ??= setTimeout(
        () => reject(new PlainError('Another Photo Cleaner page is still holding the saved data. Reload your Google Photos tabs and close other Photo Cleaner tabs, then try again.')),
        blockedTimeoutMs,
      );
    };
  });
}
