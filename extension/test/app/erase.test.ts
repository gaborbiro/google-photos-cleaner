// Erasing Photo Cleaner's data: everything saved goes, the stores keep working afterwards, and a page
// that won't let go of the database is reported rather than waited for forever. Erasing the AI data
// only: exactly its stores are emptied, the choices stay, and nothing becomes trashable that wasn't.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { IndexedDbAnalysisStore } from '../../src/app/ai/analysisStore';
import { IndexedDbChoicesStore } from '../../src/app/categories/choices';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import { processTrashQueue, type TrashQueueDeps } from '../../src/app/duplicates/trash';
import { IndexedDbInventoryStore } from '../../src/app/scan/inventoryStore';
import { LatestClassification } from '../../src/app/scan/latestClassification';
import type { Eligibility } from '../../src/app/scan/report';
import { CHANGES_CHANNEL, CLUTTER_CACHE_DB_NAME, DB_NAME, LAB_DB_NAME } from '../../src/app/shared/constants';
import { openDatabase, request, STORES } from '../../src/app/shared/db';
import { AI_DATA_STORES, eraseAiData, eraseAllData, KEPT_STORES } from '../../src/app/shared/erase';
import { startScanJob } from '../../src/app/shared/job';
import { loadKept } from '../../src/app/shared/kept';
import { ALL_PROTECTED, IndexedDbPreferences } from '../../src/app/shared/preferences';
import { IndexedDbJobStore, onErased } from '../../src/app/shared/store';
import { fakeDedupKey, fakeItem, FakePhotos, FakeTrash, NOW, scan, mk, fakeDecisionItem } from './fakes';

/** The browser's cache of downloaded files (the AI model), in memory. */
class FakeCaches {
  names = new Set(['transformers-cache', 'other']);
  async keys() {
    return [...this.names];
  }
  async delete(name: string) {
    return this.names.delete(name);
  }
}

describe('erasing Photo Cleaner data', () => {
  it('erases the saved data and the AI model files; the stores in use start again empty', async () => {
    const factory = new IDBFactory();
    const jobs = new IndexedDbJobStore(factory);
    const preferences = new IndexedDbPreferences(factory);
    await jobs.update('library-scan:acc1', () => startScanJob('acc1', 1));
    await preferences.setProtection('acc1', { favourites: true, albums: false, archived: true });
    const files = new FakeCaches();

    await eraseAllData(factory, files as unknown as CacheStorage);

    expect(files.names.size).toBe(0);
    // The same store objects (as in a page that stays open) reconnect to a fresh, empty database.
    expect(await jobs.all()).toEqual([]);
    expect(await preferences.protection('acc1')).toEqual(ALL_PROTECTED);
  });

  it("erases the developer clutter page's own databases too (local builds have them)", async () => {
    const factory = new IDBFactory();
    for (const name of [LAB_DB_NAME, CLUTTER_CACHE_DB_NAME]) {
      const open = factory.open(name, 1);
      await new Promise((resolve) => (open.onsuccess = resolve));
      open.result.close();
    }
    await eraseAllData(factory, new FakeCaches() as unknown as CacheStorage);
    expect(await factory.databases()).toEqual([]);
  });

  it('a page of an older version holding the database is reported, not waited for forever', async () => {
    const factory = new IDBFactory();
    // An old page: opened the database and never steps aside.
    const open = factory.open(DB_NAME, 1);
    await new Promise((resolve) => (open.onsuccess = resolve));
    await expect(eraseAllData(factory, new FakeCaches() as unknown as CacheStorage, 50)).rejects.toThrow(/still holding the saved data/);
    open.result.close();
  });
});

/** Two made-up records in every store of the database, whatever its key. */
async function fillEveryStore(factory: IDBFactory): Promise<void> {
  const db = await openDatabase(factory);
  const names = Object.values(STORES);
  const tx = db.transaction(names, 'readwrite');
  for (const name of names) {
    const store = tx.objectStore(name);
    const paths = store.keyPath === null ? [] : Array.isArray(store.keyPath) ? store.keyPath : [store.keyPath];
    for (const i of [1, 2]) {
      const record: Record<string, unknown> = { account: 'account-a', accountFingerprint: 'account-a', decisionId: i, note: `${name} ${i}` };
      for (const path of paths) record[path] = path === 'id' || path === 'runId' ? i : `${path}-${i}`;
      store.put(record);
    }
  }
  await new Promise((resolve) => (tx.oncomplete = resolve));
  db.close();
}

/** Every record of every store, by store. */
async function everyStore(factory: IDBFactory): Promise<Record<string, unknown[]>> {
  const db = await openDatabase(factory);
  const out: Record<string, unknown[]> = {};
  for (const name of Object.values(STORES)) out[name] = await request(db.transaction(name, 'readonly').objectStore(name).getAll());
  db.close();
  return out;
}

describe('every open page hears of an erase', () => {
  it('hears which erase it was, and nothing else', async () => {
    const heard: string[] = [];
    const stop = onErased((erased) => heard.push(erased));
    const background = new BroadcastChannel(CHANGES_CHANNEL);
    for (const kind of ['jobs-changed', 'erased', 'usage-changed', 'ai-erased']) background.postMessage({ kind });
    await vi.waitFor(() => expect(heard).toEqual(['all', 'ai']));
    stop();
    background.close();
  });
});

describe('erasing the AI data, keeping the choices', () => {
  it('every store is decided: erased with the AI data, or kept', () => {
    const decided = [...AI_DATA_STORES, ...KEPT_STORES];
    expect(new Set(decided).size).toBe(decided.length);
    expect([...decided].sort()).toEqual(Object.values(STORES).sort());
    // The sensitive part goes: what the AI saw, and the scan with the preview addresses and album names.
    for (const name of [STORES.fingerprints, STORES.faces, STORES.items, STORES.albums]) expect(AI_DATA_STORES).toContain(name);
    // So does the speed check's detail, so the next analysis measures this computer again.
    expect(AI_DATA_STORES).toContain(STORES.analysisSettings);
    // The choices stay: kept photos, review progress, the trash history, protection choices, the usage answer.
    for (const name of [STORES.decisions, STORES.choices, STORES.trashJobs, STORES.preferences, STORES.usage]) expect(KEPT_STORES).toContain(name);
  });

  it('empties exactly the AI data stores and leaves every record of the others as it was', async () => {
    const factory = new IDBFactory();
    await fillEveryStore(factory);
    const before = await everyStore(factory);
    for (const name of Object.values(STORES)) expect(before[name]).toHaveLength(2);

    await eraseAiData(factory);

    const after = await everyStore(factory);
    for (const name of AI_DATA_STORES) expect(after[name], name).toEqual([]);
    for (const name of KEPT_STORES) expect(after[name], name).toEqual(before[name]);
  });

  it("erases the developer clutter page's cache of scores and faces, but not its lab folder, nor the AI model's files", async () => {
    const factory = new IDBFactory();
    for (const name of [LAB_DB_NAME, CLUTTER_CACHE_DB_NAME]) {
      const open = factory.open(name, 1);
      await new Promise((resolve) => (open.onsuccess = resolve));
      open.result.close();
    }
    const files = new FakeCaches();
    await eraseAiData(factory);
    expect((await factory.databases()).map((d) => d.name).sort()).toEqual([DB_NAME, LAB_DB_NAME].sort());
    expect([...files.names]).toEqual(['transformers-cache', 'other']); // never handed to it
  });

  it('the stores in use (as in a page that stays open) see the AI data gone at once, and keep working', async () => {
    const factory = new IDBFactory();
    const jobs = new IndexedDbJobStore(factory);
    const analysis = new IndexedDbAnalysisStore(factory);
    const preferences = new IndexedDbPreferences(factory);
    await jobs.update('library-scan:account-a', () => startScanJob('account-a', 1));
    await analysis.saveEmbedding({ modelKey: 'm', mediaKey: mk('lib-1'), account: 'account-a', vector: new Float32Array([1, 0]), quality: { sharpness: 1, brightness: 1, clippedDark: 0, clippedBright: 0 } as never, createdAtMs: 1 });
    await analysis.saveSettings({ account: 'account-a', detail: 70, modelKey: 'm', measuredPhotosPerSecond: 1, chosenAtMs: 1 });
    await preferences.setProtection('account-a', { favourites: true, albums: false, archived: true });

    await eraseAiData(factory);

    expect(await jobs.all()).toEqual([]);
    expect(await analysis.analysedKeys('m', 'account-a')).toEqual(new Set());
    expect(await analysis.settings('account-a')).toBeNull(); // the next analysis checks the speed again
    expect(await preferences.protection('account-a')).toEqual({ favourites: true, albums: false, archived: true });
    await jobs.update('library-scan:account-a', () => startScanJob('account-a', 2));
    expect(await jobs.all()).toHaveLength(1);
  });

  it('nothing becomes trashable: queued photos wait for a new scan, kept photos stay protected in it, and what was trashed can still be restored', async () => {
    const factory = new IDBFactory();
    const inventory = new IndexedDbInventoryStore(factory);
    const review = new IndexedDbReviewStore(factory);
    const preferences = new IndexedDbPreferences(factory);
    const choices = new IndexedDbChoicesStore(factory);
    const analysis = new IndexedDbAnalysisStore(factory);
    // Photo 6 is a favourite; the user protects favourites and albums only, so the others are eligible at first.
    const source = new FakePhotos(Array.from({ length: 7 }, (_, i) => fakeItem(i, { isFavourite: i === 6 })));
    await preferences.setProtection('account-a', { favourites: true, albums: true, archived: false });
    await scan(source, inventory);
    await analysis.saveEmbedding({ modelKey: 'm', mediaKey: mk('lib-0'), account: 'account-a', vector: new Float32Array([1, 0]), quality: {} as never, createdAtMs: NOW });
    const latest = new LatestClassification(inventory, preferences, (account) => loadKept({ review, choices }, account));
    const trash = new FakeTrash();
    const deps: TrashQueueDeps = { account: 'account-a', review, trash, classify: () => latest.get('account-a', NOW), paused: async () => null, now: () => NOW };
    const item = (i: number) => fakeDecisionItem(i);
    const eligibility = async () => {
      const classification = await latest.get('account-a', NOW);
      return new Map<string, Eligibility>(classification?.items.map((i) => [i.mediaKey, i.eligibility]) ?? []);
    };

    // Photo 1 trashed; 2 and 3 kept in Duplicates; 4 kept in Clutter; then photo 5 approved, not sent yet.
    const trashed = await review.recordDecision('account-a', 'search-0', 'APPROVED', [item(1)], [mk('lib-1')], NOW);
    await processTrashQueue(deps);
    await review.recordDecision('account-a', 'dupes-2', 'KEPT', [], [mk('lib-2'), mk('lib-3')], NOW);
    await choices.record('account-a', [{ mediaKey: mk('lib-4'), kind: 'keep', atMs: NOW, context: { tab: 'clutter', place: 'screenshots', list: '1', where: 'review' } }]);
    await review.recordDecision('account-a', 'search-1', 'APPROVED', [item(5)], [mk('lib-5')], NOW);
    const eligibleBefore = await eligibility();
    expect([...eligibleBefore].filter(([, e]) => e === 'ELIGIBLE').map(([k]) => k).sort()).toEqual(['lib-0', 'lib-1', 'lib-5']);

    await eraseAiData(factory);

    // From the erased state nothing is sent: there is no scan to check against.
    expect(await latest.get('account-a', NOW)).toBeNull();
    expect(await processTrashQueue(deps)).toMatchObject({ waitingReason: 'Waiting: no library scan.', counts: { COMPLETED: 1, QUEUED: 1 } });
    expect(await trash.inTrash('account-a', [fakeDedupKey(5)])).toEqual(new Map([[fakeDedupKey(5), false]]));
    // What Photo Cleaner trashed can still be undone, without a scan.
    await review.undoDecision('account-a', trashed, NOW);
    await processTrashQueue(deps);
    expect(await trash.inTrash('account-a', [fakeDedupKey(1)])).toEqual(new Map([[fakeDedupKey(1), false]]));
    expect(await review.jobs('account-a', ['RESTORED'])).toMatchObject([{ mediaKey: 'lib-1' }]);

    // A new scan: every photo gets the same verdict as before the erase; the kept ones stay protected.
    await scan(source, inventory);
    const eligibleAfter = await eligibility();
    expect(eligibleAfter).toEqual(eligibleBefore);
    for (const key of ['lib-2', 'lib-3', 'lib-4', 'lib-6']) expect(eligibleAfter.get(key), key).toBe('PROTECTED');
    // The queued photo is checked against the new scan before it is sent.
    await processTrashQueue(deps);
    expect(await trash.inTrash('account-a', [fakeDedupKey(5)])).toEqual(new Map([[fakeDedupKey(5), true]]));
  });
});
