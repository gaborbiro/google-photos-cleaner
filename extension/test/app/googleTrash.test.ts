// The real trash, against a pretend Google Photos that keeps its own trash and can be told to fail:
// what counts is where each photo is afterwards, and passing failures are tried again, not lost.

import { NO_SITE_ACCESS, NO_SITE_ACCESS_TRASH_TEXT } from '../../src/app/shared/siteAccess';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { GoogleTrash, MAX_SENDS_PER_PHOTO, REST_AFTER_RATE_LIMIT_MS, REST_AFTER_UNREADABLE_TRASH_MS, UNREADABLE_TRASH_WAIT } from '../../src/app/duplicates/googleTrash';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import { DELETED_FOR_GOOD_TEXT, processTrashQueue, readTrashQueueStatus, type TrashQueueDeps } from '../../src/app/duplicates/trash';
import { INCOMPATIBLE_TEXT } from '../../src/app/shared/googleProblems';
import { classifyLatest, fakeDedupKey, fakeItem, FakeGoogle, FakePhotos, newStore, NOW, scan, mk, fakeDecisionItem, fakeTakenAtMs } from './fakes';

const target = (i: number) => fakeDecisionItem(i);

describe('the real trash', () => {
  it('trashes and restores, counting only what is really in the trash afterwards', async () => {
    const google = new FakeGoogle();
    google.trash.add('someone-elses-old-photo');
    const trash = new GoogleTrash(google.run);
    expect(await trash.moveToTrash('acc', [target(1), target(2), target(3)])).toEqual([1, 2, 3].map((i) => ({ dedupKey: fakeDedupKey(i), succeeded: true, error: null })));
    expect(google.calls.filter((c) => c.op === 'moveToTrash')).toEqual([{ op: 'moveToTrash', params: { account: 'acc', dedupKeys: [fakeDedupKey(1), fakeDedupKey(2), fakeDedupKey(3)] } }]);
    expect(await trash.inTrash('acc', [fakeDedupKey(2), fakeDedupKey(9)])).toEqual(new Map([[fakeDedupKey(2), true], [fakeDedupKey(9), false]]));

    expect(await trash.restore('acc', [target(2)])).toEqual([{ dedupKey: fakeDedupKey(2), succeeded: true, error: null }]);
    expect(google.trash.has(fakeDedupKey(2))).toBe(false);
  });

  it("a restore counts only once the photo is back in the library; one the user emptied from the trash is deleted for good", async () => {
    const google = new FakeGoogle();
    for (const i of [1, 2, 3]) google.library.set(fakeDedupKey(i), fakeTakenAtMs(i));
    const trash = new GoogleTrash(google.run);
    await trash.moveToTrash('acc', [target(1), target(2)]);
    google.emptyTrash();
    await trash.moveToTrash('acc', [target(3)]);
    expect(await trash.restore('acc', [target(1), target(2), target(3)])).toEqual([
      { dedupKey: fakeDedupKey(1), succeeded: false, gone: true, error: DELETED_FOR_GOOD_TEXT },
      { dedupKey: fakeDedupKey(2), succeeded: false, gone: true, error: DELETED_FOR_GOOD_TEXT },
      { dedupKey: fakeDedupKey(3), succeeded: true, error: null },
    ]);
    expect(google.library.has(fakeDedupKey(3))).toBe(true);
    // Photos taken a second apart are found with one library read, from the newest one's taken time.
    expect(google.calls.filter((c) => c.op === 'listLibraryPage').map((c) => c.params)).toEqual([{ takenAtOrBeforeMs: fakeTakenAtMs(1) + 1 }]);
  });

  it('a photo among more taken at the same millisecond than a page holds is still found, reading on', async () => {
    const google = new FakeGoogle();
    const at = fakeTakenAtMs(9);
    for (let i = 10; i < 15; i++) google.library.set(fakeDedupKey(i), at);
    google.library.set(fakeDedupKey(9), at); // sorted after "dedup-1…": on the third page of two
    const trash = new GoogleTrash(google.run);
    expect(await trash.inLibrary('acc', [{ ...target(9), takenAtMs: at }])).toEqual(new Map([[fakeDedupKey(9), true]]));
    expect(google.libraryReads()).toBe(3);
    // A photo that isn't there is looked for no further than its own taken time.
    google.library.delete(fakeDedupKey(9));
    google.library.set(fakeDedupKey(20), at - 5_000);
    google.calls.length = 0;
    expect(await trash.inLibrary('acc', [{ ...target(9), takenAtMs: at }])).toEqual(new Map([[fakeDedupKey(9), false]]));
    expect(google.libraryReads()).toBe(3);
  });

  it("a trashing whose photo is gone at once (the trash emptied straight after) has done its work", async () => {
    const google = new FakeGoogle();
    google.library.set(fakeDedupKey(1), fakeTakenAtMs(1));
    const trash = new GoogleTrash(async (account, op, params) => {
      const answer = await google.run(account, op, params);
      if (op === 'moveToTrash') google.emptyTrash();
      return answer;
    });
    expect(await trash.moveToTrash('acc', [target(1)])).toEqual([{ dedupKey: fakeDedupKey(1), succeeded: false, gone: true, error: DELETED_FOR_GOOD_TEXT }]);
  });

  it("when the library can't be read after a restore, the photo is uncertain (tried again later) and the queue rests", async () => {
    let now = 0;
    const google = new FakeGoogle();
    google.trash.add(fakeDedupKey(1));
    const trash = new GoogleTrash(google.run, () => now);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    google.libraryFails = { kind: 'TRANSIENT', message: 'network' };
    expect(await trash.restore('acc', [target(1)])).toEqual([{ dedupKey: fakeDedupKey(1), succeeded: false, uncertain: true, error: "Couldn't check Google Photos' library afterwards" }]);
    expect(trash.waitingReason()).toBe(UNREADABLE_TRASH_WAIT);
    // A changed answer from Google stops the queue, as anywhere else.
    now += REST_AFTER_UNREADABLE_TRASH_MS;
    google.trash.add(fakeDedupKey(2));
    google.libraryFails = { kind: 'PROTOCOL', message: 'shape changed' };
    await expect(trash.restore('acc', [target(2)])).rejects.toThrow(INCOMPATIBLE_TEXT);
    warn.mockRestore();
  });

  it('a job saved before taken times were kept is restored as before: out of the trash counts, without reading the library', async () => {
    const google = new FakeGoogle();
    google.trash.add(fakeDedupKey(1));
    google.emptyTrash();
    expect(await new GoogleTrash(google.run).restore('acc', [{ ...target(1), takenAtMs: null }])).toEqual([{ dedupKey: fakeDedupKey(1), succeeded: true, error: null }]);
    expect(google.libraryReads()).toBe(0);
  });

  it('sends at most 50 photos a request', async () => {
    const google = new FakeGoogle();
    await new GoogleTrash(google.run).moveToTrash('acc', Array.from({ length: 120 }, (_, i) => target(i)));
    expect(google.calls.filter((c) => c.op === 'moveToTrash').map((c) => (c.params['dedupKeys'] as string[]).length)).toEqual([50, 50, 20]);
  });

  it('a request that failed after doing its work still counts as done', async () => {
    const google = new FakeGoogle();
    google.fail = { error: { kind: 'TRANSIENT', message: 'connection reset' }, workDone: true };
    expect(await new GoogleTrash(google.run).moveToTrash('acc', [target(1)])).toEqual([{ dedupKey: fakeDedupKey(1), succeeded: true, error: null }]);
  });

  it('a passing failure is uncertain (tried again later); a changed answer from Google stops the queue, saying so', async () => {
    const google = new FakeGoogle();
    const trash = new GoogleTrash(google.run);
    google.fail = { error: { kind: 'TRANSIENT', message: 'connection reset' }, workDone: false };
    expect(await trash.moveToTrash('acc', [target(1)])).toEqual([{ dedupKey: fakeDedupKey(1), succeeded: false, uncertain: true, error: 'connection reset' }]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    google.fail = { error: { kind: 'PROTOCOL', message: 'shape changed' }, workDone: false };
    await expect(trash.moveToTrash('acc', [target(2)])).rejects.toThrow(INCOMPATIBLE_TEXT);

    // The trash can't be read afterwards: nobody knows, so it is checked again later.
    google.unreadable = true;
    expect(await trash.moveToTrash('acc', [target(3)])).toMatchObject([{ dedupKey: fakeDedupKey(3), succeeded: false, uncertain: true }]);
    warn.mockRestore();
  });

  it('after Google limits requests it rests a minute before contacting Google again', async () => {
    let now = 0;
    const google = new FakeGoogle();
    const trash = new GoogleTrash(google.run, () => now);
    google.fail = { error: { kind: 'RATE_LIMIT', message: 'HTTP 429' }, workDone: false };
    await trash.moveToTrash('acc', [target(1)]);
    expect(trash.waitingReason()).toBe('Waiting: Google is limiting requests; trying again in a minute.');
    now += REST_AFTER_RATE_LIMIT_MS;
    expect(trash.waitingReason()).toBeNull();
  });

  it('rests too when Google limits the reading of its trash, or no Photos tab is signed in to read it', async () => {
    let now = 0;
    for (const [kind, reason] of [['RATE_LIMIT', /limiting requests/], ['NO_PHOTOS_TAB', /open Google Photos/], ['SESSION', /open Google Photos/]] as const) {
      const trash = new GoogleTrash(async () => ({ ok: false, error: { kind, message: 'refused' } }), () => now);
      await expect(trash.inTrash('acc', [fakeDedupKey(1)])).rejects.toThrow('The trash could not be read: refused');
      expect(trash.waitingReason(), kind).toMatch(reason);
      now += REST_AFTER_RATE_LIMIT_MS;
    }
  });

  it('without access to photos.google.com, rests saying so, and the photo is tried again later, not failed', async () => {
    const now = 0;
    const trash = new GoogleTrash(async () => ({ ok: false, error: { ...NO_SITE_ACCESS } }), () => now);
    expect(await trash.moveToTrash('acc', [target(1)])).toMatchObject([{ succeeded: false, uncertain: true }]);
    expect(trash.waitingReason()).toBe(NO_SITE_ACCESS_TRASH_TEXT);
  });

  it('Google answering yes while the photo stays where it was is a failure at once, saying so', async () => {
    const google = new FakeGoogle();
    google.library.set(fakeDedupKey(1), fakeTakenAtMs(1));
    const trash = new GoogleTrash(async (account, op, params) => (op === 'listTrashPage' || op === 'listLibraryPage' ? google.run(account, op, params) : { ok: true, data: { sent: 1 } }));
    expect(await trash.moveToTrash('acc', [target(1)])).toEqual([{ dedupKey: fakeDedupKey(1), succeeded: false, error: "Google Photos accepted the request, but the photo is not in Google Photos' trash" }]);
    google.trash.add(fakeDedupKey(2));
    expect(await trash.restore('acc', [target(2)])).toEqual([{ dedupKey: fakeDedupKey(2), succeeded: false, error: "Google Photos accepted the request, but the photo is still in Google Photos' trash" }]);
  });

  it(`a photo Google keeps failing to move is sent ${MAX_SENDS_PER_PHOTO} times, then has failed, saying why`, async () => {
    const google = new FakeGoogle();
    const trash = new GoogleTrash(google.run);
    for (let send = 1; send < MAX_SENDS_PER_PHOTO; send++) {
      google.fail = { error: { kind: send % 2 === 0 ? 'RPC_ERROR' : 'TRANSIENT', message: 'connection reset' }, workDone: false };
      expect(await trash.moveToTrash('acc', [target(1)]), `send ${send}`).toMatchObject([{ succeeded: false, uncertain: true }]);
    }
    google.fail = { error: { kind: 'TRANSIENT', message: 'connection reset' }, workDone: false };
    expect(await trash.moveToTrash('acc', [target(1)])).toEqual([{
      dedupKey: fakeDedupKey(1),
      succeeded: false,
      error: `Tried ${MAX_SENDS_PER_PHOTO} times, but the photo is not in Google Photos' trash (last problem: connection reset)`,
    }]);
    expect(google.changes()).toHaveLength(MAX_SENDS_PER_PHOTO);
  });

  it('only failures tried again at once count: not resting, waiting for Google Photos, or an unreadable trash; a success starts again', async () => {
    let now = 0;
    const google = new FakeGoogle();
    const trash = new GoogleTrash(google.run, () => now);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sendFailing = async (kind: 'TRANSIENT' | 'RATE_LIMIT' | 'NO_PHOTOS_TAB' | 'SESSION', key = 1) => {
      now += REST_AFTER_RATE_LIMIT_MS; // past any rest
      google.fail = { error: { kind, message: kind }, workDone: false };
      return (await trash.moveToTrash('acc', [target(key)]))[0]!;
    };
    for (let i = 0; i < MAX_SENDS_PER_PHOTO - 1; i++) expect((await sendFailing('TRANSIENT')).uncertain).toBe(true);
    for (const kind of ['RATE_LIMIT', 'NO_PHOTOS_TAB', 'SESSION'] as const) expect((await sendFailing(kind)).uncertain, kind).toBe(true);
    // Held back while resting: nothing was sent, nothing is counted.
    google.fail = { error: { kind: 'RATE_LIMIT', message: 'HTTP 429' }, workDone: false };
    await trash.moveToTrash('acc', [target(2)]);
    expect(await trash.moveToTrash('acc', [target(1)])).toMatchObject([{ uncertain: true, error: 'Waiting before trying again' }]);
    // The trash could not be read afterwards: where the photo is is unknown, so not counted either.
    now += REST_AFTER_RATE_LIMIT_MS;
    google.unreadable = true;
    google.fail = { error: { kind: 'TRANSIENT', message: 'connection reset' }, workDone: false };
    expect(await trash.moveToTrash('acc', [target(1)])).toMatchObject([{ uncertain: true }]);
    google.unreadable = false;
    // Another photo's count is its own; a photo that reached the trash starts again.
    expect((await sendFailing('TRANSIENT', 3)).uncertain).toBe(true);
    expect(await trash.moveToTrash('acc', [target(3)])).toMatchObject([{ succeeded: true }]);
    google.trash.delete(fakeDedupKey(3));
    for (let i = 0; i < MAX_SENDS_PER_PHOTO - 1; i++) expect((await sendFailing('TRANSIENT', 3)).uncertain).toBe(true);
    // Photo 1's last counted send.
    expect(await sendFailing('TRANSIENT')).toMatchObject({ succeeded: false, error: expect.stringMatching(/^Tried 5 times/) });
    warn.mockRestore();
  });
});

describe('the trash queue with the real trash', () => {
  async function setup() {
    const factory = new IDBFactory();
    const review = new IndexedDbReviewStore(factory);
    const inventory = newStore();
    await scan(new FakePhotos(Array.from({ length: 6 }, (_, i) => fakeItem(i))), inventory);
    const classification = await classifyLatest(inventory);
    let now = NOW;
    const google = new FakeGoogle();
    for (let i = 0; i < 6; i++) google.library.set(fakeDedupKey(i), fakeTakenAtMs(i));
    const trash = new GoogleTrash(google.run, () => now);
    const deps: TrashQueueDeps = { account: 'account-a', review, trash, classify: async () => classification, paused: async () => null, now: () => now };
    return { review, google, deps, later: (ms: number) => void (now += ms) };
  }

  it('a passing failure is sent again on a later pass, without re-approving', async () => {
    const { review, google, deps } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1)], [mk('lib-0'), mk('lib-1')], NOW);
    google.fail = { error: { kind: 'TRANSIENT', message: 'connection reset' }, workDone: false };
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['UNCERTAIN'])).toHaveLength(1);
    await processTrashQueue(deps); // checked: not in the trash, still approved: queued again
    await processTrashQueue(deps); // sent
    expect(await review.jobs('account-a', ['COMPLETED'])).toHaveLength(1);
    expect(google.trash.has(fakeDedupKey(1))).toBe(true);
  });

  it(`a photo Google keeps refusing is not sent without end: after ${MAX_SENDS_PER_PHOTO} tries it has failed, saying why`, async () => {
    const { review, google, deps } = await setup();
    deps.trash = new GoogleTrash(async (account, op, params) => {
      if (op === 'moveToTrash') google.fail = { error: { kind: 'RPC_ERROR', message: 'RPC XwAOJf returned error code 9', rpcCode: 9 }, workDone: false };
      return google.run(account, op, params);
    });
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1)], [mk('lib-0'), mk('lib-1')], NOW);
    for (let pass = 0; pass < MAX_SENDS_PER_PHOTO * 3; pass++) await processTrashQueue(deps);
    expect(google.changes()).toEqual(Array.from({ length: MAX_SENDS_PER_PHOTO }, () => `moveToTrash: ${fakeDedupKey(1)}`));
    expect(await review.jobs('account-a', ['FAILED'])).toMatchObject([{
      mediaKey: 'lib-1',
      attempts: MAX_SENDS_PER_PHOTO,
      lastError: `Tried ${MAX_SENDS_PER_PHOTO} times, but the photo is not in Google Photos' trash (last problem: RPC XwAOJf returned error code 9)`,
    }]);
    expect((await readTrashQueueStatus(deps)).counts).toEqual({ FAILED: 1 });
    expect(await review.trashWorkAccounts()).toEqual([]);
  });

  it('a changed trash-list answer stops the account instead of being retried', async () => {
    const { review, google, deps } = await setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let trashReads = 0;
    deps.trash = new GoogleTrash(async (account, op, params) => {
      if (op === 'listTrashPage') {
        trashReads++;
        return { ok: false, error: { kind: 'PROTOCOL', message: 'Trash item shape changed' } };
      }
      return google.run(account, op, params);
    });
    deps.batchSize = 1;
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1), target(2)], [mk('lib-0'), mk('lib-1'), mk('lib-2')], NOW);

    expect((await processTrashQueue(deps)).waitingReason).toBe(INCOMPATIBLE_TEXT);
    expect((await readTrashQueueStatus(deps)).waitingReason).toBe(INCOMPATIBLE_TEXT);
    expect((await processTrashQueue(deps)).waitingReason).toBe(INCOMPATIBLE_TEXT);

    expect(trashReads).toBe(1);
    expect(google.changes()).toEqual([`moveToTrash: ${fakeDedupKey(1)}`]);
    expect(await review.trashWorkAccounts()).toEqual([]);
    expect(await review.jobs('account-a', ['SENDING', 'QUEUED'])).toMatchObject([
      { mediaKey: 'lib-1', state: 'SENDING', stoppedReason: INCOMPATIBLE_TEXT },
      { mediaKey: 'lib-2', state: 'QUEUED', stoppedReason: INCOMPATIBLE_TEXT },
    ]);
    warn.mockRestore();
  });

  it('a trash listing that repeats a page token stops the account instead of looping', async () => {
    const { review, google, deps } = await setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let trashReads = 0;
    deps.trash = new GoogleTrash(async (account, op, params) => {
      if (op === 'listTrashPage') {
        trashReads++;
        return { ok: true, data: { dedupKeys: [], nextPageToken: 'same-token', accountFingerprint: account } };
      }
      return google.run(account, op, params);
    });
    deps.batchSize = 1;
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1), target(2)], [mk('lib-0'), mk('lib-1'), mk('lib-2')], NOW);

    expect((await processTrashQueue(deps)).waitingReason).toBe(INCOMPATIBLE_TEXT);
    expect(trashReads).toBe(2);
    warn.mockRestore();
  });

  it('an empty trash page that carries a next-page token is followed to the photos after it', async () => {
    const { review, google, deps } = await setup();
    deps.trash = new GoogleTrash(async (account, op, params) => {
      if (op === 'listTrashPage' && params['pageToken'] === undefined) {
        return { ok: true, data: { dedupKeys: [], nextPageToken: '0', accountFingerprint: account } };
      }
      return google.run(account, op, params);
    });
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1)], [mk('lib-0'), mk('lib-1')], NOW);
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['COMPLETED'])).toHaveLength(1);
  });

  it('while Google is limiting requests the queue waits, saying so, and contacts Google not at all', async () => {
    const { review, google, deps, later } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1)], [mk('lib-0'), mk('lib-1')], NOW);
    google.fail = { error: { kind: 'RATE_LIMIT', message: 'HTTP 429' }, workDone: false };
    expect((await processTrashQueue(deps)).waitingReason).toBe('Waiting: Google is limiting requests; trying again in a minute.');
    const calls = google.calls.length;
    expect((await processTrashQueue(deps)).waitingReason).toMatch(/limiting requests/);
    expect(google.calls).toHaveLength(calls);
    later(REST_AFTER_RATE_LIMIT_MS);
    await processTrashQueue(deps);
    await processTrashQueue(deps);
    expect(google.trash.has(fakeDedupKey(1))).toBe(true);
  });

  it('when the trash cannot be read after a restore, the queue rests a minute, saying so, then finishes the restore', async () => {
    const { review, google, deps, later } = await setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1)], [mk('lib-0'), mk('lib-1')], NOW);
    await processTrashQueue(deps);
    await review.undoLast('account-a', NOW);
    // As behind a VPN that blocks it: the restore goes through, but the trash can't be listed.
    google.unreadable = true;
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['RESTORE_REQUESTED'])).toMatchObject([{ lastError: "Couldn't check Google Photos' trash afterwards" }]);
    const calls = google.calls.length;
    expect((await processTrashQueue(deps)).waitingReason).toBe(UNREADABLE_TRASH_WAIT);
    later(REST_AFTER_UNREADABLE_TRASH_MS - 1);
    await processTrashQueue(deps);
    expect(google.calls).toHaveLength(calls);
    // The trash loads again: the next pass after the rest confirms the photo is back.
    google.unreadable = false;
    later(1);
    await processTrashQueue(deps);
    expect(await review.jobs('account-a', ['RESTORED'])).toHaveLength(1);
    warn.mockRestore();
  });

  it('undo restores a photo already in the real trash', async () => {
    const { review, google, deps } = await setup();
    await review.recordDecision('account-a', 'g1', 'APPROVED', [target(1)], [mk('lib-0'), mk('lib-1')], NOW);
    await processTrashQueue(deps);
    expect(google.trash.has(fakeDedupKey(1))).toBe(true);
    await review.undoLast('account-a', NOW);
    await processTrashQueue(deps);
    expect(google.trash.has(fakeDedupKey(1))).toBe(false);
    expect(await review.jobs('account-a', ['RESTORED'])).toHaveLength(1);
  });
});
