// The AI analysis, scenario by scenario, with a fake model and a fake clock against the real
// IndexedDB stores (in memory).

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as usage from '../../src/app/shared/usageClient';
import { IDBFactory } from 'fake-indexeddb';
import { AI_FAILED_TEXT, MODEL_FAILED_TEXT, MODEL_START_FAILED_TEXT, OUT_OF_MEMORY_TEXT, NETWORK_PATIENCE_MS, PHOTOS_BEFORE_RESTART, OFFLINE_TEXT, photosLeftToAnalyse, runAnalysis, type AnalysisProgress, type Embedder, type FaceFinder } from '../../src/app/ai/analysis';
import { FACE_INPUT, FACE_MODEL, type Face } from '../../src/app/ai/faces';
import { PlainError } from '../../src/app/shared/errors';
import { IndexedDbAnalysisStore } from '../../src/app/ai/analysisStore';
import { modelKey, PREVIEW_SIZE_PX, SPEED_CHECK_PHOTOS, type Detail } from '../../src/app/ai/model';
import type { RgbaImage } from '../../src/app/ai/quality';
import { IndexedDbInventoryStore } from '../../src/app/scan/inventoryStore';
import { SourceError } from '../../src/app/scan/source';
import { INCOMPATIBLE_TEXT, PREVIEWS_STOPPED_TEXT } from '../../src/app/shared/googleProblems';
import { AnalysisStats } from '../../src/app/shared/runStats';
import { fakeItem, fakeTakenAtMs, FakePhotos, scan, mk } from './fakes';

/** A fake model: each photo's fingerprint points in its own direction; every call takes [msPerPhoto]. */
class FakeEmbedder implements Embedder {
  readonly calls: { index: number; detail: Detail }[] = [];
  loadError: Error | null = null;
  /** The model's files are on this computer already: no download, so no progress (as ai/embedder.ts). */
  filesKept = false;
  constructor(private readonly clock: { now: number }, private readonly msPerPhoto: number) {}
  async load(onProgress: (fraction: number) => void) {
    if (this.loadError) throw this.loadError;
    if (this.filesKept) return;
    this.clock.now += 2_000; // a download takes a while: its progress is reported
    onProgress(0.5);
    onProgress(1);
  }
  async embed(image: RgbaImage, detail: Detail) {
    const index = image.data[0]!;
    this.calls.push({ index, detail });
    this.clock.now += this.msPerPhoto;
    const v = new Float32Array(32);
    v[index % 32] = 1;
    return v;
  }
}

/** A fake model that throws as the AI runtime did, on call [failAt] and every one after. */
class FailingEmbedder extends FakeEmbedder {
  readonly failure = new TypeError('Cannot read properties of undefined (reading \'destroy\')');
  private count = 0;
  constructor(clock: { now: number }, msPerPhoto: number, private readonly failAt: number) {
    super(clock, msPerPhoto);
  }
  override async embed(image: RgbaImage, detail: Detail) {
    if (++this.count >= this.failAt) throw this.failure;
    return super.embed(image, detail);
  }
}

const FACE: Face = { x: 0.3, y: 0.2, w: 0.4, h: 0.5, score: 0.98, cut: 0, marks: [0.42, 0.4, 0.58, 0.4, 0.5, 0.5, 0.44, 0.6, 0.56, 0.6] };

/** A fake face model: a face in every even-numbered photo, none in the others. */
class FakeFaces implements FaceFinder {
  readonly calls: number[] = [];
  async find(image: RgbaImage) {
    const index = image.data[0]!;
    this.calls.push(index);
    return index % 2 === 0 ? [FACE] : [];
  }
}

const decode = async (p: { bytes: Uint8Array }): Promise<RgbaImage> => ({ data: Uint8ClampedArray.from([p.bytes[0]!, 100, 100, 255]), width: 1, height: 1 });
afterEach(() => { vi.restoreAllMocks(); });

async function setup(library = Array.from({ length: 10 }, (_, i) => fakeItem(i))) {
  const factory = new IDBFactory();
  const inventory = new IndexedDbInventoryStore(factory);
  const store = new IndexedDbAnalysisStore(factory);
  const source = new FakePhotos(library);
  await scan(source, inventory);
  return { inventory, store, source };
}

async function analyse(
  env: Awaited<ReturnType<typeof setup>>,
  embedder: Embedder,
  clock: { now: number },
  opts: { shouldStop?: () => Promise<boolean>; waiting?: string | null; account?: string; decode?: typeof decode; newPhotosThisJob?: number | null; newAnalysedThisJob?: number; stats?: AnalysisStats; faces?: FaceFinder; takeFreshStart?: () => boolean } = {},
) {
  const progress: AnalysisProgress[] = [];
  const outcome = await runAnalysis({
    account: opts.account ?? 'account-a',
    source: env.source,
    inventory: env.inventory,
    store: env.store,
    takeFreshStart: opts.takeFreshStart,
    embedder,
    faces: opts.faces ?? new FakeFaces(),
    decode: opts.decode ?? decode,
    now: () => clock.now,
    sleep: async () => {},
    shouldStop: opts.shouldStop ?? (async () => false),
    pace: async (_last, show) => show(opts.waiting ?? null),
    onProgress: async (p) => void progress.push(p),
    prefetch: 2,
    newPhotosThisJob: opts.newPhotosThisJob,
    newAnalysedThisJob: opts.newAnalysedThisJob,
    stats: opts.stats,
  });
  return { outcome, progress };
}

describe('AI analysis', () => {
  it('usage follows successful model/progress/completion outcomes and identifies the no-work shortcut', async () => {
    const env = await setup();
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const clock = { now: 1000 };
    await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(events.mock.calls.map(([event]) => event.name)).toEqual([
      'analysis_started', 'model_load_started', 'model_ready',
      'analysis_progress', 'analysis_progress', 'analysis_progress', 'analysis_progress', 'analysis_finished',
    ]);
    expect(events.mock.calls.filter(([event]) => event.name === 'analysis_progress').map(([event]) => event.params)).toEqual([
      { milestone: 'first' }, { milestone: '25' }, { milestone: '50' }, { milestone: '75' },
    ]);
    events.mockClear();
    await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(events.mock.calls.map(([event]) => event)).toEqual([
      { name: 'analysis_started', params: { work_kind: 'no_work' } },
      { name: 'analysis_finished', params: { result: 'no_work', duration_bucket: 'under_10s' } },
    ]);
  });

  it('needs a finished library scan first', async () => {
    const factory = new IDBFactory();
    const clock = { now: 0 };
    const outcome = await runAnalysis({
      account: 'account-a', source: new FakePhotos([]), inventory: new IndexedDbInventoryStore(factory), store: new IndexedDbAnalysisStore(factory),
      embedder: new FakeEmbedder(clock, 100), faces: new FakeFaces(), decode, shouldStop: async () => false, pace: async () => {}, onProgress: async () => {},
    });
    expect(outcome.kind).toBe('not-started');
  });

  it('downloads the model, checks the speed, then analyses every photo once, newest first', async () => {
    const env = await setup();
    const clock = { now: 1_000 };
    const embedder = new FakeEmbedder(clock, 100); // 10 photos/s: a fast computer
    env.source.calls.length = 0;
    const { outcome, progress } = await analyse(env, embedder, clock);
    // From the scan's list, with its preview links: the library is not read a second time.
    expect(env.source.calls.filter((c) => c !== 'preview')).toEqual(['session']);
    expect(outcome).toEqual({ kind: 'completed' });
    expect(progress.some((p) => p.stage === 'model' && p.modelPercent === 50)).toBe(true);
    const last = progress.at(-1)!;
    expect(last).toMatchObject({ photos: 10, analysed: 10, failed: 0, detail: 140 });
    expect(last.speedCheckText).toContain('10.0 photos a second at detail 140');
    expect(await env.store.settings('account-a')).toMatchObject({ detail: 140, modelKey: modelKey(140) });
    // The speed check's photos are kept: each photo is fingerprinted exactly once.
    expect(embedder.calls.map((c) => c.index).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(embedder.calls[0]!.index).toBe(0); // the newest photo first
    const saved = await env.store.embeddings(modelKey(140), 'account-a');
    expect(saved).toHaveLength(10);
    expect(saved[0]!.quality).toMatchObject({ width: 1, height: 1 });
    expect(await env.store.embedding(modelKey(140), 'account-a', saved[0]!.mediaKey)).toEqual(saved[0]);
    expect(await env.store.embedding(modelKey(140), 'account-b', saved[0]!.mediaKey)).toBeNull();
    // What the keeper choice needs, from the scan's list.
    const info = await env.store.photoInfo('account-a');
    expect(info).toHaveLength(10);
    expect(info.find((i) => i.mediaKey === 'lib-3')).toEqual({ account: 'account-a', mediaKey: 'lib-3', uploadedAtMs: fakeItem(3).uploadedAtMs, width: 100, height: 100 });
  });

  it('says how far back it has analysed: the taken date of its oldest photo so far, which only goes back', async () => {
    const env = await setup();
    const clock = { now: 1_000 };
    const { progress } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    const reached = progress.map((p) => p.analysedBackToMs).filter((ms): ms is number => typeof ms === 'number');
    expect(reached.length).toBeGreaterThan(0);
    expect(reached).toEqual([...reached].sort((a, b) => b - a));
    // Newest first, so the last is the oldest photo of the library (fakeItem(9)).
    expect(progress.at(-1)!.analysedBackToMs).toBe(fakeTakenAtMs(9));
  });

  it('a later run over a few new photos says how far back it has got in its own photos, not in the whole library', async () => {
    const library = Array.from({ length: 10 }, (_, i) => fakeItem(i));
    const env = await setup(library);
    const clock = { now: 1_000 };
    await analyse(env, new FakeEmbedder(clock, 100), clock);
    // A new photo, newer than all: the next run analyses only it.
    const next = { ...env, source: new FakePhotos([fakeItem(-1), ...library]) };
    await scan(next.source, env.inventory);
    const { progress } = await analyse(next, new FakeEmbedder(clock, 100), clock);
    const reached = progress.map((p) => p.analysedBackToMs).filter((ms): ms is number => typeof ms === 'number');
    expect(reached.length).toBeGreaterThan(0);
    expect(reached.every((ms) => ms === fakeTakenAtMs(-1))).toBe(true); // not the library's oldest (fakeItem(9))
  });

  it('with the model’s files on this computer already, getting it ready reports no download percentage', async () => {
    const env = await setup();
    const clock = { now: 1_000 };
    const embedder = new FakeEmbedder(clock, 100);
    embedder.filesKept = true;
    const { outcome, progress } = await analyse(env, embedder, clock);
    expect(outcome).toEqual({ kind: 'completed' });
    const model = progress.filter((p) => p.stage === 'model');
    expect(model.length).toBeGreaterThan(0);
    expect(model.every((p) => p.modelPercent === null)).toBe(true);
  });

  it('a scan from before upload times were kept: the library is read again for them, then not again', async () => {
    const env = await setup(Array.from({ length: 10 }, (_, i) => {
      const { uploadedAtMs: _uploaded, ...item } = fakeItem(i);
      return item;
    }));
    const clock = { now: 1_000 };
    env.source.calls.length = 0;
    const { outcome } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(outcome).toEqual({ kind: 'completed' });
    expect(env.source.calls.filter((c) => c === 'library')).toHaveLength(4); // 10 photos, 3 a page
    const info = await env.store.photoInfo('account-a');
    expect(info).toHaveLength(10);
    expect(info.every((i) => i.uploadedAtMs === fakeItem(Number(i.mediaKey.slice('lib-'.length))).uploadedAtMs)).toBe(true);
    // A second run (nothing new) reads nothing.
    env.source.calls.length = 0;
    await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(env.source.calls).toEqual([]);
  });

  it('works through the photos newest first by when they were taken, whatever order the scan saved them in', async () => {
    // Saved by photo key, so lib-10 comes before lib-2; taken, lib-2 is newer.
    const env = await setup(Array.from({ length: 12 }, (_, i) => fakeItem(i)));
    const clock = { now: 1_000 };
    const embedder = new FakeEmbedder(clock, 100);
    await analyse(env, embedder, clock);
    expect(embedder.calls.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('looks for faces in every photo once, in its 640 px preview as the developer page does, and saves them', async () => {
    const env = await setup();
    const clock = { now: 1_000 };
    const faces = new FakeFaces();
    const { outcome, progress } = await analyse(env, new FakeEmbedder(clock, 100), clock, { faces });
    expect(outcome).toEqual({ kind: 'completed' });
    expect(faces.calls.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(env.source.previewSizes.filter((s) => s === FACE_INPUT)).toHaveLength(10);
    expect(env.source.previewSizes.every((s) => s === FACE_INPUT || s === PREVIEW_SIZE_PX)).toBe(true);
    const saved = new Map((await env.store.faces(FACE_MODEL, 'account-a')).map((f) => [f.mediaKey, f.faces]));
    expect(saved.size).toBe(10);
    expect([...saved.values()].filter((f) => f.length > 0)).toHaveLength(5);
    expect(await env.store.faces(FACE_MODEL, 'account-b')).toEqual([]);
    expect(progress.at(-1)).toMatchObject({ photos: 10, analysed: 10 });
    // Nothing left: the next run neither fetches nor looks again.
    const before = env.source.previewSizes.length;
    await analyse(env, new FakeEmbedder(clock, 100), clock, { faces });
    expect(env.source.previewSizes).toHaveLength(before);
    expect(faces.calls).toHaveLength(10);
  });

  it('a library analysed before faces were looked for gets its faces only: no fingerprint again, no AI model', async () => {
    const env = await setup();
    const clock = { now: 1_000 };
    await analyse(env, new FakeEmbedder(clock, 100), clock);
    const before = (await env.store.embeddings(modelKey(140), 'account-a')).map((e) => e.createdAtMs);
    // As before faces were looked for: the faces kept under another face model don't count.
    const keys = await env.store.facedKeys(FACE_MODEL, 'account-a');
    for (const mediaKey of keys) await env.store.saveFaces({ account: 'account-a', model: 'an older face model', mediaKey, faces: [] });
    const fresh = await setup();
    for (const e of await env.store.embeddings(modelKey(140), 'account-a')) await fresh.store.saveEmbedding(e);
    await fresh.store.saveSettings((await env.store.settings('account-a'))!);
    const embedder = new FakeEmbedder(clock, 100);
    embedder.loadError = new Error('the model is not needed for faces');
    const faces = new FakeFaces();
    const { outcome, progress } = await analyse(fresh, embedder, clock, { faces });
    expect(outcome).toEqual({ kind: 'completed' });
    expect(embedder.calls).toEqual([]);
    expect(fresh.source.previewSizes.every((s) => s === FACE_INPUT)).toBe(true);
    expect(faces.calls.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect((await fresh.store.embeddings(modelKey(140), 'account-a')).map((e) => e.createdAtMs)).toEqual(before);
    // Photos with a fingerprint but no faces yet are still to analyse, and counted so.
    expect(progress.find((p) => p.stage === 'analysing')).toMatchObject({ analysed: 0, newPhotos: 10 });
    expect(progress.at(-1)).toMatchObject({ analysed: 10, newAnalysed: 10 });
  });

  it('a slow computer gets detail 70, and the speed check is not reused at the wrong detail', async () => {
    const env = await setup();
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 2_000_000); // far beyond 4 hours for this library
    const { progress } = await analyse(env, embedder, clock);
    expect((await env.store.settings('account-a'))!.detail).toBe(70);
    expect(progress.at(-1)!.speedCheckText).toContain('uses detail 70');
    expect(await env.store.embeddings(modelKey(70), 'account-a')).toHaveLength(10);
    expect(await env.store.embeddings(modelKey(140), 'account-a')).toHaveLength(0);
  });

  it('a paused analysis resumes where it stopped, without repeating photos', async () => {
    // 30 photos: more than the speed check's 11, so the pause lands in the analysis proper.
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    let checks = 0;
    // The speed check asks 22 times (fetching and fingerprinting its 11), so this stops partway through the rest.
    const first = await analyse(env, embedder, clock, { shouldStop: async () => ++checks > 30 });
    expect(first.outcome).toEqual({ kind: 'stopped' });
    const done = (await env.store.analysedKeys(modelKey(140), 'account-a')).size;
    expect(done).toBeGreaterThan(11);
    expect(done).toBeLessThan(30);

    embedder.calls.length = 0;
    const second = await analyse(env, embedder, clock);
    expect(second.outcome.kind).toBe('completed');
    expect(embedder.calls).toHaveLength(30 - done); // only the rest
    expect((await env.store.analysedKeys(modelKey(140), 'account-a')).size).toBe(30);
  });

  it('a resumed analysis goes on counting where the job stopped, instead of from 0 of the photos left', async () => {
    const env = await setup(Array.from({ length: 80 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    let checks = 0;
    const first = await analyse(env, new FakeEmbedder(clock, 100), clock, { shouldStop: async () => ++checks > 80 });
    const stoppedAt = first.progress.at(-1)!;
    expect(stoppedAt.newPhotos).toBe(80 - 11); // the job's total; the speed check analysed the first 11
    const done = (await env.store.analysedKeys(modelKey(140), 'account-a')).size - 11;
    expect(done).toBeGreaterThan(0);

    const resumed = await analyse(env, new FakeEmbedder(clock, 100), clock, { newPhotosThisJob: stoppedAt.newPhotos });
    const firstShown = resumed.progress.find((p) => p.stage === 'analysing')!;
    // e.g. "46 of 69", not "0 of 23": exact, although progress was last saved a little before the pause.
    expect(firstShown).toMatchObject({ newPhotos: 69, newAnalysed: done });
    expect(resumed.progress.at(-1)).toMatchObject({ newPhotos: 69, newAnalysed: 69 });

    // A new job (Check for new photos) counts only what is left, from 0.
    const fresh = await analyse(env, new FakeEmbedder(clock, 100), clock, { newPhotosThisJob: null });
    expect(fresh.progress.at(-1)).toMatchObject({ newPhotos: 0 }); // nothing new: done at once
  });

  it('a preview that cannot be fetched is counted and tried again next time', async () => {
    const env = await setup();
    env.source.unavailablePreviews.add(5);
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    const { progress } = await analyse(env, embedder, clock);
    expect(progress.at(-1)).toMatchObject({ analysed: 9, failed: 1 });

    env.source.unavailablePreviews.clear();
    embedder.calls.length = 0;
    await analyse(env, embedder, clock);
    expect(embedder.calls.map((c) => c.index)).toEqual([5]);
  });

  it('when previews stop coming altogether it pauses instead of counting the whole library as failed', async () => {
    const env = await setup(Array.from({ length: 60 }, (_, i) => fakeItem(i)));
    let previews = 0;
    env.source.failure = (op) => (op === 'preview' && ++previews > 11 ? new SourceError('PREVIEW_UNAVAILABLE', 'HTTP 404 fetching preview', 404) : null);
    const clock = { now: 0 };
    const { outcome, progress } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(outcome).toEqual({ kind: 'paused', reason: PREVIEWS_STOPPED_TEXT, untilPhotosOpen: false, why: 'preview_unavailable' });
    expect(progress.at(-1)!.failed).toBe(25);

    env.source.failure = () => null;
    const resumed = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(resumed.outcome.kind).toBe('completed');
    expect((await env.store.analysedKeys(modelKey(140), 'account-a')).size).toBe(60);
  });

  it('after a laptop sleeps, expired preview links are read again once instead of pausing', async () => {
    const env = await setup(Array.from({ length: 60 }, (_, i) => fakeItem(i)));
    env.source.libraryPageSize = 100;
    // After the speed check's previews (11 photos, each for its fingerprint and its faces), the scan's links expire
    // (asleep): every preview is refused until the library is read again, which gives working ones.
    let previews = 0;
    env.source.failure = (op) => {
      if (op === 'preview' && ++previews > 22) env.source.scanLinksExpired = true;
      return null;
    };
    const clock = { now: 0 };
    env.source.calls.length = 0;
    const quiet = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(quiet.outcome.kind).toBe('completed');
    expect((await env.store.analysedKeys(modelKey(140), 'account-a')).size).toBe(60);
    // Nothing counted as failed: they all came with fresh links.
    expect(quiet.progress.at(-1)!.failed).toBe(0);
    // The library once, for fresh links.
    expect(env.source.calls.filter((c) => c === 'library')).toHaveLength(1);
  });

  it('resumed long after its scan, the speed check reads the library again for fresh links instead of pausing', async () => {
    // As when the model could not download and the analysis is resumed the next day: the scan's links have expired.
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    env.source.scanLinksExpired = true;
    const clock = { now: 0 };
    const { outcome, progress } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(outcome).toEqual({ kind: 'completed' });
    expect((await env.store.analysedKeys(modelKey(140), 'account-a')).size).toBe(30);
    expect(progress.at(-1)!.failed).toBe(0);
  });

  it('waits for the network to come back after a laptop wakes, counting nothing as failed', async () => {
    const env = await setup(Array.from({ length: 40 }, (_, i) => fakeItem(i)));
    // The account check fails 10 times, then 30 network errors in a row on previews (more than the 25 that used to pause it).
    let previews = 0;
    let checks = 0;
    env.source.failure = (op) => {
      if (op === 'preview' && ++previews > 11 && previews <= 41) return new SourceError('TRANSIENT', 'Network error fetching preview');
      if (op === 'session' && ++checks <= 10) return new SourceError('TRANSIENT', 'Network error calling Google Photos');
      return null;
    };
    const clock = { now: 0 };
    const stats = new AnalysisStats();
    const { outcome, progress } = await analyse(env, new FakeEmbedder(clock, 100), clock, { stats });
    expect(outcome).toEqual({ kind: 'completed' });
    expect(progress.at(-1)!.failed).toBe(0);
    expect((await env.store.analysedKeys(modelKey(140), 'account-a')).size).toBe(40);
    // It said it was waiting, and the diagnostics count the waits.
    expect(progress.some((p) => p.waiting === 'Waiting for the connection to come back…')).toBe(true);
    expect(stats.stats.networkWaits).toBe(40);
  });

  it('pauses after half an hour without a network, saying so, and resumes where it was', async () => {
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    let previews = 0;
    env.source.failure = (op) => (op === 'preview' && ++previews > 11 ? new SourceError('TRANSIENT', 'Network error fetching preview') : null);
    const clock = { now: 0 };
    const stats = new AnalysisStats();
    const { outcome, progress } = await analyse(env, new FakeEmbedder(clock, 100), clock, { stats });
    expect(outcome).toEqual({ kind: 'paused', reason: OFFLINE_TEXT, untilPhotosOpen: false, why: 'network' });
    expect(progress.at(-1)!.failed).toBe(0);
    expect(stats.stats.networkWaitMs).toBeLessThanOrEqual(NETWORK_PATIENCE_MS);
    expect(stats.stats.networkWaitMs).toBeGreaterThan(NETWORK_PATIENCE_MS - 60_000);

    env.source.failure = () => null;
    const resumed = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(resumed.outcome.kind).toBe('completed');
    expect((await env.store.analysedKeys(modelKey(140), 'account-a')).size).toBe(30);
  });

  it('when no preview works at all, the speed check gives up after 25 tries, and 25 with fresh links, instead of trying the whole library', async () => {
    const env = await setup(Array.from({ length: 200 }, (_, i) => fakeItem(i)));
    let previews = 0;
    env.source.failure = (op) => (op === 'preview' && ++previews > 0 ? new SourceError('PREVIEW_UNAVAILABLE', 'HTTP 404 fetching preview', 404) : null);
    const clock = { now: 0 };
    env.source.calls.length = 0;
    const { outcome } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(outcome).toEqual({ kind: 'paused', reason: PREVIEWS_STOPPED_TEXT, untilPhotosOpen: false, why: 'preview_unavailable' });
    expect(previews).toBe(50);
    // Fresh links for those 25 and the 11 after: 36 photos, 3 a page, not the whole library's 67 pages.
    expect(env.source.calls.filter((c) => c === 'library')).toHaveLength(12);
  });

  it('an answer from Google it does not understand stops it, saying so, before counting anything as failed', async () => {
    const cases = [
      ['preview', 'BAD_REQUEST', 'analysis: preview'],
      ['preview', 'PROTOCOL', 'analysis: preview'],
      ['session', 'PROTOCOL', 'analysis: session check'],
      // The library, read again for fresh links.
      ['library', 'PROTOCOL', 'analysis: library'],
    ] as const;
    for (const [op, kind, where] of cases) {
      const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
      if (op === 'library') env.source.scanLinksExpired = true;
      let calls = 0;
      // Previews fail after the speed check's 11.
      env.source.failure = (o) => (o === op && ++calls > (op === 'preview' ? 11 : 0) ? new SourceError(kind, 'shape changed') : null);
      const clock = { now: 0 };
      const { outcome, progress } = await analyse(env, new FakeEmbedder(clock, 100), clock);
      expect(outcome).toEqual({ kind: 'paused', reason: INCOMPATIBLE_TEXT, untilPhotosOpen: false, why: 'google_changed' });
      expect(progress.at(-1)?.failed ?? 0).toBe(0);
      // Saved with the job, for a support request.
      expect(progress.at(-1)?.googleProblem).toEqual({ where, kind, message: 'shape changed', rpcCode: null, httpStatus: null });
    }
  });

  it('lets go of each photo\'s previews once it is done: memory stays flat over a long analysis', async () => {
    // 0.6.16 kept every photo's previews (about 2 MB of pixels a photo) for the whole run, until the background
    // page ran out of memory after 7,648 photos. Each preview is watched with a WeakRef; at every face look the
    // garbage collector runs, and only the previews of the current photo and of those fetched ahead may be left.
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const previews: WeakRef<RgbaImage>[] = [];
    const watched = async (p: { bytes: Uint8Array }) => {
      const image = await decode(p);
      previews.push(new WeakRef(image));
      return image;
    };
    const alive: number[] = [];
    class CountingFaces extends FakeFaces {
      override async find(image: RgbaImage) {
        gc();
        alive.push(previews.filter((ref) => ref.deref() !== undefined).length);
        return super.find(image);
      }
    }
    const env = await setup(Array.from({ length: 40 }, (_, i) => fakeItem(i)));
    const clock = { now: 1000 };
    const { outcome } = await analyse(env, new FakeEmbedder(clock, 100), clock, { decode: watched, faces: new CountingFaces() });
    expect(outcome.kind).toBe('completed');
    expect(previews).toHaveLength(80); // two previews a photo: for the fingerprint and for the faces
    // The speed check's photos are looked at first, all held at once, and let go of after (a fixed few).
    const proper = alive.slice(SPEED_CHECK_PHOTOS + 1);
    expect(proper).toHaveLength(40 - SPEED_CHECK_PHOTOS - 1);
    // Then at most two previews for the current photo and for each of the two fetched ahead (prefetch: 2),
    // however many photos came before. (0.6.16: 58 by the last photo, one more pair with every photo.)
    expect(Math.max(...proper)).toBeLessThanOrEqual(6);
  });

  it('a preview that cannot be decoded counts as one failed photo; a bug stops the run instead', async () => {
    const env = await setup();
    const clock = { now: 0 };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const brokenFive = async (p: { bytes: Uint8Array }) => {
      if (p.bytes[0] === 5) throw new Error('not an image');
      return decode(p);
    };
    const { progress } = await analyse(env, new FakeEmbedder(clock, 100), clock, { decode: brokenFive });
    expect(progress.at(-1)).toMatchObject({ analysed: 9, failed: 1 });
    warn.mockRestore();

    const fresh = await setup();
    fresh.source.failure = (op) => (op === 'preview' ? (new TypeError('a bug') as unknown as SourceError) : null);
    await expect(analyse(fresh, new FakeEmbedder(clock, 100), clock)).rejects.toThrow('a bug');
  });

  it('each account has its own fingerprints, even for a photo key both share', async () => {
    const env = await setup();
    const clock = { now: 0 };
    await analyse(env, new FakeEmbedder(clock, 100), clock);
    // The same photo keys, signed in to another Google account.
    env.source.accountFingerprint = 'account-b';
    await scan(env.source, env.inventory, { account: 'account-b' });
    const embedder = new FakeEmbedder(clock, 100);
    const { outcome } = await analyse(env, embedder, clock, { account: 'account-b' });
    expect(outcome.kind).toBe('completed');
    expect(new Set(embedder.calls.map((c) => c.index)).size).toBe(10); // none skipped as "already analysed"
    expect(await env.store.embeddings(modelKey(140), 'account-a')).toHaveLength(10);
    expect(await env.store.embeddings(modelKey(140), 'account-b')).toHaveLength(10);
    expect((await env.store.analysedKeys(modelKey(140), 'account-b')).size).toBe(10);
  });

  it('only photos are analysed, not videos', async () => {
    const env = await setup([fakeItem(0), fakeItem(1, { mediaType: 'VIDEO' }), fakeItem(2), fakeItem(3)]);
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    const { progress } = await analyse(env, embedder, clock);
    expect(progress.at(-1)).toMatchObject({ photos: 3, analysed: 3 });
    expect(embedder.calls.map((c) => c.index)).not.toContain(1);
  });

  it('a lost session pauses until Google Photos is signed in again, saying so', async () => {
    const env = await setup();
    env.source.failure = (op) => (op === 'preview' ? new SourceError('SESSION', 'signed out', 401) : null);
    const clock = { now: 0 };
    const { outcome } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(outcome).toEqual({ kind: 'paused', reason: 'Google Photos is signed out. Sign in again at photos.google.com; the scan continues by itself.', untilPhotosOpen: true, why: 'signed_out' });
  });

  it('refuses to read another account\'s library', async () => {
    const env = await setup();
    env.source.accountFingerprint = 'account-b';
    const clock = { now: 0 };
    const { outcome } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(outcome.kind).toBe('paused');
    expect((outcome as { reason: string }).reason).toContain('different account');
    expect(await env.store.embeddings(modelKey(140), 'account-a')).toHaveLength(0);
  });

  it('when the model cannot start (no graphics card access, no disk space) it pauses with the reason', async () => {
    const env = await setup();
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const failed = () => events.mock.calls.map(([event]) => event).filter((event) => event.name === 'feature_failed');
    // Usage says which kind of failure it was (since 0.6.17.9; before, every one was 'model'), so a run of them in GA
    // tells a broken download from a graphics card that can't run the model.
    embedder.loadError = new PlainError('Not enough free disk space for the AI model: about 368 MB is needed.');
    const { outcome } = await analyse(env, embedder, clock);
    expect(outcome).toEqual({ kind: 'paused', reason: 'Not enough free disk space for the AI model: about 368 MB is needed.', untilPhotosOpen: false, why: 'storage_full' });
    expect(failed()).toEqual([{ name: 'feature_failed', params: { feature: 'analysis', reason: 'storage_full' } }]);

    // A failure the model didn't explain (e.g. the download broke off): plain words, details in the log.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    events.mockClear();
    embedder.loadError = new TypeError('Failed to fetch');
    const second = await analyse(env, embedder, clock);
    expect(second.outcome).toEqual({ kind: 'paused', reason: MODEL_FAILED_TEXT, untilPhotosOpen: false, why: 'network' });
    expect(failed()).toEqual([{ name: 'feature_failed', params: { feature: 'analysis', reason: 'network' } }]);

    // No graphics card the model can use, or the model's own runtime refusing: the model.
    events.mockClear();
    embedder.loadError = new PlainError('This computer’s graphics card can’t be used by Chrome.');
    const third = await analyse(env, embedder, clock);
    expect(third.outcome).toMatchObject({ kind: 'paused', why: 'model' });
    events.mockClear();
    embedder.loadError = new Error('no available backend found. ERR: [webgpu] Error: Failed to get GPU adapter.');
    const fourth = await analyse(env, embedder, clock);
    expect(fourth.outcome).toMatchObject({ kind: 'paused', why: 'model' });
    expect(failed()).toEqual([{ name: 'feature_failed', params: { feature: 'analysis', reason: 'model' } }]);
    warn.mockRestore();
    events.mockRestore();
  });

  it('when the AI fails part-way after real progress, it asks for a fresh start and keeps what it did', async () => {
    // Seen on Linux with NVIDIA: the AI runtime failed inside WebGPU after ~900 photos.
    const env = await setup(Array.from({ length: 60 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const embedder = new FailingEmbedder(clock, 100, 40);
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const { outcome } = await analyse(env, embedder, clock);
    expect(outcome).toMatchObject({ kind: 'ai failed', restart: true, reason: AI_FAILED_TEXT });
    // Unseen by the person, so not a failure for the owner's error alert, but still counted.
    expect(events.mock.calls.map(([event]) => event)).toContainEqual({ name: 'analysis_restarted', params: {} });
    expect(events.mock.calls.map(([event]) => event.name)).not.toContain('feature_failed');
    events.mockRestore();
    expect((outcome as { error: unknown }).error).toBe(embedder.failure);
    const kept = await env.store.embeddings(modelKey(140), 'account-a');
    expect(kept.length).toBeGreaterThanOrEqual(PHOTOS_BEFORE_RESTART);

    // The fresh start carries on from what was saved, without a second speed check.
    const again = new FakeEmbedder(clock, 100);
    const second = await analyse(env, again, clock);
    expect(second.outcome).toEqual({ kind: 'completed' });
    expect(again.calls).toHaveLength(60 - kept.length);
    expect(await env.store.embeddings(modelKey(140), 'account-a')).toHaveLength(60);
  });

  it('a model that is already on this computer but fails to start does not say anything about the internet or downloading', async () => {
    const env = await setup(Array.from({ length: 10 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    (embedder as { downloaded?: boolean }).downloaded = false;
    embedder.loadError = new Error('failed to create the session');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const { outcome } = await analyse(env, embedder, clock);
    expect(outcome).toMatchObject({ kind: 'paused', reason: MODEL_START_FAILED_TEXT });
    expect(MODEL_START_FAILED_TEXT).not.toMatch(/internet|network/i);
    warn.mockRestore();
    events.mockRestore();
  });

  it('a resumed job whose model fails to start keeps its count (it used to begin again at 0% on the next resume)', async () => {
    const env = await setup(Array.from({ length: 10 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    embedder.loadError = new Error('failed to create the session');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const { outcome, progress } = await analyse(env, embedder, clock, { newPhotosThisJob: 10, newAnalysedThisJob: 4 });
    expect(outcome).toMatchObject({ kind: 'paused' });
    expect(progress.at(-1)).toMatchObject({ newPhotos: 10, newAnalysed: 4 });
    warn.mockRestore();
    events.mockRestore();
  });

  it('a model that fails to start for lack of memory says so, in words that point at memory and not at the internet or the AI', async () => {
    const env = await setup(Array.from({ length: 10 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    embedder.loadError = new Error('no available backend found. ERR: [wasm] RuntimeError: Aborted(InternalError: out of memory).');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const { outcome } = await analyse(env, embedder, clock);
    expect(outcome).toMatchObject({ kind: 'paused', reason: OUT_OF_MEMORY_TEXT, why: 'out_of_memory' });
    expect(OUT_OF_MEMORY_TEXT).not.toMatch(/internet|download/i);
    warn.mockRestore();
    events.mockRestore();
  });

  it('when the AI fails before getting anywhere, a fresh start is tried only when it is offered (once in a while), counted as a restart', async () => {
    const env = await setup(Array.from({ length: 60 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const offered = vi.fn(() => true);
    const { outcome, progress } = await analyse(env, new FailingEmbedder(clock, 100, 3), clock, { takeFreshStart: offered });
    expect(outcome).toMatchObject({ kind: 'ai failed', restart: true });
    expect(offered).toHaveBeenCalledTimes(1);
    expect(progress.at(-1)!.notice).not.toBe(AI_FAILED_TEXT);
    expect(events.mock.calls.map(([event]) => event.name)).not.toContain('feature_failed');
    events.mockRestore();
  });

  it('when the AI fails before getting anywhere, it pauses, saying so, instead of starting afresh over and over', async () => {
    const env = await setup(Array.from({ length: 60 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const events = vi.spyOn(usage, 'emitUsage').mockImplementation(() => {});
    const { outcome, progress } = await analyse(env, new FailingEmbedder(clock, 100, 3), clock);
    // (A TypeError inside the AI runtime is the AI failing, not a mistake in Photo Cleaner's code.)
    expect(outcome).toMatchObject({ kind: 'ai failed', restart: false, reason: AI_FAILED_TEXT, why: 'model' });
    expect(progress.at(-1)!.notice).toBe(AI_FAILED_TEXT);
    // The person sees it: a failure, for the owner's error alert.
    expect(events.mock.calls.map(([event]) => event)).toContainEqual({ name: 'feature_failed', params: { feature: 'analysis', reason: 'model' } });
    expect(events.mock.calls.map(([event]) => event.name)).not.toContain('analysis_restarted');
    events.mockRestore();
  });

  it('makes each fingerprint and looks for its faces side by side, not one after the other', async () => {
    // Each waits until the other has started on the same photo: one after the other, neither would finish.
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const started = { embed: new Set<number>(), faces: new Set<number>() };
    // Woken when either starts on a photo; one after the other, the first would wait for ever and the test time out.
    const waiting = new Set<() => void>();
    const begin = (side: Set<number>, index: number) => {
      side.add(index);
      const woken = [...waiting];
      waiting.clear();
      for (const wake of woken) wake();
    };
    const waitFor = (other: Set<number>, index: number) =>
      new Promise<void>((resolve) => {
        const check = () => (other.has(index) ? resolve() : void waiting.add(check));
        check();
      });
    const embedder = new (class extends FakeEmbedder {
      override async embed(image: RgbaImage, detail: Detail) {
        const index = image.data[0]!;
        begin(started.embed, index);
        // The speed check makes fingerprints only; the analysis proper looks for faces as well.
        if (this.calls.length >= 11) await waitFor(started.faces, index);
        return super.embed(image, detail);
      }
    })(clock, 100);
    const faces: FaceFinder = { find: async (image) => { const index = image.data[0]!; begin(started.faces, index); await waitFor(started.embed, index); return []; } };
    const { outcome } = await analyse(env, embedder, clock, { faces });
    expect(outcome).toEqual({ kind: 'completed' });
    expect(started.faces.size).toBe(30);
  });

  it('a failure of the face model (the same AI runtime) counts as the AI failing', async () => {
    const env = await setup(Array.from({ length: 60 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    let looked = 0;
    const faces: FaceFinder = { find: async () => { if (++looked > 30) throw new TypeError('Cannot read properties of undefined (reading \'destroy\')'); return []; } };
    const { outcome } = await analyse(env, new FakeEmbedder(clock, 100), clock, { faces });
    expect(outcome).toMatchObject({ kind: 'ai failed', restart: true });
  });

  it('reports the speed and where each photo\'s time goes', async () => {
    // 30 photos: more than the speed check's 11, so the analysis proper is measured.
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const { progress } = await analyse(env, new FakeEmbedder(clock, 250), clock);
    const last = progress.at(-1)!;
    expect(last.photosPerSecond).toBeCloseTo(4);
    expect(last.perPhotoMs).toEqual({ other: 0, pace: 0, preview: 0, ai: 250, fingerprint: 250, faces: 0, save: 0 });
  });

  it('times the fingerprint and the faces each on its own, so a step that grows shows', async () => {
    // Faces added a third to each photo, after the fingerprint, and the one "AI" time hid it (2026-12-06).
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const faces: FaceFinder = { find: async () => { await new Promise((resolve) => setTimeout(resolve, 0)); clock.now += 130; return []; } };
    const stats = new AnalysisStats();
    const { progress } = await analyse(env, new FakeEmbedder(clock, 280), clock, { faces, stats });
    expect(progress.at(-1)!.perPhotoMs).toMatchObject({ fingerprint: 280, faces: 130 });
    expect(stats.stats.fingerprintMs).toBe(stats.stats.photosDone * 280);
    expect(stats.stats.facesMs).toBe(stats.stats.photosDone * 130);
  });

  it('a run with nothing new finishes at once: no model to start, no library to read', async () => {
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    await analyse(env, embedder, clock);
    let loads = 0;
    embedder.load = async () => void loads++;
    env.source.calls.length = 0;
    const { outcome, progress } = await analyse(env, embedder, clock);
    expect(outcome).toEqual({ kind: 'completed' });
    expect(loads).toBe(0);
    expect(env.source.calls).toEqual([]);
    expect(progress.at(-1)).toMatchObject({ photos: 30, analysed: 30, newPhotos: 0 });
  });

  it('new photos come from the scan\'s list: the library is not read a second time', async () => {
    // 30 photos, 3 a page, newest first; then 2 newer ones arrive at the top. Reading the library again for them
    // took 34 s of a 41 s run for 6 new photos (2026-12-07).
    const library = Array.from({ length: 30 }, (_, i) => fakeItem(i + 2));
    const env = await setup(library);
    const clock = { now: 0 };
    const embedder = new FakeEmbedder(clock, 100);
    await analyse(env, embedder, clock);
    env.source.library.unshift(fakeItem(0), fakeItem(1));
    await scan(env.source, env.inventory);
    env.source.calls.length = 0;
    embedder.calls.length = 0;
    const { progress } = await analyse(env, embedder, clock);
    expect(embedder.calls.map((c) => c.index).sort()).toEqual([0, 1]);
    expect(env.source.calls.filter((c) => c === 'library')).toHaveLength(0);
    expect(env.source.calls.filter((c) => c === 'preview')).toHaveLength(4); // their two previews each, nothing else
    expect(progress.at(-1)).toMatchObject({ photos: 32, analysed: 32, newPhotos: 2, newAnalysed: 2 });
  });

  it('counts the photos left to analyse as a run would, for the check on opening (2026-12-10)', async () => {
    const library = Array.from({ length: 30 }, (_, i) => fakeItem(i + 2));
    const env = await setup([...library, fakeItem(40, { mediaType: 'VIDEO' })]);
    const clock = { now: 0 };
    // Before any analysis: every photo, videos aside.
    expect(await photosLeftToAnalyse(env.inventory, env.store, 'account-a')).toBe(30);
    await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(await photosLeftToAnalyse(env.inventory, env.store, 'account-a')).toBe(0);
    env.source.library.unshift(fakeItem(0), fakeItem(1));
    await scan(env.source, env.inventory);
    expect(await photosLeftToAnalyse(env.inventory, env.store, 'account-a')).toBe(2);
    // A photo with its faces looked for but no fingerprint yet is still to do, as the run counts it.
    await env.store.saveFaces({ account: 'account-a', model: FACE_MODEL, mediaKey: mk('lib-0'), faces: [] });
    expect(await photosLeftToAnalyse(env.inventory, env.store, 'account-a')).toBe(2);
    const { progress } = await analyse(env, new FakeEmbedder(clock, 100), clock);
    expect(progress.find((p) => p.stage === 'analysing')).toMatchObject({ newPhotos: 2 });
    expect(await photosLeftToAnalyse(env.inventory, env.store, 'account-a')).toBe(0);
  });

  it('counting the photos left to analyse needs a finished library scan', async () => {
    const factory = new IDBFactory();
    await expect(photosLeftToAnalyse(new IndexedDbInventoryStore(factory), new IndexedDbAnalysisStore(factory), 'account-a')).rejects.toThrow('needs a finished library scan');
  });

  it('shows why it is going gently', async () => {
    // More than the benchmark sample: exercise the paced analysis, not just the speed check.
    const env = await setup(Array.from({ length: 30 }, (_, i) => fakeItem(i)));
    const clock = { now: 0 };
    const { progress } = await analyse(env, new FakeEmbedder(clock, 100), clock, { waiting: 'Going gently while you use the computer.' });
    expect(progress.some((p) => p.waiting === 'Going gently while you use the computer.')).toBe(true);
  });
});

describe("the analysis run's numbers (for Copy diagnostics)", () => {
  it('counts the photos it did and where their time went; a run with nothing new says so', async () => {
    const env = await setup(Array.from({ length: 40 }, (_, i) => fakeItem(i)));
    env.source.unavailablePreviews.add(39);
    const clock = { now: 1_000 };
    const first = new AnalysisStats();
    await analyse(env, new FakeEmbedder(clock, 100), clock, { stats: first });
    const s = first.stats;
    expect(s).toMatchObject({ stage: 'analysis', photos: 40, previewsFailed: 1, detail: expect.any(Number), measuredPhotosPerSecond: expect.any(Number) });
    // What the speed check kept counts as analysed before; the rest was done here, at 100 ms of AI each.
    expect(s.alreadyAnalysed + s.photosDone + s.previewsFailed).toBe(40);
    expect(s.photosDone).toBeGreaterThan(0);
    expect(s.aiMs).toBe(s.photosDone * 100);
    expect(s.speedCheckMs).toBeGreaterThan(0);

    env.source.unavailablePreviews.clear();
    await analyse(env, new FakeEmbedder(clock, 100), clock); // the photo that failed
    const nothingNew = new AnalysisStats();
    await analyse(env, new FakeEmbedder(clock, 100), clock, { stats: nothingNew });
    expect(nothingNew.stats).toMatchObject({ photos: 40, alreadyAnalysed: 40, photosDone: 0, previewsFailed: 0, modelMs: 0 });
  });

  it('counts the photos done while the Google Photos tab was out of sight, and their wait for previews', async () => {
    const env = await setup(Array.from({ length: 40 }, (_, i) => fakeItem(i)));
    // The oldest ten (the highest numbers) come while the tab is hidden: past the speed check, which takes the newest.
    for (let i = 30; i < 40; i++) env.source.hiddenTabPreviews.add(i);
    const clock = { now: 1_000 };
    const stats = new AnalysisStats();
    await analyse(env, new FakeEmbedder(clock, 100), clock, { stats });
    const s = stats.stats;
    expect(s.tabHidden?.photos).toBe(10);
    expect((s.tabHidden?.photos ?? 0) + (s.tabShown?.photos ?? 0)).toBe(s.photosDone);
    expect((s.tabHidden?.previewMs ?? 0) + (s.tabShown?.previewMs ?? 0)).toBe(s.previewMs);
  });
});
