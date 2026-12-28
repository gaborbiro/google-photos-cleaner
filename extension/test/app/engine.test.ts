// The background page, where scans and analyses run, is an offscreen document: Chrome gives it only
// runtime messaging. Anything else it touches throws, the page stops before it runs a single job,
// and every scan sits at "Scanning" with nothing read (as with getManifest in 0.4.33).

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENGINE_STARTED_KEY } from '../../src/app/shared/constants';
import { ALIVE_EVERY_MS, jobId, startAnalysisJob, startAutomaticScanJob, startScanJob } from '../../src/app/shared/job';
import { IndexedDbPreferences } from '../../src/app/shared/preferences';
import { NO_ANALYSIS } from '../../src/app/ai/analysis';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import { IndexedDbInventoryStore } from '../../src/app/scan/inventoryStore';
import { IndexedDbProblemLog } from '../../src/app/shared/problemLog';
import { IndexedDbJobStore } from '../../src/app/shared/store';
import type { OpResult, PageOp } from '../../src/shared/protocol';
import { fakeDedupKey, fakeItem, FakeGoogle, FakePhotos, NOW, scan, mk, fakeDecisionItem } from './fakes';

// The AI model isn't needed to start, nor for a scan.
vi.mock('../../src/app/ai/embedder', () => ({
  TransformersEmbedder: class {},
  decodePreview: async () => { throw new Error('not used'); },
}));
vi.mock('../../src/app/ai/faceWorkerClient', () => ({
  faceWorker: () => ({ find: async () => { throw new Error('not used'); } }),
}));

// The page waits before asking to be closed (idleGrace.ts); most tests don't wait for that.
vi.mock('../../src/app/engine/idleGrace', () => ({ IDLE_GRACE_MS: 0 }));

/** What Chrome gives an offscreen document: runtime messaging. Reaching for anything else fails, as in Chrome. */
const MESSAGING = new Set(['id', 'getURL', 'sendMessage', 'onMessage', 'connect', 'onConnect']);

function offscreenChrome(answer: (message: { kind: string; account?: string; op?: PageOp; params?: Record<string, unknown> }) => unknown) {
  const runtime: Record<string, unknown> = {
    id: 'photo-cleaner',
    getURL: (path: string) => `chrome-extension://photo-cleaner/${path}`,
    sendMessage: vi.fn(async (message: { kind: string; account?: string; op?: PageOp; params?: Record<string, unknown> }) => answer(message)),
    onMessage: { addListener: () => {} },
    connect: () => { throw new Error('not used'); },
    onConnect: { addListener: () => {} },
  };
  const strict = new Proxy(runtime, {
    get(target, name) {
      if (typeof name === 'string' && !MESSAGING.has(name)) throw new TypeError(`chrome.runtime.${name} is not available in an offscreen document`);
      return target[name as string];
    },
  });
  return { chrome: new Proxy({ runtime: strict }, {
    get(target, name) {
      if (name !== 'runtime') throw new TypeError(`chrome.${String(name)} is not available in an offscreen document`);
      return target.runtime;
    },
  }), sendMessage: runtime['sendMessage'] as ReturnType<typeof vi.fn> };
}

let generation = 0;
/** What the page listens for (an offscreen document is a window; the tests run without one). */
let pageEvents = new Map<string, () => void>();

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  pageEvents = new Map();
  vi.stubGlobal('addEventListener', (type: string, listener: () => void) => pageEvents.set(type, listener));
  // Each test's background page hears only its own test's saved changes (Node's channels span the file).
  const scope = ++generation;
  vi.stubGlobal('BroadcastChannel', class extends BroadcastChannel {
    constructor(name: string) {
      super(`${name}#${scope}`);
    }
  });
});

afterEach(() => {
  vi.doMock('../../src/app/engine/idleGrace', () => ({ IDLE_GRACE_MS: 0 }));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sentKinds = (sendMessage: ReturnType<typeof vi.fn>) => sendMessage.mock.calls.map(([m]) => (m as { kind: string; op?: string }).op ?? (m as { kind: string }).kind);

describe('the background page', () => {
  it('starts with only what Chrome gives an offscreen document, and asks to be closed with nothing to run', async () => {
    const { chrome, sendMessage } = offscreenChrome(() => undefined);
    vi.stubGlobal('chrome', chrome);
    await import('../../src/app/engine/main');
    await vi.waitFor(() => expect(sentKinds(sendMessage)).toEqual(['app-engine-idle']), { timeout: 3_000 });
  });

  it('stays open for a while with nothing to run, so a resume reuses the page and its loaded model, and only then asks to be closed', async () => {
    const GRACE_MS = 600;
    vi.doMock('../../src/app/engine/idleGrace', () => ({ IDLE_GRACE_MS: GRACE_MS }));
    const askedAt: number[] = [];
    const { chrome } = offscreenChrome((message) => {
      if (message.kind === 'app-engine-idle') askedAt.push(Date.now());
      return undefined;
    });
    vi.stubGlobal('chrome', chrome);
    const started = Date.now();
    await import('../../src/app/engine/main');
    await new Promise((resolve) => setTimeout(resolve, GRACE_MS / 2));
    expect(askedAt).toEqual([]);
    await vi.waitFor(() => expect(askedAt).toHaveLength(1), { timeout: 3_000 });
    expect(askedAt[0]! - started).toBeGreaterThanOrEqual(GRACE_MS - 50);
  });

  it('does not ask to be closed while a job it picked up during the wait runs, and waits again after it', async () => {
    const GRACE_MS = 600;
    vi.doMock('../../src/app/engine/idleGrace', () => ({ IDLE_GRACE_MS: GRACE_MS }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const jobs = new IndexedDbJobStore(indexedDB);
    const askedAt: number[] = [];
    const { chrome } = offscreenChrome((message): OpResult | undefined => {
      if (message.kind === 'app-engine-idle') askedAt.push(Date.now());
      if (message.kind !== 'app-run-op') return undefined;
      if (message.op === 'status') return { ok: true, data: { accountFingerprint: 'account-a' } };
      return { ok: false, error: { kind: 'PROTOCOL', message: 'Library page is not an array', diagnostic: { rpcId: 'lcxiM', at: null, answer: { k1: 's:6' }, focus: null, envelope: null, cause: null } } };
    });
    vi.stubGlobal('chrome', chrome);
    await import('../../src/app/engine/main');
    await new Promise((resolve) => setTimeout(resolve, GRACE_MS / 2));
    await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', Date.now()));
    await vi.waitFor(async () => expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'failed' }), { timeout: 5_000 });
    const endedAt = Date.now();
    expect(askedAt).toEqual([]); // the wait that started at the beginning is over by now, and it was cancelled
    await vi.waitFor(() => expect(askedAt).toHaveLength(1), { timeout: 3_000 });
    expect(askedAt[0]! - endedAt).toBeGreaterThanOrEqual(GRACE_MS - 100);
  });

  it('gives the AI its graphics memory back when the page goes away (Firefox kept 0.7 GB of every closed page, 2026-12-27)', async () => {
    const release = vi.fn();
    vi.doMock('../../src/app/ai/embedder', () => ({
      TransformersEmbedder: class {
        release = release;
      },
      decodePreview: async () => { throw new Error('not used'); },
    }));
    const { chrome, sendMessage } = offscreenChrome(() => undefined);
    vi.stubGlobal('chrome', chrome);
    await import('../../src/app/engine/main');
    await vi.waitFor(() => expect(sentKinds(sendMessage)).toEqual(['app-engine-idle']), { timeout: 3_000 });
    expect(release).not.toHaveBeenCalled();
    pageEvents.get('pagehide')!();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('runs a scan there: one that stops on a changed answer is saved as stopped, with its problem kept, before it asks to be closed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', Date.now()));
    const { chrome, sendMessage } = offscreenChrome((message): OpResult | undefined => {
      if (message.kind !== 'app-run-op') return undefined;
      if (message.op === 'status') return { ok: true, data: { accountFingerprint: 'account-a' } };
      return { ok: false, error: { kind: 'PROTOCOL', message: 'Library page is not an array', diagnostic: { rpcId: 'lcxiM', at: null, answer: { k1: 's:6' }, focus: null, envelope: null, cause: null } } };
    });
    vi.stubGlobal('chrome', chrome);
    await import('../../src/app/engine/main');
    await vi.waitFor(async () => expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'failed' }), { timeout: 5_000 });
    const sent = () => sentKinds(sendMessage);
    await vi.waitFor(() => expect(sent().lastIndexOf('app-engine-idle')).toBeGreaterThan(sent().indexOf('listLibraryPage')), { timeout: 3_000 });
    // (It also says it is idle each time a saved change finds nothing new to run; the service worker closes it only with no job running.)
    // Keeping the computer awake is asked beside the scan's reads, in no fixed order with them (tested below).
    // The listings are read side by side (2026-12-27): the library's first request is joined by those of the other streams
    // if they started before the library's answer stopped them. Only reads are ever sent.
    const reads = sent().filter((kind) => kind !== 'app-engine-idle' && kind !== 'app-keep-awake');
    expect(reads.slice(0, 1)).toEqual(['status']);
    expect(reads).toContain('listLibraryPage');
    expect(reads.every((kind) => ['status', 'listLibraryPage', 'listFavouritesPage', 'listAlbumsPage'].includes(kind))).toBe(true);
    // Each stream that got the changed answer logs it; the library's is among them.
    expect((await new IndexedDbProblemLog(indexedDB).recent(Date.now())).find((p) => p.where === 'scan: library')).toMatchObject({
      where: 'scan: library', kind: 'PROTOCOL', version: '0.0.0-test', request: { op: 'listLibraryPage', sent: [] }, answer: { rpcId: 'lcxiM', answer: { k1: 's:6' } },
    });
    // And the run's numbers, with how it ended.
    await vi.waitFor(async () => expect(await new IndexedDbProblemLog(indexedDB).recentRuns(Date.now())).toMatchObject([{
      type: 'run', outcome: 'failed', version: '0.0.0-test',
      stats: { stage: 'library read', listings: { 'session check': { pages: 1 } } },
    }]));
    expect(warn).toHaveBeenCalled();
  }, 10_000);

  it('runs queued trash work without a review tab and closes only after Google confirms it', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    await scan(new FakePhotos([fakeItem(0), fakeItem(1)]), new IndexedDbInventoryStore(indexedDB));
    const review = new IndexedDbReviewStore(indexedDB);
    await review.recordDecision('account-a', 'group-a', 'APPROVED', [fakeDecisionItem(1)], [mk('lib-0'), mk('lib-1')], NOW);
    const google = new FakeGoogle();
    const { chrome, sendMessage } = offscreenChrome((message) => {
      if (message.kind !== 'app-run-op') return undefined;
      return google.run(message.account!, message.op!, message.params ?? {});
    });
    vi.stubGlobal('chrome', chrome);

    await import('../../src/app/engine/main');

    await vi.waitFor(async () => expect(await review.jobs('account-a', ['COMPLETED'])).toHaveLength(1), { timeout: 5_000 });
    expect(google.changes()).toEqual([`moveToTrash: ${fakeDedupKey(1)}`]);
    expect(google.trash).toEqual(new Set([fakeDedupKey(1)]));
    await vi.waitFor(() => expect(sentKinds(sendMessage).at(-1)).toBe('app-engine-idle'), { timeout: 5_000 });
  }, 10_000);

  it('queued trash work on a scan out of date starts a check for new photos there, and sends nothing meanwhile (2026-12-08)', async () => {
    await scan(new FakePhotos([fakeItem(0), fakeItem(1)]), new IndexedDbInventoryStore(indexedDB));
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 25 * 3_600_000); // its albums were read in full more than a day ago
    const review = new IndexedDbReviewStore(indexedDB);
    await review.recordDecision('account-a', 'group-a', 'APPROVED', [fakeDecisionItem(1)], [mk('lib-0'), mk('lib-1')], NOW);
    const { chrome, sendMessage } = offscreenChrome((message) => {
      if (message.kind !== 'app-run-op') return undefined;
      if (message.op === 'status') return { ok: true, data: { accountFingerprint: 'account-a' } };
      return new Promise(() => {}); // the check reads on
    });
    vi.stubGlobal('chrome', chrome);
    const jobs = new IndexedDbJobStore(indexedDB);

    await import('../../src/app/engine/main');

    await vi.waitFor(async () => expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'running', startedAtMs: NOW + 25 * 3_600_000 }), { timeout: 5_000 });
    await vi.waitFor(() => expect(sentKinds(sendMessage)).toContain('listLibraryPage'), { timeout: 5_000 });
    expect(sentKinds(sendMessage)).not.toContain('moveToTrash');
    expect(await review.jobs('account-a', ['QUEUED'])).toHaveLength(1);
  }, 10_000);

  describe("Photo Cleaner's own check for new photos on opening (2026-12-10)", () => {
    // More than the speed check's photos, so the analysis goes on past it.
    const items = Array.from({ length: 15 }, (_, i) => fakeItem(i));
    /** Google Photos through the page script's operations: [items] in the library, nothing else. */
    function googleWith(message: { kind: string; op?: PageOp }): OpResult | undefined {
      if (message.kind !== 'app-run-op') return undefined;
      const account = { accountFingerprint: 'account-a' };
      switch (message.op) {
        case 'status': return { ok: true, data: account };
        case 'listLibraryPage': return { ok: true, data: { items, nextPageToken: null, ...account } };
        case 'listFavouritesPage': case 'listArchivePage': return { ok: true, data: { items: [], nextPageToken: null, ...account } };
        case 'listDocumentAlbums': return { ok: true, data: { albums: [], ...account } };
        case 'listAlbumsPage': return { ok: true, data: { albums: [], nextPageToken: null, ...account } };
        case 'fetchPreview': return { ok: true, data: { contentType: 'image/jpeg', base64: btoa(String.fromCharCode(1, 7)) } };
        default: return { ok: false, error: { kind: 'PROTOCOL', message: `not faked: ${message.op}` } };
      }
    }

    /** A scan at NOW, then the check on opening 18 hours later, run by the background page; the account's limit [limit]. */
    async function checkOnOpening(limit: number | null) {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const inventory = new IndexedDbInventoryStore(indexedDB);
      await scan(new FakePhotos(items), inventory);
      vi.spyOn(Date, 'now').mockReturnValue(NOW + 18 * 3_600_000);
      if (limit !== null) await new IndexedDbPreferences(indexedDB).setAutoAnalysisLimit('account-a', limit);
      const jobs = new IndexedDbJobStore(indexedDB);
      await jobs.update(jobId('library-scan', 'account-a'), () => startAutomaticScanJob('account-a', Date.now()));
      const { chrome, sendMessage } = offscreenChrome(googleWith);
      vi.stubGlobal('chrome', chrome);
      await import('../../src/app/engine/main');
      await vi.waitFor(async () => expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'finished' }), { timeout: 5_000 });
      // Done when nothing runs and it has asked to be closed (it uses chrome until then).
      const settled = () => vi.waitFor(async () => {
        expect((await jobs.all()).some((job) => job.status === 'running')).toBe(false);
        expect(sentKinds(sendMessage).at(-1)).toBe('app-engine-idle');
      }, { timeout: 5_000 });
      return { inventory, jobs, settled };
    }

    it('reads every album though a quick refresh could have built on the last read, then analyses the few new photos by itself', async () => {
      const { inventory, jobs, settled } = await checkOnOpening(null);
      const run = (await inventory.latestRun('account-a'))!;
      expect(run).toMatchObject({ status: 'COMPLETED', startedAtMs: NOW + 18 * 3_600_000 });
      expect(run.basisRunId ?? null).toBeNull();
      await vi.waitFor(async () => expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({ automatic: true }), { timeout: 5_000 });
      await settled();
    }, 10_000);

    it("the analysis after it keeps the user's Full speed choice: gentle waits on battery (2026-12-14)", async () => {
      Object.defineProperty(navigator, 'getBattery', { value: async () => ({ charging: false }), configurable: true });
      // The AI, as it is on a computer with a graphics card.
      vi.doMock('../../src/app/ai/embedder', () => ({
        TransformersEmbedder: class {
          async load() {}
          async embed() { return new Float32Array(32); }
        },
        decodePreview: async () => ({ data: Uint8ClampedArray.from([0, 100, 100, 255]), width: 1, height: 1 }),
      }));
      vi.doMock('../../src/app/ai/faceWorkerClient', () => ({ faceWorker: () => ({ find: async () => [] }) }));
      try {
        const { jobs } = await checkOnOpening(null);
        await vi.waitFor(async () => expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({
          automatic: true, fullSpeed: false, status: 'running', progress: { waiting: expect.stringContaining('on battery') as unknown },
        }), { timeout: 5_000 });
        // Stop it, so it doesn't wait on past the test.
        await jobs.update(jobId('analysis', 'account-a'), (job) => (job ? { ...job, status: 'paused' } : job));
      } finally {
        delete (navigator as { getBattery?: unknown }).getBattery;
      }
    }, 10_000);

    it('leaves more new photos than the limit for Check for new photos', async () => {
      const { jobs, settled } = await checkOnOpening(1);
      await settled();
      expect(await jobs.get(jobId('analysis', 'account-a'))).toBeNull();
    }, 10_000);
  });

  it('when the AI fails part-way through an analysis, it keeps the job running, logs the problem and asks for a fresh page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const items = Array.from({ length: 60 }, (_, i) => fakeItem(i));
    await scan(new FakePhotos(items), new IndexedDbInventoryStore(indexedDB));
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('analysis', 'account-a'), () => ({ ...startAnalysisJob('account-a', Date.now(), null, NO_ANALYSIS), fullSpeed: true }));
    let embedded = 0;
    // As on Linux with NVIDIA: the AI runtime fails inside WebGPU after a good number of photos.
    vi.doMock('../../src/app/ai/embedder', () => ({
      TransformersEmbedder: class {
        async load() {}
        async embed(image: { data: Uint8ClampedArray }) {
          if (++embedded > 40) throw new TypeError('Cannot read properties of undefined (reading \'destroy\')');
          const v = new Float32Array(32);
          v[image.data[0]! % 32] = 1;
          return v;
        }
      },
      decodePreview: async (p: { bytes: Uint8Array }) => ({ data: Uint8ClampedArray.from([p.bytes[0]!, 100, 100, 255]), width: 1, height: 1 }),
    }));
    vi.doMock('../../src/app/ai/faceWorkerClient', () => ({ faceWorker: () => ({ find: async () => [] }) }));
    const { chrome, sendMessage } = offscreenChrome((message) => {
      if (message.kind === 'app-idle-state') return 'idle';
      if (message.kind !== 'app-run-op') return true;
      if (message.op === 'status') return { ok: true, data: { accountFingerprint: 'account-a' } };
      if (message.op === 'listLibraryPage') {
        return { ok: true, data: { items: items.map((i) => ({ mediaKey: i.mediaKey, mediaType: i.mediaType, uploadedAtMs: i.takenAtMs, width: i.width, height: i.height, thumbUrl: i.thumbUrl })), nextPageToken: null, accountFingerprint: 'account-a' } };
      }
      if (message.op === 'fetchPreview') {
        const index = Number(String(message.params!['thumbUrl']).split('thumb-')[1]);
        return { ok: true, data: { contentType: 'image/jpeg', base64: btoa(String.fromCharCode(index, 7)) } };
      }
      return { ok: false, error: { kind: 'PROTOCOL', message: `not faked: ${message.op}` } };
    });
    vi.stubGlobal('chrome', chrome);
    await import('../../src/app/engine/main');

    await vi.waitFor(() => expect(sentKinds(sendMessage)).toContain('app-restart-engine'), { timeout: 8_000 });
    expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({ status: 'running' });
    expect(await new IndexedDbProblemLog(indexedDB).recent(Date.now())).toMatchObject([{
      where: 'analysis: the AI failed, starting afresh', kind: 'UNEXPECTED', message: 'TypeError: Cannot read properties of undefined (reading \'destroy\')',
    }]);
    await vi.waitFor(async () => expect((await new IndexedDbProblemLog(indexedDB).recentRuns(Date.now()))[0]).toMatchObject({ outcome: 'ai failed' }));
  }, 15_000);

  it('keeps the computer awake while a scan runs, and no longer once on battery (2026-12-23)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    let charging = true;
    Object.defineProperty(navigator, 'getBattery', { value: async () => ({ charging }), configurable: true });
    try {
      await new IndexedDbJobStore(indexedDB).update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', 1_000));
      const { chrome, sendMessage } = offscreenChrome((message) => (message.kind === 'app-run-op' ? new Promise(() => {}) : undefined));
      vi.stubGlobal('chrome', chrome);
      const asked = () => sendMessage.mock.calls.map(([m]) => m as { kind: string; on?: boolean }).filter((m) => m.kind === 'app-keep-awake').map((m) => m.on);
      await import('../../src/app/engine/main');
      await vi.waitFor(() => expect(asked()).toEqual([true]), { timeout: 3_000 });
      charging = false;
      vi.advanceTimersByTime(ALIVE_EVERY_MS);
      await vi.waitFor(() => expect(asked()).toEqual([true, false]), { timeout: 3_000 });
    } finally {
      delete (navigator as { getBattery?: unknown }).getBattery;
      vi.useRealTimers();
    }
  });

  it('says it has started, and while a request takes long, keeps saying the job is in hand', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', 1_000));
    const { chrome, sendMessage } = offscreenChrome((message) => {
      if (message.kind !== 'app-run-op') return undefined;
      if (message.op === 'status') return { ok: true, data: { accountFingerprint: 'account-a' } };
      return new Promise(() => {}); // Google takes its time
    });
    vi.stubGlobal('chrome', chrome);
    await import('../../src/app/engine/main');
    expect((globalThis as Record<string, unknown>)[ENGINE_STARTED_KEY]).toBe(true);
    await vi.waitFor(() => expect(sentKinds(sendMessage)).toContain('listLibraryPage'), { timeout: 3_000 });
    expect((await jobs.get(jobId('library-scan', 'account-a')))?.aliveAtMs).toBeUndefined();
    vi.advanceTimersByTime(ALIVE_EVERY_MS);
    await vi.waitFor(async () => expect((await jobs.get(jobId('library-scan', 'account-a')))?.aliveAtMs).toBeGreaterThan(1_000));
    vi.useRealTimers();
  });
});
