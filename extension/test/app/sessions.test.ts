// Search and Duplicates wired to the saved data, as the review tab runs them, against the real
// IndexedDB stores (in memory): Search's re-check before a sweep, and the user's protection
// choices reaching every check (the groups, Search, the trash queue).

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as usage from '../../src/app/shared/usageClient';
import { modelKey } from '../../src/app/ai/model';
import { FACE_MODEL } from '../../src/app/ai/faces';
import { duplicateMoments, duplicatesStores, refreshReviewSummary, reviewDeps, trashQueueDeps, trashQueuePass, trashQueueProblems, trashQueueStatus } from '../../src/app/duplicates/session';
import { STATUS_CACHE_MS } from '../../src/app/duplicates/trashPause';
import { INCOMPATIBLE_TEXT } from '../../src/app/shared/googleProblems';
import { CHECKING_FIRST_TEXT, DELETED_FOR_GOOD_TEXT, processTrashQueue } from '../../src/app/duplicates/trash';
import { DELETED_FOR_GOOD_SHOWN_MS } from '../../src/app/duplicates/queueProblems';
import { searchDeps, searchStores } from '../../src/app/search/session';
import type { PlaceInfo } from '../../src/app/categories/categoriesModel';
import { IndexedDbChoicesStore } from '../../src/app/categories/choices';
import { categoriesDeps, type CategoriesStores } from '../../src/app/categories/session';
import { AXIS_LIST, STARTING_AXIS_SETTINGS } from '../../src/app/search/clutterAxes';
import { ALL_PROTECTED } from '../../src/app/shared/preferences';
import { ScanStats } from '../../src/app/shared/runStats';
import { SourceError } from '../../src/app/scan/source';
import { fakeDedupKey, fakeItem, FakeGoogle, FakePhotos, FakeWebsite, NOW, scan, mk, fakeDecisionItem } from './fakes';

/** A unit vector at [degrees]: photos 3° apart are 99.9% similar. */
const at = (degrees: number) => Float32Array.from([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]);
const quality = { sharpness: 100, brightness: 128, clippedDark: 0, clippedBright: 0, width: 256, height: 256 };
const NO_FAVOURITES = { ...ALL_PROTECTED, favourites: false };
afterEach(() => { vi.restoreAllMocks(); });

/**
 * Six photos, scanned and analysed, in one database that both Search and Duplicates use. Photos
 * 0–2 are a burst (near-identical); photo 0 is a favourite.
 */
async function library() {
  const factory = new IDBFactory();
  const search = searchStores(factory);
  const google = new FakeGoogle();
  const website = new FakeWebsite();
  const duplicates = duplicatesStores(factory, google.run, website.pause());
  const source = new FakePhotos(Array.from({ length: 6 }, (_, i) => fakeItem(i, { isFavourite: i === 0 })));
  for (const item of source.library) google.library.set(item.dedupKey, item.takenAtMs);
  await scan(source, search.inventory);
  await search.analysis.saveSettings({ account: 'account-a', detail: 140, modelKey: modelKey(140), measuredPhotosPerSecond: 5, chosenAtMs: NOW });
  const degrees = [0, 2, 4, 60, 120, 180];
  for (const [i, d] of degrees.entries()) {
    await search.analysis.saveEmbedding({ modelKey: modelKey(140), mediaKey: mk(`lib-${i}`), account: 'account-a', vector: at(d), quality, createdAtMs: NOW });
    await search.analysis.saveFaces({ account: 'account-a', model: FACE_MODEL, mediaKey: mk(`lib-${i}`), faces: [] });
  }
  const now = () => NOW;
  const wake = () => {};
  return {
    factory,
    source,
    search: searchDeps('account-a', search, now, wake),
    review: reviewDeps('account-a', duplicates, now, wake),
    queue: trashQueueDeps('account-a', duplicates, now),
    refreshSummary: () => refreshReviewSummary('account-a', duplicates, now),
    queuePass: () => trashQueuePass('account-a', duplicates, now),
    google,
    website,
    stores: search,
    duplicates,
    /** As after a new library scan. */
    rescan: () => scan(source, search.inventory),
  };
}

describe('Search sweeps: checked again just before anything is queued', () => {
  it('queues exactly the selection as one decision', async () => {
    const { search, stores } = await library();
    expect(await search.sweep([mk('lib-4'), mk('lib-3')])).toEqual({ queued: ['lib-4', 'lib-3'], leftOut: [] });
    expect(await stores.review.activeDecisions('account-a')).toMatchObject([
      { groupId: `sweep:${NOW}`, kind: 'APPROVED', items: [{ mediaKey: 'lib-3', dedupKey: fakeDedupKey(3) }, { mediaKey: 'lib-4', dedupKey: fakeDedupKey(4) }] },
    ]);
  });

  it('a photo favourited since the search is left out, never queued; the rest of the sweep goes', async () => {
    const { search, stores, source, rescan } = await library();
    expect((await search.loadLibrary()).photos.get(mk('lib-3'))!.eligible).toBe(true);
    source.library[3] = fakeItem(3, { isFavourite: true });
    source.favourites = [source.library[0]!, source.library[3]!];
    await rescan();
    expect(await search.sweep([mk('lib-3'), mk('lib-4')])).toEqual({ queued: ['lib-4'], leftOut: ['lib-3'] });
    expect(await stores.review.activeDecisions('account-a')).toMatchObject([{ kind: 'APPROVED', items: [{ mediaKey: 'lib-4' }], members: ['lib-4'] }]);
  });

  it('a photo already queued, protected or gone is left out; with nothing left, nothing is recorded', async () => {
    const { search, stores } = await library();
    await search.sweep([mk('lib-3')]);
    expect(await search.sweep([mk('lib-3'), mk('lib-0'), mk('lib-99')])).toEqual({ queued: [], leftOut: ['lib-3', 'lib-0', 'lib-99'] });
    await expect(search.sweep([])).rejects.toThrow('Nothing is selected for the trash.');
    expect(await stores.review.activeDecisions('account-a')).toMatchObject([{ items: [{ mediaKey: 'lib-3' }] }]);
  });

  // Changed on 2026-12-08 at the owner's wish: it used to refuse. What it protects stays: nothing reaches the trash
  // before a fresh scan says it may.
  it('on a scan out of date, which can still be searched, a sweep is queued; the queue checks for new photos and sends only what the fresh scan allows', async () => {
    const { stores, source, duplicates, google } = await library();
    const DAY_LATER = NOW + 25 * 60 * 60 * 1000;
    const dayLater = searchDeps('account-a', stores, () => DAY_LATER, () => {});
    const old = await dayLater.loadLibrary();
    expect(old).toMatchObject({ blocked: null, scanOutOfDate: true });
    expect(old.photos.get(mk('lib-3'))!.eligible).toBe(true);
    expect(old.photos.get(mk('lib-0'))!.eligible).toBe(false); // the favourite stays protected
    expect(await dayLater.sweep([mk('lib-0'), mk('lib-3'), mk('lib-4')])).toEqual({ queued: ['lib-3', 'lib-4'], leftOut: ['lib-0'] });
    // The queue sends nothing on the old scan: it starts a check for new photos.
    let checks = 0;
    const pass = () => trashQueuePass('account-a', duplicates, () => DAY_LATER, async () => { checks++; });
    expect(await pass()).toMatchObject({ counts: { QUEUED: 2 }, checkingFirst: true });
    expect(checks).toBe(1);
    expect(google.trash.size).toBe(0);
    // The check finds lib-4 favourited since: it is never sent.
    source.library[4] = fakeItem(4, { isFavourite: true });
    source.favourites = [source.library[0]!, source.library[4]!];
    await scan(source, stores.inventory, { nowMs: DAY_LATER });
    expect(await pass()).toMatchObject({ counts: { COMPLETED: 1, BLOCKED: 1 }, checkingFirst: false });
    expect([...google.trash]).toEqual([fakeDedupKey(3)]);
    expect(checks).toBe(1);
  });

  it('each photo comes with the quality the scan measured beside its fingerprint (2026-12-04, for Accidental shots)', async () => {
    const { search, stores } = await library();
    const dark = { sharpness: 3, brightness: 6, clippedDark: 0.9, clippedBright: 0, width: 512, height: 384 };
    await stores.analysis.saveEmbedding({ modelKey: modelKey(140), mediaKey: mk('lib-4'), account: 'account-a', vector: at(120), quality: dark, createdAtMs: NOW });
    const photos = (await search.loadLibrary()).photos;
    expect(photos.get(mk('lib-4'))).toMatchObject({ vector: at(120), quality: dark });
    expect(photos.get(mk('lib-3'))!.quality).toEqual(quality);
  });
});

describe('the Categories tab trashes a batch: checked again just before anything is queued', () => {
  const RECEIPTS: PlaceInfo = { id: 'receipts', label: 'Receipts and invoices', about: 'Receipts.', kind: 'clutter' };
  /** The Categories tab on [library]'s database, with a list of two categories (sorting isn't used here). */
  const categoriesOf = (stores: CategoriesStores, now = () => NOW, wake = () => {}) => categoriesDeps('account-a', stores, {
    list: { categories: AXIS_LIST.categories.filter((c) => c.id === 'receipts' || c.id === 'people'), exceptions: [] },
    settings: STARTING_AXIS_SETTINGS.raw,
    fingerprints: async () => new Map(),
  }, now, wake);
  async function withCategories() {
    const lib = await library();
    const stores: CategoriesStores = { ...lib.stores, choices: new IndexedDbChoicesStore(lib.factory) };
    return { ...lib, categoryStores: stores, categories: categoriesOf(stores) };
  }

  // 2026-12-12, at the owner's wish: users saw empty tabs whenever a check for new photos ran.
  it('while a check for new photos reads, every tab shows the last finished scan; what is queued waits for the check, then only what it allows goes', async () => {
    const lib = await withCategories();
    const { google, source, stores } = lib;
    await stores.inventory.createRun('account-a', NOW); // a check under way
    expect(await lib.categories.loadLibrary()).toMatchObject({ blocked: null, scanOutOfDate: false });
    expect(await lib.search.loadLibrary()).toMatchObject({ blocked: null, scanOutOfDate: false });
    const duplicates = await lib.review.loadQueue();
    expect(duplicates).toMatchObject({ blocked: null, scanOutOfDate: false });
    expect(duplicates.pending).toHaveLength(1); // the burst, photos 0–2
    expect(await lib.categories.trash(RECEIPTS, [mk('lib-3')])).toMatchObject({ queued: ['lib-3'] });
    expect(await lib.search.sweep([mk('lib-0'), mk('lib-4')])).toEqual({ queued: ['lib-4'], leftOut: ['lib-0'] });
    // Nothing is sent while the check reads.
    expect(await lib.queuePass()).toMatchObject({ counts: { QUEUED: 2 }, waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true });
    expect(google.trash.size).toBe(0);
    // The check finds lib-4 favourited since: it is never sent.
    source.library[4] = fakeItem(4, { isFavourite: true });
    source.favourites = [source.library[0]!, source.library[4]!];
    await lib.rescan();
    expect(await lib.queuePass()).toMatchObject({ counts: { COMPLETED: 1, BLOCKED: 1 }, checkingFirst: false });
    expect([...google.trash]).toEqual([fakeDedupKey(3)]);
  });

  it('queues the selection as one batch of the category, named as it was then, and wakes the queue', async () => {
    const lib = await withCategories();
    let woken = 0;
    const categories = categoriesOf(lib.categoryStores, () => NOW, () => woken++);
    const result = await categories.trash(RECEIPTS, [mk('lib-4'), mk('lib-3')]);
    expect(result).toMatchObject({ queued: ['lib-4', 'lib-3'], leftOut: [], decisionId: expect.any(Number) });
    expect(woken).toBe(1);
    expect(await lib.stores.review.activeDecisions('account-a')).toMatchObject([
      { groupId: `category:receipts:${NOW}`, kind: 'APPROVED', items: [{ mediaKey: 'lib-3', dedupKey: fakeDedupKey(3) }, { mediaKey: 'lib-4', dedupKey: fakeDedupKey(4) }] },
    ]);
    expect(await categories.batches()).toEqual([
      { decisionId: result.decisionId, place: 'receipts', label: 'Receipts and invoices', photos: 2, atMs: NOW, undone: false, restoring: 0, restored: 0, cancelled: 0, deletedForGood: 0 },
    ]);
    expect((await categories.loadLibrary()).photos.get(mk('lib-3'))).toMatchObject({ approved: true });
  });

  it('a Clutter trashing undone after the trash was emptied says the photos were deleted for good', async () => {
    const lib = await withCategories();
    const categories = categoriesOf(lib.categoryStores, () => NOW, () => {});
    const { decisionId } = await categories.trash(RECEIPTS, [mk('lib-3'), mk('lib-4')]);
    await lib.queuePass();
    lib.google.emptyTrash();
    await categories.undoBatch(decisionId!);
    await lib.queuePass();
    expect(await categories.batches()).toMatchObject([{ decisionId, undone: true, restored: 0, deletedForGood: 2 }]);
  });

  it('each photo comes with the quality the scan measured beside its fingerprint, for the shipped sharpness check', async () => {
    // 2026-12-10: the shipped settings turned the sharpness check on, and the tab, without the quality, failed on every library.
    expect(STARTING_AXIS_SETTINGS.raw.sharpness.forms).not.toEqual([]);
    const { categories, stores } = await withCategories();
    const dark = { sharpness: 3, brightness: 6, clippedDark: 0.9, clippedBright: 0, width: 512, height: 384 };
    await stores.analysis.saveEmbedding({ modelKey: modelKey(140), mediaKey: mk('lib-4'), account: 'account-a', vector: at(120), quality: dark, createdAtMs: NOW });
    const photos = (await categories.loadLibrary()).photos;
    expect(photos.get(mk('lib-4'))).toMatchObject({ vector: at(120), quality: dark });
    expect(photos.get(mk('lib-3'))!.quality).toEqual(quality);
  });

  it('a read after decisions only sees the trashings and keeps, with the fingerprints read last; a full read reads them again', async () => {
    // Reading a large library's fingerprints at each decision froze the review tab for seconds (2026-12-18).
    const { categories, stores } = await withCategories();
    const before = (await categories.loadLibrary()).photos.get(mk('lib-4'))!.vector;
    await stores.analysis.saveEmbedding({ modelKey: modelKey(140), mediaKey: mk('lib-4'), account: 'account-a', vector: at(120), quality, createdAtMs: NOW });
    await categories.trash(RECEIPTS, [mk('lib-3')]);
    await stores.choices.record('account-a', [{ mediaKey: mk('lib-2'), kind: 'keep', atMs: NOW, context: { tab: 'duplicates', groupId: 'g' } }]);
    const decided = (await categories.loadLibrary(true)).photos;
    expect(decided.get(mk('lib-3'))).toMatchObject({ approved: true });
    expect(decided.get(mk('lib-2'))).toMatchObject({ status: 'protected', protectedBy: ['KEPT_BY_YOU'] });
    expect(decided.get(mk('lib-4'))!.vector).toEqual(before);
    expect((await categories.loadLibrary()).photos.get(mk('lib-4'))!.vector).toEqual(at(120));
  });

  it('a protected photo is never queued: favourites, and one favourited since the categories were shown', async () => {
    const { categories, stores, source, rescan } = await withCategories();
    expect((await categories.loadLibrary()).photos.get(mk('lib-0'))).toMatchObject({ status: 'protected', protectedBy: ['FAVOURITE'] });
    expect((await categories.loadLibrary()).photos.get(mk('lib-3'))).toMatchObject({ status: 'trashable' });
    source.library[3] = fakeItem(3, { isFavourite: true });
    source.favourites = [source.library[0]!, source.library[3]!];
    await rescan();
    expect(await categories.trash(RECEIPTS, [mk('lib-0'), mk('lib-3'), mk('lib-4'), mk('lib-99')])).toMatchObject({ queued: ['lib-4'], leftOut: ['lib-0', 'lib-3', 'lib-99'] });
    expect(await stores.review.activeDecisions('account-a')).toMatchObject([{ items: [{ mediaKey: 'lib-4' }], members: ['lib-4'] }]);
    // Nothing left: nothing recorded.
    expect(await categories.trash(RECEIPTS, [mk('lib-0'), mk('lib-4')])).toEqual({ queued: [], leftOut: ['lib-0', 'lib-4'], decisionId: null });
    expect(await stores.review.activeDecisions('account-a')).toHaveLength(1);
  });

  it("knows which photos are in Google's screenshot album from the latest scan; one there is protected as any other", async () => {
    const { categories, stores, source, rescan } = await withCategories();
    expect([...(await categories.loadLibrary()).photos.values()].filter((p) => p.googleScreenshot)).toEqual([]);
    // lib-0 is a favourite.
    source.googleScreenshots = [0, 4].map((i) => ({ mediaKey: mk(`lib-${i}`), dedupKey: fakeDedupKey(i) }));
    await rescan();
    const photos = (await categories.loadLibrary()).photos;
    expect([...photos.values()].filter((p) => p.googleScreenshot).map((p) => p.mediaKey).sort()).toEqual(['lib-0', 'lib-4']);
    expect(photos.get(mk('lib-0'))).toMatchObject({ status: 'protected', protectedBy: ['FAVOURITE'] });
    const SCREENSHOTS: PlaceInfo = { id: 'screenshots', label: 'Screenshots', about: 'Screenshots.', kind: 'tag' };
    expect(await categories.trash(SCREENSHOTS, [mk('lib-0'), mk('lib-4')])).toMatchObject({ queued: ['lib-4'], leftOut: ['lib-0'] });
    expect(await stores.review.activeDecisions('account-a')).toMatchObject([{ items: [{ mediaKey: 'lib-4' }] }]);
  });

  it('with favourite protection off, a favourite can go, and the tab knows what protection would have kept it', async () => {
    const { categories, stores } = await withCategories();
    await stores.preferences.setProtection('account-a', NO_FAVOURITES);
    expect((await categories.loadLibrary()).photos.get(mk('lib-0'))).toMatchObject({ status: 'trashable', unprotected: ['FAVOURITE'] });
    expect(await categories.trash(RECEIPTS, [mk('lib-0')])).toMatchObject({ queued: ['lib-0'], leftOut: [] });
  });

  // Changed on 2026-12-08 at the owner's wish: it used to refuse.
  it('on a scan out of date, a batch is queued as that scan had it; the queue checks for new photos before sending any', async () => {
    const { categoryStores, duplicates, google } = await withCategories();
    const DAY_LATER = NOW + 25 * 60 * 60 * 1000;
    const dayLater = categoriesOf(categoryStores, () => DAY_LATER);
    expect(await dayLater.loadLibrary()).toMatchObject({ blocked: null, scanOutOfDate: true });
    expect(await dayLater.trash(RECEIPTS, [mk('lib-0'), mk('lib-3')])).toMatchObject({ queued: ['lib-3'], leftOut: ['lib-0'] });
    let checks = 0;
    expect(await trashQueuePass('account-a', duplicates, () => DAY_LATER, async () => { checks++; })).toMatchObject({ counts: { QUEUED: 1 }, checkingFirst: true });
    expect(checks).toBe(1);
    expect(google.trash.size).toBe(0);
  });

  it('undo or restore by batch: only that batch, and the queue brings its photos back', async () => {
    const { categories, queuePass, google } = await withCategories();
    const first = (await categories.trash(RECEIPTS, [mk('lib-3')])).decisionId!;
    await queuePass();
    await categories.trash(RECEIPTS, [mk('lib-4')]);
    expect(await categories.undoBatch(first)).toBe(true);
    expect(await categories.undoBatch(first)).toBe(false);
    await queuePass();
    expect([...google.trash]).toEqual([fakeDedupKey(4)]);
    expect((await categories.batches()).map((b) => [b.photos, b.undone, b.restored])).toEqual([[1, false, 0], [1, true, 1]]);
  });
});

describe('Duplicates from a scan more than a day old', () => {
  it('builds the groups as the scan was when it finished, with protected photos kept', async () => {
    const { duplicates } = await library();
    expect(await reviewDeps('account-a', duplicates, () => NOW).loadQueue()).toMatchObject({ blocked: null, scanOutOfDate: false });
    const old = await reviewDeps('account-a', duplicates, () => NOW + 25 * 60 * 60 * 1000).loadQueue();
    expect(old).toMatchObject({ blocked: null, scanOutOfDate: true });
    const members = old.pending[0]!.members;
    expect(members.find((m) => m.mediaKey === 'lib-0')).toMatchObject({ selectable: false, eligibility: 'PROTECTED' });
    expect(members.filter((m) => m.selectable).map((m) => m.mediaKey).sort()).toEqual(['lib-1', 'lib-2']);
  });

  it('an approval is recorded, and the trash queue still waits for a fresh scan, checking for new photos first', async () => {
    const { stores, duplicates, google } = await library();
    const DAY_LATER = NOW + 25 * 60 * 60 * 1000;
    const review = reviewDeps('account-a', duplicates, () => DAY_LATER, () => {});
    const group = (await review.loadQueue()).pending[0]!;
    await review.record(group, 'APPROVED', [{ mediaKey: mk('lib-1'), dedupKey: fakeDedupKey(1) }]);
    expect(await stores.review.activeDecisions('account-a')).toMatchObject([{ kind: 'APPROVED', items: [{ mediaKey: 'lib-1' }] }]);
    const pass = await trashQueuePass('account-a', duplicates, () => DAY_LATER);
    expect(pass).toMatchObject({ waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true });
    expect(google.trash.size).toBe(0);
  });
});

describe('after a quick refresh, trashing rests on the full read its albums come from (2026-12-08)', () => {
  const HOUR = 3_600_000;
  const RECEIPTS: PlaceInfo = { id: 'receipts', label: 'Receipts and invoices', about: 'Receipts.', kind: 'clutter' };
  /** A day after the full read at NOW, but only 13 hours after the check at [CHECKED_AT]. */
  const DAY_AFTER_FULL_READ = NOW + 24 * HOUR + 1;
  const CHECKED_AT = NOW + 11 * HOUR;

  /** [library], checked again 11 hours on: a quick refresh, its unchanged albums carried over from the full read at NOW. */
  async function refreshed() {
    const lib = await library();
    await scan(lib.source, lib.stores.inventory, { nowMs: CHECKED_AT });
    expect(await lib.stores.inventory.latestRun('account-a')).toMatchObject({ status: 'COMPLETED', startedAtMs: CHECKED_AT, basisRunId: expect.any(Number), fullReadStartedAtMs: NOW });
    return lib;
  }

  // Changed on 2026-12-08 at the owner's wish: these used to refuse. Now they queue, and the queue checks for new photos first.
  it('Search: a sweep a day after the full read, though checked 13 hours ago, is queued and waits for a check for new photos', async () => {
    const { stores, duplicates, google } = await refreshed();
    expect(await searchDeps('account-a', stores, () => DAY_AFTER_FULL_READ - 2).loadLibrary()).toMatchObject({ blocked: null, scanOutOfDate: false });
    const later = searchDeps('account-a', stores, () => DAY_AFTER_FULL_READ, () => {});
    const library = await later.loadLibrary();
    expect(library).toMatchObject({ blocked: null, scanOutOfDate: true });
    expect(library.photos.get(mk('lib-3'))!.eligible).toBe(true); // shown as it was when it finished
    expect(await later.sweep([mk('lib-3')])).toMatchObject({ queued: ['lib-3'] });
    expect(await trashQueuePass('account-a', duplicates, () => DAY_AFTER_FULL_READ)).toMatchObject({ checkingFirst: true });
    expect(google.trash.size).toBe(0);
  });

  it('Clutter: a batch is queued the same and waits', async () => {
    const { stores, factory, duplicates, google } = await refreshed();
    const categoryStores: CategoriesStores = { ...stores, choices: new IndexedDbChoicesStore(factory) };
    const later = categoriesDeps('account-a', categoryStores, {
      list: { categories: AXIS_LIST.categories.filter((c) => c.id === 'receipts'), exceptions: [] },
      settings: STARTING_AXIS_SETTINGS.raw,
      fingerprints: async () => new Map(),
    }, () => DAY_AFTER_FULL_READ, () => {});
    expect(await later.loadLibrary()).toMatchObject({ blocked: null, scanOutOfDate: true });
    expect(await later.trash(RECEIPTS, [mk('lib-3')])).toMatchObject({ queued: ['lib-3'] });
    expect(await trashQueuePass('account-a', duplicates, () => DAY_AFTER_FULL_READ)).toMatchObject({ checkingFirst: true });
    expect(google.trash.size).toBe(0);
  });

  it('Duplicates: the groups are shown as the scan finished, protected photos still protected', async () => {
    const { duplicates } = await refreshed();
    const old = await reviewDeps('account-a', duplicates, () => DAY_AFTER_FULL_READ).loadQueue();
    expect(old).toMatchObject({ blocked: null, scanOutOfDate: true });
    expect(old.pending[0]!.members.find((m) => m.mediaKey === 'lib-0')).toMatchObject({ selectable: false, eligibility: 'PROTECTED' });
  });

  it('a check paused and resumed more than a day after the full read is out of date as soon as it finishes, and still shown as it finished', async () => {
    const { source, stores, duplicates, google } = await library();
    source.failure = (op) => (op === 'albums' ? new SourceError('SESSION', 'signed out', 401) : null);
    expect((await scan(source, stores.inventory, { nowMs: NOW + HOUR })).outcome.kind).toBe('paused');
    source.failure = () => null;
    const resumedAt = NOW + 26 * HOUR;
    expect((await scan(source, stores.inventory, { nowMs: resumedAt })).outcome).toEqual({ kind: 'completed' });
    expect(await stores.inventory.latestRun('account-a')).toMatchObject({ finishedAtMs: resumedAt, fullReadStartedAtMs: NOW });
    const queue = await reviewDeps('account-a', duplicates, () => resumedAt).loadQueue();
    expect(queue).toMatchObject({ blocked: null, scanOutOfDate: true });
    expect(queue.pending[0]!.members.filter((m) => m.selectable).map((m) => m.mediaKey).sort()).toEqual(['lib-1', 'lib-2']);
    const search = searchDeps('account-a', stores, () => resumedAt, () => {});
    expect(await search.loadLibrary()).toMatchObject({ blocked: null, scanOutOfDate: true });
    expect(await search.sweep([mk('lib-3')])).toMatchObject({ queued: ['lib-3'] });
    expect(await trashQueuePass('account-a', duplicates, () => resumedAt)).toMatchObject({ checkingFirst: true });
    expect(google.trash.size).toBe(0);
  });

  it('the trash queue: a photo approved after the check waits, starts a check itself, and goes once a check has read every album again', async () => {
    const { stores, duplicates, google, source } = await refreshed();
    expect(await searchDeps('account-a', stores, () => CHECKED_AT, () => {}).sweep([mk('lib-3')])).toMatchObject({ queued: ['lib-3'] });
    let checks = 0;
    const pass = await trashQueuePass('account-a', duplicates, () => DAY_AFTER_FULL_READ, async () => { checks++; });
    expect(pass).toMatchObject({ waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true });
    expect(checks).toBe(1);
    expect(google.trash.size).toBe(0);
    // Check for new photos: a full read now, so the queue carries on.
    const stats = new ScanStats();
    await scan(source, stores.inventory, { stats, nowMs: DAY_AFTER_FULL_READ });
    expect(stats.stats.read?.kind).toBe('full read');
    const after = await trashQueuePass('account-a', duplicates, () => DAY_AFTER_FULL_READ + 60_000);
    expect(after.waitingReason).toBeNull();
    expect([...google.trash]).toEqual([fakeDedupKey(3)]);
  });
});

describe('what was trashed from Duplicates is restored by month', () => {
  it('lists only Duplicates’ groups; restoring brings the photos back in Google Photos and the group to review', async () => {
    const { review, search, queuePass, google } = await library();
    const group = (await review.loadQueue()).pending[0]!;
    const proposed = group.members.filter((m) => m.role === 'PROPOSED');
    await review.record(group, 'APPROVED', proposed);
    await search.sweep([mk('lib-4')]); // Search's trashing is not listed here, nor restored
    await queuePass();
    expect(google.trash.size).toBe(3);
    const [trashed, ...more] = await review.trashedGroups();
    expect(more).toEqual([]);
    expect(trashed).toMatchObject({ photos: 2, atMs: NOW, takenAtMs: Math.max(...proposed.map((m) => m.takenAtMs)) });
    expect((await review.loadQueue()).pending).toEqual([]);
    expect(await review.restore([trashed!.decisionId])).toHaveLength(1);
    expect(await review.restore([trashed!.decisionId])).toEqual([]); // once only
    await queuePass();
    expect([...google.trash]).toEqual([fakeDedupKey(4)]);
    expect(await review.trashedGroups()).toEqual([]);
    expect((await review.loadQueue()).pending.map((g) => g.id)).toEqual([group.id]);
  });

  it('a photo refused before it was sent is not counted, and one not sent yet is only cancelled', async () => {
    const { review, stores, queuePass, google } = await library();
    const group = (await review.loadQueue()).pending[0]!;
    await review.record(group, 'APPROVED', group.members.filter((m) => m.role === 'PROPOSED'));
    const [refused] = await stores.review.jobs('account-a', ['QUEUED']);
    await stores.review.transition(refused!.id, 'QUEUED', 'BLOCKED', 'No longer eligible', NOW);
    const [trashed] = await review.trashedGroups();
    expect(trashed!.photos).toBe(1);
    await review.restore([trashed!.decisionId]);
    await queuePass();
    expect(google.trash.size).toBe(0);
    expect(await stores.review.jobs('account-a', ['CANCELLED'])).toHaveLength(2);
  });
});

describe('building the groups again after decisions', () => {
  it('sees the decisions with the fingerprints read last; a full build reads them again', async () => {
    // Reading a large library's fingerprints at each trashing in Clutter or Search froze the review tab for seconds (2026-12-18).
    const { review, stores } = await library();
    const members = async (reuse?: boolean) => (await review.loadQueue(reuse)).pending.map((g) => g.members.map((m) => m.mediaKey).sort());
    expect(await members()).toEqual([['lib-0', 'lib-1', 'lib-2']]);
    // lib-2 analysed again, far from the burst.
    await stores.analysis.saveEmbedding({ modelKey: modelKey(140), mediaKey: mk('lib-2'), account: 'account-a', vector: at(90), quality, createdAtMs: NOW });
    expect(await members(true)).toEqual([['lib-0', 'lib-1', 'lib-2']]);
    expect(await members()).toEqual([['lib-0', 'lib-1']]);
    const group = (await review.loadQueue(true)).pending[0]!;
    await stores.review.recordDecision('account-a', group.id, 'KEPT', [], group.members.map((m) => m.mediaKey), NOW);
    expect(await members(true)).toEqual([]);
  });
});

describe('the moments of near-duplicates, for copying labels on the developer clutter page', () => {
  it('lists every moment by the shared grouping rules, decided ones too', async () => {
    const { duplicates, stores, review } = await library();
    const queue = await review.loadQueue();
    await stores.review.recordDecision('account-a', queue.pending[0]!.id, 'KEPT', [], queue.pending[0]!.members.map((m) => m.mediaKey), NOW);
    expect((await review.loadQueue()).pending).toEqual([]);
    const moments = await duplicateMoments('account-a', duplicates, () => NOW);
    expect(moments.map((m) => [...m].sort())).toEqual([['lib-0', 'lib-1', 'lib-2']]);
  });

  it('lists none before a scan', async () => {
    expect(await duplicateMoments('account-a', duplicatesStores(new IDBFactory()), () => NOW)).toEqual([]);
  });

  it('the Clutter tab reads the same moments through its own stores, decided ones too, to keep their photos together', async () => {
    const lib = await library();
    const queue = await lib.review.loadQueue();
    await lib.stores.review.recordDecision('account-a', queue.pending[0]!.id, 'KEPT', [], queue.pending[0]!.members.map((m) => m.mediaKey), NOW);
    const categories = categoriesDeps('account-a', { ...lib.stores, choices: new IndexedDbChoicesStore(lib.factory) }, { list: AXIS_LIST, settings: STARTING_AXIS_SETTINGS.raw, fingerprints: async () => new Map() }, () => NOW);
    expect((await categories.moments()).map((m) => [...m].sort())).toEqual([['lib-0', 'lib-1', 'lib-2']]);
  });
});

describe('protection choices reach every check', () => {
  it('Duplicates: a favourite is protected until favourites are unticked', async () => {
    const { review, stores } = await library();
    const keeperOf = async () => (await review.loadQueue()).pending[0]!.members.find((m) => m.mediaKey === 'lib-0')!;
    expect(await keeperOf()).toMatchObject({ selectable: false, eligibility: 'PROTECTED', protectionReasons: ['FAVOURITE'] });
    await stores.preferences.setProtection('account-a', NO_FAVOURITES);
    expect(await keeperOf()).toMatchObject({ selectable: true, eligibility: 'ELIGIBLE' });
  });

  it('Search: a favourite can be swept only while favourites are unticked', async () => {
    const { search, stores } = await library();
    expect((await search.loadLibrary()).photos.get(mk('lib-0'))!.eligible).toBe(false);
    expect(await search.sweep([mk('lib-0')])).toEqual({ queued: [], leftOut: ['lib-0'] });
    expect(await stores.review.activeDecisions('account-a')).toEqual([]);
    await stores.preferences.setProtection('account-a', NO_FAVOURITES);
    expect((await search.loadLibrary()).photos.get(mk('lib-0'))!.eligible).toBe(true);
    expect(await search.sweep([mk('lib-0')])).toEqual({ queued: ['lib-0'], leftOut: [] });
  });

  it('the trash queue: ticking favourites again blocks a queued favourite; it is never sent', async () => {
    const { search, stores, queue } = await library();
    await stores.preferences.setProtection('account-a', NO_FAVOURITES);
    await search.sweep([mk('lib-0'), mk('lib-3')]);
    await stores.preferences.setProtection('account-a', ALL_PROTECTED);
    await processTrashQueue(queue);
    expect(await stores.review.jobs('account-a', ['BLOCKED'])).toMatchObject([{ mediaKey: 'lib-0', lastError: 'No longer eligible (PROTECTED)' }]);
    expect(await queue.trash.inTrash('account-a', [fakeDedupKey(0), fakeDedupKey(3)])).toEqual(new Map([[fakeDedupKey(0), false], [fakeDedupKey(3), true]]));
  });
});

describe('a photo kept by you (shared/kept.ts) reaches every check', () => {
  const clutterKeep = (mediaKey: string, atMs = NOW) => ({ mediaKey: mk(mediaKey), kind: 'keep' as const, atMs, context: { tab: 'clutter' as const, place: 'receipts', list: 'v1', where: 'review' as const } });
  const keepIt = (lib: Awaited<ReturnType<typeof library>>, mediaKey: string, atMs = NOW) => lib.stores.choices.record('account-a', [clutterKeep(mediaKey, atMs)]);

  it('Search: a kept photo is never offered, and its sweep refuses it; once no longer kept, it can go', async () => {
    const lib = await library();
    await keepIt(lib, 'lib-3', NOW - 1); // before the Stop keeping below (at the same moment, a keep wins)
    expect((await lib.search.loadLibrary()).photos.get(mk('lib-3'))!.eligible).toBe(false);
    expect(await lib.search.sweep([mk('lib-3'), mk('lib-4')])).toEqual({ queued: ['lib-4'], leftOut: ['lib-3'] });
    await lib.review.stopKeeping('g', mk('lib-3')); // Duplicates' Stop keeping: for every tab
    expect((await lib.search.loadLibrary()).photos.get(mk('lib-3'))!.eligible).toBe(true);
    expect(await searchDeps('account-a', lib.stores, () => NOW + 1, () => {}).sweep([mk('lib-3')])).toEqual({ queued: ['lib-3'], leftOut: [] });
  });

  it('Clutter: a kept photo is protected, kept by you, even with every protection off, and its trashing refuses it', async () => {
    const lib = await library();
    await lib.stores.preferences.setProtection('account-a', { favourites: false, albums: false, archived: false });
    await keepIt(lib, 'lib-3');
    const categories = categoriesDeps('account-a', { ...lib.stores, choices: new IndexedDbChoicesStore(lib.factory) }, {
      list: { categories: AXIS_LIST.categories.filter((c) => c.id === 'receipts'), exceptions: [] },
      settings: STARTING_AXIS_SETTINGS.raw,
      fingerprints: async () => new Map(),
    }, () => NOW, () => {});
    const loaded = await categories.loadLibrary();
    expect(loaded.photos.get(mk('lib-3'))).toMatchObject({ status: 'protected', protectedBy: ['KEPT_BY_YOU'] });
    expect(loaded.kept).toEqual(new Map([['lib-3', 'clutter']]));
    const receipts: PlaceInfo = { id: 'receipts', label: 'Receipts', about: 'Receipts.', kind: 'clutter' };
    expect(await categories.trash(receipts, [mk('lib-3'), mk('lib-4')])).toMatchObject({ queued: ['lib-4'], leftOut: ['lib-3'] });
  });

  it('the trash queue: a photo kept after it was queued is blocked on the next batch, never sent', async () => {
    const lib = await library();
    const clock = { ms: NOW };
    const pass = () => processTrashQueue({ ...trashQueueDeps('account-a', lib.duplicates, () => clock.ms), batchSize: 1 });
    await lib.search.sweep([mk('lib-3'), mk('lib-4')]);
    await pass(); // sends lib-3
    await keepIt(lib, 'lib-4', NOW + 1);
    await pass();
    expect((await lib.stores.review.jobs('account-a', ['BLOCKED'])).map((j) => [j.mediaKey, j.lastError])).toEqual([['lib-4', 'No longer eligible (PROTECTED)']]);
    expect([...lib.google.trash]).toEqual([fakeDedupKey(3)]);
  });

  it('Duplicates: approving a group keeps the copy left behind, in every tab; undoing the approval lets it go again', async () => {
    const lib = await library();
    await lib.stores.preferences.setProtection('account-a', NO_FAVOURITES);
    const group = (await lib.review.loadQueue()).pending[0]!;
    expect(group.members.map((m) => m.mediaKey)).toEqual(['lib-0', 'lib-1', 'lib-2']);
    await lib.stores.review.recordDecision('account-a', group.id, 'APPROVED', [1, 2].map((i) => fakeDecisionItem(i)), [mk('lib-0'), mk('lib-1'), mk('lib-2')], NOW);
    expect((await lib.review.loadQueue()).kept).toEqual(new Map([['lib-0', 'leftBehind']]));
    expect((await lib.search.loadLibrary()).photos.get(mk('lib-0'))!.eligible).toBe(false);
    expect(await lib.search.sweep([mk('lib-0')])).toEqual({ queued: [], leftOut: ['lib-0'] });
    await lib.stores.review.undoLast('account-a', NOW + 1);
    expect((await lib.search.loadLibrary()).photos.get(mk('lib-0'))!.eligible).toBe(true);
  });

  it('Duplicates: Keep these keeps every photo of the group, in every tab', async () => {
    const lib = await library();
    const group = (await lib.review.loadQueue()).pending[0]!;
    await lib.stores.review.recordDecision('account-a', group.id, 'KEPT', [], group.members.map((m) => m.mediaKey), NOW);
    const photos = (await lib.search.loadLibrary()).photos;
    expect([mk('lib-0'), mk('lib-1'), mk('lib-2')].map((k) => photos.get(k)!.eligible)).toEqual([false, false, false]);
    expect(photos.get(mk('lib-3'))!.eligible).toBe(true);
  });

});
describe('the trash queue checks batches against one classification per scan and protection choices', () => {
  /** The queue as the background page runs it, one photo per batch, with a clock the test moves. */
  function oneAtATime(lib: Awaited<ReturnType<typeof library>>) {
    const clock = { ms: NOW };
    const deps = { ...trashQueueDeps('account-a', lib.duplicates, () => clock.ms), batchSize: 1 };
    return { clock, pass: () => processTrashQueue(deps) };
  }
  const blocked = async (lib: Awaited<ReturnType<typeof library>>) =>
    (await lib.stores.review.jobs('account-a', ['BLOCKED'])).map((j) => [j.mediaKey, j.lastError]);

  it('reads and classifies the scan once for every batch, not once per batch', async () => {
    const lib = await library();
    const { pass } = oneAtATime(lib);
    await lib.search.sweep([mk('lib-3'), mk('lib-4'), mk('lib-5')]);
    const snapshots = vi.spyOn(lib.duplicates.inventory, 'snapshot');
    for (let i = 0; i < 3; i++) await pass();
    expect(lib.google.changes()).toEqual([3, 4, 5].map((i) => `moveToTrash: ${fakeDedupKey(i)}`));
    expect(snapshots).toHaveBeenCalledTimes(1);
  });

  it('a protection choice changed between batches is honoured on the next batch (Search)', async () => {
    const lib = await library();
    const { pass } = oneAtATime(lib);
    await lib.stores.preferences.setProtection('account-a', NO_FAVOURITES);
    await lib.search.sweep([mk('lib-3')]);
    await lib.search.sweep([mk('lib-0')]); // the favourite, queued while favourites were unticked
    await pass(); // sends lib-3, with favourites unticked
    await lib.stores.preferences.setProtection('account-a', ALL_PROTECTED);
    await pass();
    expect(await blocked(lib)).toEqual([['lib-0', 'No longer eligible (PROTECTED)']]);
    expect([...lib.google.trash]).toEqual([fakeDedupKey(3)]);
  });

  it('unticking a protection between batches is honoured too: the classification is worked out again', async () => {
    const lib = await library();
    const { pass } = oneAtATime(lib);
    await lib.search.sweep([mk('lib-3')]);
    await pass();
    const snapshots = vi.spyOn(lib.duplicates.inventory, 'snapshot');
    await lib.stores.preferences.setProtection('account-a', NO_FAVOURITES);
    await lib.search.sweep([mk('lib-0')]);
    await pass();
    expect(snapshots).toHaveBeenCalledTimes(1);
    expect([...lib.google.trash].sort()).toEqual([fakeDedupKey(0), fakeDedupKey(3)]);
  });

  it('a new scan between batches is honoured on the next batch: a photo favourited since is never sent (Categories)', async () => {
    const lib = await library();
    const { pass } = oneAtATime(lib);
    const categories = categoriesDeps('account-a', { ...lib.stores, choices: new IndexedDbChoicesStore(lib.factory) }, {
      list: { categories: AXIS_LIST.categories.filter((c) => c.id === 'receipts'), exceptions: [] },
      settings: STARTING_AXIS_SETTINGS.raw,
      fingerprints: async () => new Map(),
    }, () => NOW, () => {});
    const RECEIPTS: PlaceInfo = { id: 'receipts', label: 'Receipts and invoices', about: 'Receipts.', kind: 'clutter' };
    expect(await categories.trash(RECEIPTS, [mk('lib-3'), mk('lib-4')])).toMatchObject({ queued: ['lib-3', 'lib-4'] });
    await pass(); // sends lib-3
    lib.source.library[4] = fakeItem(4, { isFavourite: true });
    lib.source.favourites = [lib.source.library[0]!, lib.source.library[4]!];
    await lib.rescan();
    await pass();
    expect(await blocked(lib)).toEqual([['lib-4', 'No longer eligible (PROTECTED)']]);
    expect([...lib.google.trash]).toEqual([fakeDedupKey(3)]);
  });

  it('a new scan between batches is honoured on the next batch: a photo gone from the library is never sent (Duplicates)', async () => {
    const lib = await library();
    const { pass } = oneAtATime(lib);
    const group = (await lib.review.loadQueue()).pending[0]!;
    await lib.review.record(group, 'APPROVED', [1, 2].map((i) => ({ mediaKey: mk(`lib-${i}`), dedupKey: fakeDedupKey(i) })));
    await pass(); // sends lib-1
    lib.source.library.splice(2, 1);
    await lib.rescan();
    await pass();
    expect(await blocked(lib)).toEqual([['lib-2', 'No longer in the library']]);
    expect([...lib.google.trash]).toEqual([fakeDedupKey(1)]);
  });

  it('a scan that grows out of date between batches is not trusted: the queue waits for a fresh one', async () => {
    const lib = await library();
    const { pass, clock } = oneAtATime(lib);
    await lib.search.sweep([mk('lib-3'), mk('lib-4')]);
    await pass();
    clock.ms = NOW + 25 * 60 * 60 * 1000;
    expect(await pass()).toMatchObject({ waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true });
    expect([...lib.google.trash]).toEqual([fakeDedupKey(3)]);
  });

  it('a scan still being read is never kept, as it changes while it reads: the queue waits until it is finished', async () => {
    const lib = await library();
    const { pass } = oneAtATime(lib);
    await lib.search.sweep([mk('lib-3'), mk('lib-4')]);
    await pass();
    await lib.stores.inventory.createRun('account-a', NOW);
    const snapshots = vi.spyOn(lib.duplicates.inventory, 'snapshot');
    // A scan being read is a check for new photos under way: the banner says the photos wait for it.
    for (let i = 0; i < 2; i++) expect(await pass()).toMatchObject({ waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true });
    expect(snapshots).toHaveBeenCalledTimes(2);
    expect([...lib.google.trash]).toEqual([fakeDedupKey(3)]);
  });
});

describe('the count of groups waiting, for the popup', () => {
  it('is worked out after an analysis and with the choices it was built with; nothing while blocked', async () => {
    const { stores, refreshSummary } = await library();
    await refreshSummary();
    expect(await stores.review.summary('account-a')).toEqual({ account: 'account-a', groupsToReview: 1, atMs: NOW, protection: ALL_PROTECTED });

    const later = searchStores(new IDBFactory());
    await refreshReviewSummary('account-a', { ...duplicatesStores(new IDBFactory()), review: later.review }, () => NOW);
    expect(await later.review.summary('account-a')).toBeNull(); // no scan: the groups can't be built
  });
});

describe("Google Photos' trash", () => {
  it('usage distinguishes approval from verified outcomes, preserves Search provenance, and does not count idle queue polls', async () => {
    const { search, review, queuePass } = await library();
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    await search.sweep([mk('lib-3'), mk('lib-4')]);
    expect(events.mock.calls.map(([event]) => event)).toEqual([{ name: 'trash_approved', params: { source: 'search' } }]);
    await queuePass();
    const results = events.mock.calls.filter(([event]) => event.name === 'trash_result');
    expect(results.map(([event]) => event)).toEqual(Array(2).fill({ name: 'trash_result', params: { source: 'search', result: 'confirmed' } }));
    expect(new Set(results.map(([, receipt]) => receipt)).size).toBe(1); // sender emits once per decision/outcome
    const count = events.mock.calls.length;
    await queuePass();
    expect(events).toHaveBeenCalledTimes(count);
    await review.undo();
    await queuePass();
    expect(events.mock.calls.map(([event]) => event)).toContainEqual({ name: 'undo_used', params: { source: 'search' } });
    expect(events.mock.calls.map(([event]) => event)).toContainEqual({ name: 'trash_result', params: { source: 'search', result: 'restored' } });
    expect(JSON.stringify(events.mock.calls.map(([event]) => event))).not.toMatch(/account-a|lib-|dedup|sweep:/);
  });

  it('a protection recheck that refuses all selected photos never claims a usage approval', async () => {
    const { search, queuePass, google } = await library();
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    expect(await search.sweep([mk('lib-0')])).toEqual({ queued: [], leftOut: ['lib-0'] });
    await queuePass();
    expect(events).not.toHaveBeenCalled();
    expect(google.changes()).toEqual([]);
  });

  it('approved photos go there; undo brings them back', async () => {
    const { search, review, queuePass, google } = await library();
    await search.sweep([mk('lib-3'), mk('lib-4')]);
    expect(await queuePass()).toMatchObject({ counts: { COMPLETED: 2 } });
    expect(google.changes()).toEqual([`moveToTrash: ${fakeDedupKey(3)},${fakeDedupKey(4)}`]);
    expect([...google.trash].sort()).toEqual([fakeDedupKey(3), fakeDedupKey(4)]);

    await review.undo();
    expect(await queuePass()).toMatchObject({ counts: { RESTORED: 2 } });
    expect(google.trash.size).toBe(0);
    expect(google.changes()).toEqual([`moveToTrash: ${fakeDedupKey(3)},${fakeDedupKey(4)}`, `restoreFromTrash: ${fakeDedupKey(3)},${fakeDedupKey(4)}`]);
    // Back in the library, read where they were taken: that is what counts as restored.
    expect([fakeDedupKey(3), fakeDedupKey(4)].every((k) => google.library.has(k))).toBe(true);
  });

  it("undone after the user emptied Google Photos' trash: deleted for good, said so, never restored nor tried again", async () => {
    const { search, review, queuePass, google, duplicates } = await library();
    await search.sweep([mk('lib-3'), mk('lib-4')]);
    await queuePass();
    google.emptyTrash();

    await review.undo();
    expect(await queuePass()).toMatchObject({ counts: { DELETED_FOR_GOOD: 2 } });
    expect(await duplicates.review.jobs('account-a', ['DELETED_FOR_GOOD'])).toMatchObject([{ lastError: DELETED_FOR_GOOD_TEXT }, { lastError: DELETED_FOR_GOOD_TEXT }]);
    expect(await trashQueueProblems('account-a', duplicates, () => NOW)).toMatchObject({ restoreFailing: 0, deletedForGood: 2 });
    // Final: nothing more is sent.
    const sent = google.changes().length;
    await queuePass();
    expect(google.changes()).toHaveLength(sent);
    // The banner says it for a week, then lets it go.
    expect(await trashQueueProblems('account-a', duplicates, () => NOW + DELETED_FOR_GOOD_SHOWN_MS)).toMatchObject({ deletedForGood: 0 });
  });

  it("a trashing left uncertain whose photo the user then deleted for good is done, not sent again", async () => {
    const { search, queuePass, google, duplicates } = await library();
    await search.sweep([mk('lib-3')]);
    // The page closed while sending: the request had done its work, and the user emptied the trash before the queue
    // checked again, so the photo is in neither the library nor the trash.
    await duplicates.review.transition((await duplicates.review.jobs('account-a', ['QUEUED']))[0]!.id, 'QUEUED', 'UNCERTAIN', 'Interrupted while sending', NOW);
    google.library.delete(fakeDedupKey(3));
    expect(await queuePass()).toMatchObject({ counts: { COMPLETED: 1 } });
    expect(google.changes()).toEqual([]);
    expect(await trashQueueProblems('account-a', duplicates, () => NOW)).toMatchObject({ failed: 0, deletedForGood: 0 });
  });

  it('what went wrong, for the review tab: a photo not trashed, a restore that keeps failing, then a stop', async () => {
    const { search, review, queuePass, google, duplicates } = await library();
    const problems = () => trashQueueProblems('account-a', duplicates);
    expect(await problems()).toEqual({ stopped: false, failed: 0, failedReason: null, restoreFailing: 0, restoreReason: null, deletedForGood: 0 });

    await search.sweep([mk('lib-3')]);
    google.fail = { error: { kind: 'PREVIEW_UNAVAILABLE', message: 'odd' }, workDone: false };
    await queuePass();
    expect(await problems()).toEqual({
      stopped: false, failed: 1, failedReason: "odd; the photo is not in Google Photos' trash", restoreFailing: 0, restoreReason: null, deletedForGood: 0,
    });

    await search.sweep([mk('lib-4')]);
    await queuePass();
    await review.undo();
    google.fail = { error: { kind: 'PREVIEW_UNAVAILABLE', message: 'odd' }, workDone: false };
    await queuePass();
    expect(await problems()).toMatchObject({ failed: 1, restoreFailing: 1, restoreReason: "odd; the photo is still in Google Photos' trash" });

    // Google answers in a way Photo Cleaner can't use: the queue stops, and that is what the restore waits on now.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    google.fail = { error: { kind: 'PROTOCOL', message: 'unexpected shape' }, workDone: false };
    expect(await queuePass()).toMatchObject({ waitingReason: INCOMPATIBLE_TEXT });
    expect(await problems()).toMatchObject({ stopped: true, failed: 1, restoreFailing: 0 });
  });
});

describe("the developer's pause switch (site/status.json) holds the queue for every tab", () => {
  it('photos are queued as usual, but neither trashed nor restored until the switch is off again', async () => {
    const { search, duplicates, google, website, stores } = await library();
    let clock = NOW;
    const switched = { ...duplicates, pause: website.pause(() => clock) };
    const pass = () => trashQueuePass('account-a', switched, () => clock);
    website.status = { pauseTrashing: true, message: 'Google changed its trash.' };
    expect(await search.sweep([mk('lib-3')])).toEqual({ queued: ['lib-3'], leftOut: [] });
    expect(await pass()).toMatchObject({ counts: { QUEUED: 1 }, paused: true, waitingReason: expect.stringContaining('Google changed its trash.') });
    expect(google.trash.size).toBe(0);
    // The review tab reads the same for its banner, without sending anything.
    expect(await trashQueueStatus('account-a', switched, () => clock)).toMatchObject({ counts: { QUEUED: 1 }, paused: true });

    website.status = { pauseTrashing: false, message: '' };
    clock += STATUS_CACHE_MS;
    expect(await pass()).toMatchObject({ counts: { COMPLETED: 1 }, paused: false });
    expect([...google.trash]).toEqual([fakeDedupKey(3)]);

    // An undo's restore waits as well.
    await stores.review.undoLast('account-a', clock);
    website.status = { pauseTrashing: true, message: '' };
    clock += STATUS_CACHE_MS;
    expect(await pass()).toMatchObject({ counts: { RESTORE_REQUESTED: 1 }, paused: true });
    expect([...google.trash]).toEqual([fakeDedupKey(3)]);
    website.status = { pauseTrashing: false, message: '' };
    clock += STATUS_CACHE_MS;
    expect(await pass()).toMatchObject({ counts: { RESTORED: 1 }, paused: false });
    expect(google.trash.size).toBe(0);
  });
});