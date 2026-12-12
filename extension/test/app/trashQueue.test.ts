// The review decisions and the trash queue against the real IndexedDB stores (in memory): the
// browser twin of the desktop's TrashQueueTest.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import { CHECKING_FIRST_TEXT, DELETED_FOR_GOOD_TEXT, processTrashQueue, readTrashQueueStatus, recoverInterrupted, type TrashQueueDeps, type TrashTarget } from '../../src/app/duplicates/trash';
import type { Classification } from '../../src/app/scan/report';
import { classifyLatest, fakeDedupKey, fakeItem, FakePhotos, FakeTrash, newStore, NOW, scan, mk, fakeDecisionItem } from './fakes';

const item = (i: number) => fakeDecisionItem(i);
const members = (...indexes: number[]) => indexes.map((i) => mk(`lib-${i}`));

/** A trash that fails for chosen photos. */
class FlakyTrash extends FakeTrash {
  failing = new Set<string>();
  override async moveToTrash(account: string, targets: TrashTarget[]) {
    const ok = targets.filter((t) => !this.failing.has(t.dedupKey));
    await super.moveToTrash(account, ok);
    return targets.map((t) => ({ dedupKey: t.dedupKey, succeeded: !this.failing.has(t.dedupKey), error: this.failing.has(t.dedupKey) ? 'Simulated failure' : null }));
  }
}

async function setup(opts: { favourites?: number[]; videos?: number[] } = {}) {
  const factory = new IDBFactory();
  const review = new IndexedDbReviewStore(factory);
  const trash = new FlakyTrash();
  const inventory = newStore();
  const source = new FakePhotos(Array.from({ length: 6 }, (_, i) => fakeItem(i, { isFavourite: opts.favourites?.includes(i) ?? false, mediaType: opts.videos?.includes(i) ? 'VIDEO' : 'PHOTO' })));
  await scan(source, inventory);
  let classification: Classification | null = await classifyLatest(inventory);
  const deps: TrashQueueDeps = { account: 'account-a', review, trash, classify: async () => classification, paused: async () => null, now: () => NOW };
  return {
    review, trash, deps, source, inventory,
    /** As after a new library scan: classification follows the current library. */
    rescan: async (nowMs = NOW, opts: { stopEarly?: boolean } = {}) => {
      let checks = 0;
      // Stopped once it has started: an unfinished scan is the latest one.
      await scan(source, inventory, opts.stopEarly ? { shouldStop: async () => ++checks > 2 } : {});
      classification = await classifyLatest(inventory, nowMs);
    },
  };
}

describe('review decisions and the trash queue', () => {
  it('an approval trashes exactly the selection', async () => {
    const { review, trash, deps } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1), item(2)], members(0, 1, 2), NOW);
    const status = await processTrashQueue(deps);
    expect(status).toMatchObject({ counts: { COMPLETED: 2 }, waitingReason: null });
    expect(await trash.inTrash('account-a', [fakeDedupKey(0), fakeDedupKey(1), fakeDedupKey(2)])).toEqual(new Map([[fakeDedupKey(0), false], [fakeDedupKey(1), true], [fakeDedupKey(2), true]]));
  });

  it('an approval needs a selection from among the photos shown, and only approvals carry one', async () => {
    const { review } = await setup();
    await expect(review.recordDecision('account-a', 'g1', 'APPROVED', [], members(0, 1), NOW)).rejects.toThrow(/at least one/);
    await expect(review.recordDecision('account-a', 'g1', 'APPROVED', [item(5)], members(0, 1), NOW)).rejects.toThrow(/among/);
    await expect(review.recordDecision('account-a', 'g1', 'KEPT', [item(0)], members(0, 1), NOW)).rejects.toThrow(/Only approvals/);
  });

  it('a photo that became a favourite after approval is blocked, never sent', async () => {
    const { review, deps, source, rescan, trash } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    source.library[1] = fakeItem(1, { isFavourite: true });
    source.favourites = [source.library[1]!];
    await rescan();
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['BLOCKED'])).toMatchObject([{ mediaKey: 'lib-1', lastError: 'No longer eligible (PROTECTED)' }]);
    expect(await trash.inTrash('account-a', [fakeDedupKey(1)])).toEqual(new Map([[fakeDedupKey(1), false]]));
  });

  it('a video that reached the queue is blocked, never sent', async () => {
    const { review, trash, deps } = await setup({ videos: [2] });
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1), item(2)], members(0, 1, 2), NOW);
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['BLOCKED'])).toMatchObject([{ mediaKey: 'lib-2', lastError: 'Not a photo: only photos are trashed' }]);
    expect(await trash.inTrash('account-a', [fakeDedupKey(1), fakeDedupKey(2)])).toEqual(new Map([[fakeDedupKey(1), true], [fakeDedupKey(2), false]]));
  });

  it('a photo gone from the library is blocked', async () => {
    const { review, deps, source, rescan } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    source.library.splice(1, 1);
    await rescan();
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['BLOCKED'])).toMatchObject([{ lastError: 'No longer in the library' }]);
  });

  it('undo before sending cancels; undo after sending restores', async () => {
    const { review, trash, deps } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    expect(await review.undoLast('account-a', NOW)).toMatchObject({ groupId: 'g1', kind: 'APPROVED', items: [{ mediaKey: mk('lib-1'), dedupKey: fakeDedupKey(1) }] });
    expect(await review.jobs('account-a', ['CANCELLED'])).toHaveLength(1);

    await review.recordDecision('account-a', 'g2', 'APPROVED', [item(2)], members(2, 3), NOW);
    await processTrashQueue(deps);
    expect((await trash.inTrash('account-a', [fakeDedupKey(2)])).get(fakeDedupKey(2))).toBe(true);
    await review.undoLast('account-a', NOW);
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { CANCELLED: 1, RESTORED: 1 } });
    expect((await trash.inTrash('account-a', [fakeDedupKey(2)])).get(fakeDedupKey(2))).toBe(false);
  });

  it("undo after the user emptied Google Photos' trash: deleted for good, final, and a later undo leaves it so", async () => {
    const { review, trash, deps } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1), item(2)], members(0, 1, 2), NOW);
    await processTrashQueue(deps);
    trash.emptyTrash();
    await review.undoLast('account-a', NOW);
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { DELETED_FOR_GOOD: 2 } });
    expect((await review.jobs('account-a', ['DELETED_FOR_GOOD'])).map((j) => j.lastError)).toEqual([DELETED_FOR_GOOD_TEXT, DELETED_FOR_GOOD_TEXT]);
    // Nothing waits: no more requests, and the account has no trash work left.
    expect(await review.trashWorkAccounts()).toEqual([]);
  });

  it('a job keeps its photo\'s taken time, for finding it in the library after a restore', async () => {
    const { review } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    expect(await review.jobs('account-a', ['QUEUED'])).toMatchObject([{ dedupKey: fakeDedupKey(1), takenAtMs: fakeDecisionItem(1).takenAtMs }]);
    // The decision itself keeps only what the shared rules read.
    expect((await review.activeDecisions('account-a'))[0]!.items).toEqual([{ mediaKey: mk('lib-1'), dedupKey: fakeDedupKey(1) }]);
  });

  it('an uncertain trashing whose photo is in neither the library nor the trash is done; undone meanwhile, deleted for good', async () => {
    const { review, trash, deps } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    await review.recordDecision('account-a', 'g2', 'APPROVED', [item(2)], members(2, 3), NOW);
    const [one, two] = await review.jobs('account-a', ['QUEUED']);
    for (const job of [one!, two!]) await review.transition(job.id, 'QUEUED', 'UNCERTAIN', 'Interrupted while sending', NOW);
    trash.deletedForGood.add(`account-a/${fakeDedupKey(1)}`);
    trash.deletedForGood.add(`account-a/${fakeDedupKey(2)}`);
    await review.undoDecision('account-a', two!.decisionId, NOW);
    const restore = vi.spyOn(trash, 'restore');
    const send = vi.spyOn(trash, 'moveToTrash');
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { COMPLETED: 1, DELETED_FOR_GOOD: 1 } });
    expect(send).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });

  it("one batch undone by its id, not only the newest (the Categories tab's Undo and Restore)", async () => {
    const { review, trash, deps } = await setup();
    const first = await review.recordDecision('account-a', 'category:receipts:1', 'APPROVED', [item(1)], members(1), NOW);
    await processTrashQueue(deps);
    await review.recordDecision('account-a', 'category:receipts:2', 'APPROVED', [item(2)], members(2), NOW);
    await review.recordDecision('account-a', 'g9', 'KEPT', [], members(3, 4), NOW);
    expect(await review.undoDecision('account-b', first, NOW)).toBeNull(); // another account's batch
    expect(await review.undoDecision('account-a', first, NOW)).toMatchObject({ id: first, groupId: 'category:receipts:1' });
    expect(await review.undoDecision('account-a', first, NOW)).toBeNull(); // undone already
    expect((await review.activeDecisions('account-a')).map((d) => d.groupId)).toEqual(['g9', 'category:receipts:2']);
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { RESTORED: 1, COMPLETED: 1 } });
    expect(await trash.inTrash('account-a', [fakeDedupKey(1), fakeDedupKey(2)])).toEqual(new Map([[fakeDedupKey(1), false], [fakeDedupKey(2), true]]));
  });

  it("lists one source's batches, undone ones too, newest first, with where each photo is", async () => {
    const { review, deps } = await setup();
    const first = await review.recordDecision('account-a', 'category:receipts:1', 'APPROVED', [item(1), item(2)], members(1, 2), NOW);
    await processTrashQueue(deps);
    const second = await review.recordDecision('account-a', 'category:screenshots:2', 'APPROVED', [item(3)], members(3), NOW);
    await review.recordDecision('account-a', 'sweep:3', 'APPROVED', [item(4)], members(4), NOW);
    await review.undoDecision('account-a', first, NOW);
    const batches = await review.batches('account-a', 'category:');
    expect(batches.map((b) => [b.decision.id, b.decision.undoneAtMs !== null, b.states])).toEqual([
      [second, false, { QUEUED: 1 }],
      [first, true, { RESTORE_REQUESTED: 2 }],
    ]);
    expect(await review.batches('account-b', 'category:')).toEqual([]);
  });

  it('a page closed mid-send is reconciled: nothing is sent twice', async () => {
    const { review, trash, deps } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1), item(2)], members(0, 1, 2), NOW);
    const [done, notDone] = await review.jobs('account-a', ['QUEUED']);
    // Both were being sent; photo 1 reached the trash before the page closed, photo 2 didn't.
    await review.transition(done!.id, 'QUEUED', 'SENDING', null, NOW);
    await review.transition(notDone!.id, 'QUEUED', 'SENDING', null, NOW);
    await trash.moveToTrash('account-a', [item(1)]);

    await recoverInterrupted(deps);
    await processTrashQueue(deps);
    const completed = await review.jobs('account-a', ['COMPLETED']);
    expect(completed.map((j) => [j.mediaKey, j.attempts])).toEqual([['lib-1', 1], ['lib-2', 2]]);
  });

  it('a photo whose status became unknown is blocked, never sent', async () => {
    const { review, trash, deps, source, rescan } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    source.library[1] = fakeItem(1, { isFavourite: null }); // e.g. Google stopped sending its favourite flag
    await rescan();
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['BLOCKED'])).toMatchObject([{ mediaKey: 'lib-1', lastError: 'No longer eligible (UNKNOWN)' }]);
    expect(await trash.inTrash('account-a', [fakeDedupKey(1)])).toEqual(new Map([[fakeDedupKey(1), false]]));
  });

  it('an unfinished library scan holds the queue', async () => {
    const { review, deps, rescan } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    await rescan(NOW, { stopEarly: true });
    expect((await processTrashQueue(deps)).waitingReason).toBe('Waiting: the library scan is unfinished. Finish it to continue.');
    expect(await review.jobs('account-a', ['QUEUED'])).toHaveLength(1);
  });

  it('an out-of-date library scan holds the queue, which starts a check for new photos itself; reading its status starts none', async () => {
    const { review, trash, deps, rescan } = await setup();
    let checks = 0;
    const checking = { ...deps, checkForNewPhotos: async () => { checks++; } };
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    await rescan(NOW + 25 * 3_600_000);
    expect(await readTrashQueueStatus(checking)).toEqual({ counts: { QUEUED: 1 }, waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true, paused: false });
    expect(checks).toBe(0);
    expect(await processTrashQueue(checking)).toEqual({ counts: { QUEUED: 1 }, waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true, paused: false });
    expect(checks).toBe(1);
    expect(await trash.inTrash('account-a', [fakeDedupKey(1)])).toEqual(new Map([[fakeDedupKey(1), false]]));
    // Without a way to start one (no background page), it only waits.
    expect((await processTrashQueue(deps)).checkingFirst).toBe(true);
    expect(await review.jobs('account-a', ['QUEUED'])).toHaveLength(1);
  });

  it('an unfinished scan that is not running holds the queue without starting a check: it stays as the user or the problem left it', async () => {
    const { review, deps, rescan } = await setup();
    let checks = 0;
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], members(0, 1), NOW);
    await rescan(NOW, { stopEarly: true });
    expect(await processTrashQueue({ ...deps, checkForNewPhotos: async () => { checks++; } })).toEqual({
      counts: { QUEUED: 1 }, waitingReason: 'Waiting: the library scan is unfinished. Finish it to continue.', checkingFirst: false, paused: false,
    });
    expect(checks).toBe(0);
  });

  it('failures are recorded per photo', async () => {
    const { review, trash, deps } = await setup();
    trash.failing.add(fakeDedupKey(2));
    await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1), item(2)], members(0, 1, 2), NOW);
    expect((await processTrashQueue(deps)).counts).toEqual({ COMPLETED: 1, FAILED: 1 });
    expect(await review.jobs('account-a', ['FAILED'])).toMatchObject([{ mediaKey: 'lib-2', lastError: 'Simulated failure' }]);
  });

  it('keep and skip are recorded and undone too; decisions are per account, newest first', async () => {
    const { review } = await setup();
    await review.recordDecision('account-a', 'g1', 'DEFERRED', [], members(0, 1), NOW);
    await review.recordDecision('account-a', 'g2', 'KEPT', [], members(2, 3), NOW);
    await review.recordDecision('account-b', 'g9', 'KEPT', [], [mk('x')], NOW);
    expect((await review.activeDecisions('account-a')).map((d) => d.groupId)).toEqual(['g2', 'g1']);
    expect(await review.undoLast('account-a', NOW)).toMatchObject({ groupId: 'g2', kind: 'KEPT' });
    expect(await review.undoLast('account-a', NOW)).toMatchObject({ groupId: 'g1', kind: 'DEFERRED' });
    expect(await review.undoLast('account-a', NOW)).toBeNull();
    expect(await review.activeDecisions('account-b')).toHaveLength(1);
  });
});
