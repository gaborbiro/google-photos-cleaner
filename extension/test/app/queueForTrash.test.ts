// The one queueing step Search and Clutter share (duplicates/queueForTrash.ts), and the latest scan both
// read (duplicates/latestScan.ts), against the real IndexedDB stores (in memory). Each tab's own wiring is
// tested through its session in sessions.test.ts.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { loadLatestScan } from '../../src/app/duplicates/latestScan';
import { NOTHING_SELECTED, queueForTrash } from '../../src/app/duplicates/queueForTrash';
import { searchStores } from '../../src/app/search/session';
import { ALL_PROTECTED } from '../../src/app/shared/preferences';
import { fakeDedupKey, fakeItem, FakePhotos, NOW, scan, mk } from './fakes';

const DAY_LATER = NOW + 25 * 60 * 60 * 1000;
const UNUSABLE = 'The scan is unusable (this caller’s words).';

/** Six photos and a video (lib-6), scanned; lib-0 is a favourite. */
async function library() {
  const stores = searchStores(new IDBFactory());
  const source = new FakePhotos([...Array.from({ length: 6 }, (_, i) => fakeItem(i, { isFavourite: i === 0 })), fakeItem(6, { mediaType: 'VIDEO' })]);
  await scan(source, stores.inventory);
  let woken = 0;
  const queue = (mediaKeys: string[], nowMs = NOW, groupId = `sweep:${nowMs}`) =>
    queueForTrash(stores, 'account-a', mediaKeys.map(mk), groupId, nowMs, () => woken++, UNUSABLE);
  return { stores, source, queue, woken: () => woken, rescan: () => scan(source, stores.inventory), decisions: () => stores.review.activeDecisions('account-a') };
}

describe('queueing a selection for the trash', () => {
  it('queues the trashable photos as one approval under the caller’s id, and wakes the queue', async () => {
    const { queue, decisions, woken } = await library();
    const result = await queue(['lib-4', 'lib-3'], NOW, `category:receipts:${NOW}`);
    expect(result).toEqual({ queued: ['lib-4', 'lib-3'], leftOut: [], decisionId: expect.any(Number) });
    expect(await decisions()).toMatchObject([{
      id: result.decisionId,
      groupId: `category:receipts:${NOW}`,
      kind: 'APPROVED',
      items: [{ mediaKey: 'lib-3', dedupKey: fakeDedupKey(3) }, { mediaKey: 'lib-4', dedupKey: fakeDedupKey(4) }],
      members: ['lib-4', 'lib-3'],
      createdAtMs: NOW,
    }]);
    expect(woken()).toBe(1);
  });

  it('refuses an empty selection, recording nothing', async () => {
    const { queue, decisions, woken } = await library();
    await expect(queue([])).rejects.toThrow(NOTHING_SELECTED);
    expect(await decisions()).toEqual([]);
    expect(woken()).toBe(0);
  });

  it('leaves out a photo protected now: a favourite, and one favourited since it was shown', async () => {
    const { queue, source, rescan, decisions } = await library();
    source.library[3] = fakeItem(3, { isFavourite: true });
    source.favourites = [source.library[0]!, source.library[3]!];
    await rescan();
    expect(await queue(['lib-0', 'lib-3', 'lib-4'])).toMatchObject({ queued: ['lib-4'], leftOut: ['lib-0', 'lib-3'] });
    expect(await decisions()).toMatchObject([{ items: [{ mediaKey: 'lib-4' }], members: ['lib-4'] }]);
  });

  it('honours the protection choices as they are now', async () => {
    const { queue, stores } = await library();
    await stores.preferences.setProtection('account-a', { ...ALL_PROTECTED, favourites: false });
    expect(await queue(['lib-0'])).toMatchObject({ queued: ['lib-0'], leftOut: [] });
  });

  it('leaves out a photo gone from the library since, one never in it, and a video', async () => {
    const { queue, source, rescan } = await library();
    source.library.splice(5, 1);
    await rescan();
    expect(await queue(['lib-5', 'lib-99', 'lib-6', 'lib-4'])).toMatchObject({ queued: ['lib-4'], leftOut: ['lib-5', 'lib-99', 'lib-6'] });
  });

  it('leaves out a photo already approved elsewhere; with nothing left, records nothing and does not wake the queue', async () => {
    const { queue, stores, decisions, woken } = await library();
    await stores.review.recordDecision('account-a', '0123456789abcdef01234567', 'APPROVED', [{ mediaKey: mk('lib-2'), dedupKey: fakeDedupKey(2) }], [mk('lib-1'), mk('lib-2')], NOW);
    expect(await queue(['lib-2'])).toEqual({ queued: [], leftOut: ['lib-2'], decisionId: null });
    expect(await decisions()).toHaveLength(1);
    expect(woken()).toBe(0);
    // The copy the approval left behind is kept (the user, 2026-12-08: the last copy of that moment): refused too.
    expect(await queue(['lib-1'])).toEqual({ queued: [], leftOut: ['lib-1'], decisionId: null });
  });

  it('leaves out a photo kept in any tab; once no longer kept, it can be queued', async () => {
    const { queue, stores, decisions } = await library();
    await stores.choices.record('account-a', [{ mediaKey: mk('lib-3'), kind: 'keep', atMs: NOW - 1, context: { tab: 'clutter', place: 'receipts', list: 'v1', where: 'review' } }]);
    expect(await queue(['lib-3', 'lib-4'])).toMatchObject({ queued: ['lib-4'], leftOut: ['lib-3'] });
    await stores.choices.record('account-a', [{ mediaKey: mk('lib-3'), kind: 'unkeep', atMs: NOW, context: { tab: 'duplicates', groupId: 'g' } }]);
    expect(await queue(['lib-3'], NOW + 1)).toMatchObject({ queued: ['lib-3'], leftOut: [] });
    expect(await decisions()).toHaveLength(2);
  });

  it('leaves out a photo said not to belong in a category before Keep existed: it is kept', async () => {
    const { queue, stores } = await library();
    await stores.choices.record('account-a', [{ mediaKey: mk('lib-3'), kind: 'setAside', atMs: NOW - 1, context: { place: 'receipts', list: 'v1', where: 'review' } }]);
    expect(await queue(['lib-3'])).toEqual({ queued: [], leftOut: ['lib-3'], decisionId: null });
  });

  it('an approval undone frees its photos again', async () => {
    const { queue, stores } = await library();
    await queue(['lib-3']);
    expect(await queue(['lib-3'], NOW + 1)).toMatchObject({ queued: [] });
    await stores.review.undoLast('account-a', NOW + 2);
    expect(await queue(['lib-3'], NOW + 3)).toMatchObject({ queued: ['lib-3'] });
  });

  it('refuses before any scan, with the caller’s words', async () => {
    const stores = searchStores(new IDBFactory());
    await expect(queueForTrash(stores, 'account-a', [mk('lib-3')], 'sweep:1', NOW, () => {}, UNUSABLE)).rejects.toThrow(UNUSABLE);
  });

  // Changed on 2026-12-12 at the owner's wish: it used to refuse, so the tabs stood empty while a check for new photos
  // read. The trash queue waits for that check and checks every photo against it before sending (sessions.test.ts).
  it.each(['RUNNING', 'PAUSED', 'FAILED'] as const)('queues on the last finished scan while a newer one is %s, leaving out protected photos', async (status) => {
    const { queue, stores, decisions, woken } = await library();
    const newer = await stores.inventory.createRun('account-a', NOW);
    if (status !== 'RUNNING') await stores.inventory.updateRunStatus(newer.id, status, 'Stopped.', null);
    expect(await queue(['lib-0', 'lib-3'])).toMatchObject({ queued: ['lib-3'], leftOut: ['lib-0'] });
    expect(await decisions()).toMatchObject([{ kind: 'APPROVED', items: [{ mediaKey: 'lib-3' }] }]);
    expect(woken()).toBe(1);
  });

  it('refuses while the first scan is unfinished', async () => {
    const stores = searchStores(new IDBFactory());
    await stores.inventory.createRun('account-a', NOW);
    await expect(queueForTrash(stores, 'account-a', [mk('lib-3')], 'sweep:1', NOW, () => {}, UNUSABLE)).rejects.toThrow(UNUSABLE);
    expect(await stores.review.activeDecisions('account-a')).toEqual([]);
  });

  // Changed on 2026-12-08 at the owner's wish: it used to refuse. The trash queue now checks for new photos first.
  it('queues on a scan more than a day old, as that scan had it, leaving out protected photos, and wakes the queue', async () => {
    const { queue, decisions, woken } = await library();
    expect(await queue(['lib-0', 'lib-3'], DAY_LATER)).toMatchObject({ queued: ['lib-3'], leftOut: ['lib-0'] });
    expect(await decisions()).toMatchObject([{ kind: 'APPROVED', items: [{ mediaKey: 'lib-3' }] }]);
    expect(woken()).toBe(1);
  });
});

describe('the latest scan, as the tabs read it', () => {
  it('says why there is none to use: not scanned, or the first scan unfinished', async () => {
    const empty = searchStores(new IDBFactory());
    expect(await loadLatestScan(empty, 'account-a', NOW)).toEqual({ blocked: 'NOT_SCANNED', protection: ALL_PROTECTED });
    await empty.inventory.createRun('account-a', NOW);
    expect(await loadLatestScan(empty, 'account-a', NOW)).toEqual({ blocked: 'SCAN_UNFINISHED', protection: ALL_PROTECTED });
  });

  it('is the last finished scan while a newer one is read, as it was: fresh, or out of date', async () => {
    const { stores } = await library();
    const finished = await stores.inventory.latestRun('account-a');
    await stores.inventory.createRun('account-a', NOW);
    const latest = await loadLatestScan(stores, 'account-a', NOW);
    if (latest.blocked) throw new Error('The finished scan should be shown.');
    expect(latest).toMatchObject({ scanOutOfDate: false, classifiedAtMs: NOW });
    expect(latest.snapshot.run.id).toBe(finished!.id);
    expect(latest.classification.items.find((i) => i.mediaKey === 'lib-3')).toMatchObject({ eligibility: 'ELIGIBLE' });
    const later = await loadLatestScan(stores, 'account-a', DAY_LATER);
    if (later.blocked) throw new Error('The finished scan should be shown.');
    expect(later).toMatchObject({ scanOutOfDate: true, classifiedAtMs: finished!.finishedAtMs });
  });

  it('is classified now while fresh, with the approved photos', async () => {
    const { stores, queue } = await library();
    await queue(['lib-3']);
    const latest = await loadLatestScan(stores, 'account-a', NOW);
    if (latest.blocked) throw new Error('The scan should be usable.');
    expect(latest).toMatchObject({ scanOutOfDate: false, classifiedAtMs: NOW });
    expect([...latest.approved]).toEqual(['lib-3']);
    expect(latest.classification.items.find((i) => i.mediaKey === 'lib-0')).toMatchObject({ eligibility: 'PROTECTED' });
    expect(latest.classification.items.find((i) => i.mediaKey === 'lib-3')).toMatchObject({ eligibility: 'ELIGIBLE' });
  });

  it('more than a day old, is classified as it was when it finished: protected photos stay protected, the rest are not unknown', async () => {
    const { stores } = await library();
    const latest = await loadLatestScan(stores, 'account-a', DAY_LATER);
    if (latest.blocked) throw new Error('The scan should be usable.');
    expect(latest.scanOutOfDate).toBe(true);
    expect(latest.classifiedAtMs).toBe(latest.snapshot.run.finishedAtMs);
    expect(latest.classifiedAtMs).toBeLessThan(DAY_LATER);
    expect(latest.classification.items.find((i) => i.mediaKey === 'lib-0')).toMatchObject({ eligibility: 'PROTECTED' });
    expect(latest.classification.items.find((i) => i.mediaKey === 'lib-3')).toMatchObject({ eligibility: 'ELIGIBLE' });
  });
});
