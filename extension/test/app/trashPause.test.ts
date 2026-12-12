// The developer's pause switch (duplicates/trashPause.ts, site/status.json), through the trash queue: paused, not
// paused, unreachable, broken and aimed at older versions. docs/pause-switch.md says how it is used.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import { processTrashQueue, readTrashQueueStatus, type TrashQueueDeps } from '../../src/app/duplicates/trash';
import { compareVersions, DEFAULT_PAUSE_MESSAGE, pausedText, STATUS_CACHE_MS, STATUS_URL, TrashPause, type PauseChannel } from '../../src/app/duplicates/trashPause';
import { classifyLatest, fakeDedupKey, fakeItem, FakePhotos, FakeTrash, FakeWebsite, newStore, NOW, scan, mk, fakeDecisionItem } from './fakes';

afterEach(() => { vi.restoreAllMocks(); });

const item = (i: number) => fakeDecisionItem(i);

/** A queue with photo 1 approved, reading [website]'s switch as [version] at the test's clock. */
async function setup(version = '0.6.16.1') {
  const review = new IndexedDbReviewStore(new IDBFactory());
  const trash = new FakeTrash();
  const inventory = newStore();
  await scan(new FakePhotos(Array.from({ length: 3 }, (_, i) => fakeItem(i))), inventory);
  const classification = await classifyLatest(inventory);
  const website = new FakeWebsite();
  const clock = { ms: NOW };
  const pause = website.pause(() => clock.ms, version);
  const deps: TrashQueueDeps = { account: 'account-a', review, trash, classify: async () => classification, paused: () => pause.reason(), now: () => clock.ms };
  await review.recordDecision('account-a', 'g1', 'APPROVED', [item(1)], [mk('lib-0'), mk('lib-1')], NOW);
  const inTrash = async () => (await trash.inTrash('account-a', [fakeDedupKey(1)])).get(fakeDedupKey(1));
  return { review, trash, website, clock, deps, inTrash };
}

describe("the developer's pause switch, through the trash queue", () => {
  it('not paused: the photo goes, after one request for the file that carries nothing about the user', async () => {
    const { deps, website, inTrash } = await setup();
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { COMPLETED: 1 }, paused: false, waitingReason: null });
    expect(await inTrash()).toBe(true);
    expect(website.requests).toHaveLength(1);
    const { url, init } = website.requests[0]!;
    // A query string that changes every minute, to skip GitHub Pages' cache; no cookie, no referrer, nothing else.
    expect(url).toBe(`${STATUS_URL}?minute=${Math.floor(NOW / 60_000)}`);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(init.headers).toBeUndefined();
    expect(init.body).toBeUndefined();
  });

  it('paused: nothing is sent; the photo waits, queued, with the message, and goes once the switch is off', async () => {
    const { deps, website, clock, review, inTrash } = await setup();
    website.status = { pauseTrashing: true, message: 'Google changed how its trash answers; an update is on its way.' };
    const paused = await processTrashQueue(deps);
    expect(paused).toEqual({
      counts: { QUEUED: 1 }, checkingFirst: false, paused: true,
      waitingReason: 'Trashing is paused for now. Google changed how its trash answers; an update is on its way. ' +
        'Nothing in your library was changed; approved photos wait here and go to the trash once it resumes.',
    });
    expect(await inTrash()).toBe(false);
    expect(await review.jobs('account-a', ['QUEUED'])).toHaveLength(1);
    // The review tab's banner reads the same, without sending anything.
    expect(await readTrashQueueStatus(deps)).toEqual(paused);

    website.status = { pauseTrashing: false };
    // Read again only once the reading is a few minutes old.
    clock.ms += STATUS_CACHE_MS - 1;
    expect(await processTrashQueue(deps)).toMatchObject({ paused: true });
    expect(website.requests).toHaveLength(1);
    clock.ms += 1;
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { COMPLETED: 1 }, paused: false });
    expect(website.requests).toHaveLength(2);
    expect(await inTrash()).toBe(true);
  });

  it('paused: an undo’s restore waits too', async () => {
    const { deps, website, clock, review, inTrash } = await setup();
    await processTrashQueue(deps);
    await review.undoLast('account-a', NOW);
    website.status = { pauseTrashing: true, message: '' };
    clock.ms += STATUS_CACHE_MS;
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { RESTORE_REQUESTED: 1 }, paused: true, waitingReason: pausedText('') });
    expect(await inTrash()).toBe(true);
  });

  it('nothing to send: the website is not asked', async () => {
    const { deps, website, review } = await setup();
    await review.undoLast('account-a', NOW); // cancelled before it was sent
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { CANCELLED: 1 }, paused: false });
    expect(await readTrashQueueStatus(deps)).toMatchObject({ paused: false });
    expect(website.requests).toHaveLength(0);
  });

  it.each([
    ['unreachable', 'unreachable'],
    ['missing (HTTP 404)', 'not found'],
    ['not JSON', '<html>Site under maintenance</html>'],
    ['JSON without a true or false pauseTrashing', '{"pauseTrashing": "yes"}'],
    ['a list', '[true]'],
  ])('a file %s fails open: trashing carries on, with a warning', async (_, status) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, website, inTrash } = await setup();
    website.status = status;
    expect(await processTrashQueue(deps)).toMatchObject({ counts: { COMPLETED: 1 }, paused: false });
    expect(await inTrash()).toBe(true);
    expect(warn).toHaveBeenCalledWith('Photo Cleaner: the pause switch could not be read, so trashing carries on', expect.anything());
  });

  it.each([
    ['0.6.16.1', '0.6.17', true],
    ['0.6.16', '0.6.16.2', true],
    ['0.6.17', '0.6.17', false],
    ['0.6.17.1', '0.6.17', false],
    ['0.7.0', '0.6.17', false],
    ['0.10.0', '0.9.9', false],
  ])('aimed at older versions: %s with pauseVersionsBelow %s is paused: %s', async (version, below, expected) => {
    const { deps, website, inTrash } = await setup(version);
    website.status = { pauseTrashing: true, message: 'Update Photo Cleaner to trash again.', pauseVersionsBelow: below };
    expect(await processTrashQueue(deps)).toMatchObject({ paused: expected });
    expect(await inTrash()).toBe(!expected);
  });

  it('once it says pause, it pauses: an unusable version or message pauses every version, in the default words', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { deps, website } = await setup('0.9.0');
    website.status = { pauseTrashing: true, message: 42, pauseVersionsBelow: 'next week' };
    expect(await processTrashQueue(deps)).toMatchObject({ paused: true, waitingReason: pausedText(DEFAULT_PAUSE_MESSAGE) });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('every version pauses'));
  });

  it('a long message is cut short; a message without a full stop gets one', () => {
    expect(pausedText('Back soon')).toContain('Trashing is paused for now. Back soon. Nothing');
    expect(pausedText('')).toContain(`Trashing is paused for now. ${DEFAULT_PAUSE_MESSAGE} Nothing`);
    expect(compareVersions('0.6.16.1', '0.6.17')).toBe(-1);
    expect(compareVersions('1.0', '1.0.0.0')).toBe(0);
  });

  it('pages share a reading: what one page read counts in the others, so the banner follows the queue', async () => {
    const listeners: ((event: MessageEvent<unknown>) => void)[] = [];
    const channel = (): PauseChannel => ({
      postMessage: (data: unknown) => { for (const l of listeners) l({ data } as MessageEvent<unknown>); },
      addEventListener: ((_: string, l: (event: MessageEvent<unknown>) => void) => listeners.push(l)) as PauseChannel['addEventListener'],
    });
    const website = new FakeWebsite();
    let clock = NOW;
    const engine = new TrashPause({ fetch: website.fetch, now: () => clock, version: '0.6.16.1', channel: channel() });
    const tab = new TrashPause({ fetch: website.fetch, now: () => clock, version: '0.6.16.1', channel: channel() });
    expect(await tab.reason()).toBeNull();
    website.status = { pauseTrashing: true, message: 'Back soon.' };
    clock += STATUS_CACHE_MS;
    expect(await engine.reason()).toContain('Back soon.');
    // The tab's own reading is still fresh, but the engine's is newer.
    clock += 1;
    expect(await tab.reason()).toContain('Back soon.');
    expect(website.requests).toHaveLength(2);
  });

  it('the published file is valid and does not pause', () => {
    const published = JSON.parse(readFileSync(new URL('../../../site/status.json', import.meta.url), 'utf8')) as unknown;
    expect(published).toMatchObject({ pauseTrashing: false });
  });
});
