// The AI analysis of one account's library. Works through the photos of the latest library scan, newest first (so
// recent photos are ready first), with the preview links that scan read: the library is not read a second time (that
// took 34 s of a 41 s run for 6 new photos, 2026-12-07). It is read again only for fresh links once they have
// expired (a run of refused previews), and for upload times a scan from before they were kept didn't keep. For every
// photo not analysed yet it fetches its 512 px preview, measures its quality, fingerprints it and saves both, and looks for faces in its 640 px preview
// (ai/faceModel.ts, as the developer page does) and saves those. Photos already analysed are skipped, so running
// again resumes; photos analysed before faces were looked for (2026-12-05) get their faces only. The first run starts with a speed check that chooses
// the detail for this library.

import type { IndexedDbInventoryStore } from '../scan/inventoryStore';
import type { InventoryItem } from '../scan/model';
import { plainMessage } from '../shared/errors';
import { emitUsage } from '../shared/usageClient';
import { durationBucket, type PauseReason } from '../shared/usage';
import { googleFailureReason, modelFailureReason, reportModelFailure } from '../shared/failureReason';
import { AnalysisStats } from '../shared/runStats';
import { analysisWhere, INCOMPATIBLE_TEXT, isIncompatible, logGoogleProblem, noteUnclearSignIn, PREVIEWS_STOPPED_TEXT, refusedText, type GoogleProblem } from '../shared/googleProblems';
import { SourceError, waitingForPhotosText, waitsForPhotos, type AnalysisSource, type LibraryPhoto, type Preview } from '../scan/source';
import type { IndexedDbAnalysisStore, PhotoInfo } from './analysisStore';
import { chooseDetail, FALLBACK_DETAIL, modelKey, PREFERRED_DETAIL, PREVIEW_SIZE_PX, SPEED_CHECK_PHOTOS, type Detail } from './model';
import { measureQuality, type RgbaImage } from './quality';
import { SpeedMeter, type PhotoTiming } from './speed';
import { FACE_INPUT, FACE_MODEL, type Face } from './faces';
import { PreviewFailures } from './previewFailures';

export interface Embedder {
  /** Downloads (first time) and prepares the model; [onProgress] gets 0–1, only while it downloads. */
  load(onProgress: (fraction: number) => void): Promise<void>;
  /** After [load]: whether it had to download the model's files (false: they were already on this computer). */
  readonly downloaded?: boolean;
  /** An L2-normalised fingerprint of [image] at [detail]. */
  embed(image: RgbaImage, detail: Detail): Promise<Float32Array>;
}

/** Looks for faces in a decoded preview ([FACE_INPUT] px); the analysis's own runs in a worker (ai/faceWorkerClient.ts). */
export interface FaceFinder {
  find(image: RgbaImage): Promise<Face[]>;
}

export interface AnalysisProgress {
  stage: 'model' | 'speed-check' | 'analysing' | null;
  /** While the model downloads, 0–100; null while it is only got ready from the files on this computer. */
  modelPercent: number | null;
  /** Photos in the library scan, and how many of them are analysed (a fingerprint, and faces looked for). */
  photos: number;
  analysed: number;
  /** Photos not analysed when this run started (all of them the first time); null until known. */
  newPhotos: number | null;
  /** Of those, analysed so far this run. */
  newAnalysed: number;
  /** Photos whose preview couldn't be fetched or read this run; tried again next run. */
  failed: number;
  /** Over the last minute, so changes show straight away. */
  photosPerSecond: number | null;
  etaSeconds: number | null;
  /**
   * How far back the analysis has got: the taken date of the oldest photo analysed so far (it goes newest first); null before
   * the first. Absent in jobs saved before this existed. The status bar says it: "Analysing your photos · back to March 2024".
   */
  analysedBackToMs?: number | null;
  /** Where each photo's time went over the last minute, in ms. */
  perPhotoMs: PhotoTiming | null;
  detail: Detail | null;
  /** What the speed check found, in words; null until it ran. */
  speedCheckText: string | null;
  /** Why it is going slower or waiting right now (gentle mode); null at full speed. */
  waiting: string | null;
  notice: string | null;
  /** When Google's answer stopped it, the details for a support request (absent in jobs saved before this existed). */
  googleProblem?: GoogleProblem | null;
}

export const NO_ANALYSIS: AnalysisProgress = {
  stage: null, modelPercent: null, photos: 0, analysed: 0, newPhotos: null, newAnalysed: 0, failed: 0, photosPerSecond: null, etaSeconds: null, perPhotoMs: null,
  detail: null, speedCheckText: null, waiting: null, notice: null, googleProblem: null,
};

export type AnalysisOutcome =
  | { kind: 'completed' }
  /** [untilPhotosOpen]: only Google Photos was missing; it continues by itself once it is back. */
  | { kind: 'paused'; reason: string; untilPhotosOpen: boolean; why: PauseReason }
  | { kind: 'stopped' }
  | { kind: 'not-started'; reason: string; why: PauseReason }
  /**
   * The AI stopped working mid-run ([error]; seen as a WebGPU failure inside the AI runtime, on Linux
   * with NVIDIA). With [restart], this run got far enough that a fresh background page (a new
   * connection to the graphics card) should carry on; otherwise it pauses with [reason].
   */
  | { kind: 'ai failed'; reason: string; restart: boolean; error: unknown; why: PauseReason };

export interface AnalysisDeps {
  /** Local-only run identity for suppressing milestones after a background-page restart. */
  usageKey?: string;
  usageStartedAt?: number;
  account: string;
  source: AnalysisSource;
  inventory: IndexedDbInventoryStore;
  store: IndexedDbAnalysisStore;
  embedder: Embedder;
  faces: FaceFinder;
  decode: (preview: Preview) => Promise<RgbaImage>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  shouldStop: () => Promise<boolean>;
  /**
   * Asked when the AI fails before getting anywhere: true lets a fresh background page (a new graphics connection) try, as after
   * real progress. The answer must be true only now and then, so a page that fails again straight away still pauses.
   */
  takeFreshStart?: () => boolean;
  /**
   * Called before each photo with how long the last one took: waits as gentle mode asks (slower
   * while the computer is in use, not at all on battery), saying why through [show] while it
   * waits, and null when going at full speed.
   */
  pace: (lastPhotoMs: number, show: (waiting: string | null) => Promise<void>) => Promise<void>;
  onProgress: (progress: AnalysisProgress) => Promise<void>;
  /** Previews fetched ahead while the model works. */
  prefetch?: number;
  /** Where this run's numbers go (see shared/runStats.ts); kept by the background page. */
  stats?: AnalysisStats;
  /**
   * How many new photos this job set out to analyse, when it was paused (or the browser closed) and
   * is now resumed: it goes on counting ("4,300 of 17,202": that total, less what is left now)
   * instead of from 0 of the photos left. Null for a new job.
   */
  newPhotosThisJob?: number | null;
  /** And how many of them were done before this run (with [newPhotosThisJob], the job's progress carried on). */
  newAnalysedThisJob?: number;
}

/** [why]: usage's fixed reason (shared/usage.ts' PAUSE_REASONS). */
class Pause extends Error {
  constructor(message: string, readonly why: PauseReason, readonly untilPhotosOpen = false, readonly googleProblem: GoogleProblem | null = null) {
    super(message);
  }
}
class UserStop extends Error {}

/** The AI model failed on a photo, after it had started: [cause] is what it threw. */
class AiFailure extends Error {
  constructor(readonly cause: unknown) {
    super('The AI model failed');
  }
}

/** When the AI stopped working and starting it afresh didn't help (or isn't worth trying). */
export const AI_FAILED_TEXT = 'The AI stopped working on the graphics card. What was analysed is kept, and nothing in your library was changed. Resume to try again; if it keeps happening, update the graphics driver or restart the computer.';

/**
 * Photos this run must have analysed before an AI failure for a fresh start to be tried by itself; before that, only when
 * [AnalysisDeps.takeFreshStart] says so (once in a while): an AI that fails again straight away pauses, instead of
 * restarting over and over.
 */
export const PHOTOS_BEFORE_RESTART = 20;

const MAX_PAGE_ATTEMPTS = 3;
/** The AI model failed to download or start for a reason it didn't explain itself (details in the log). */
export const MODEL_FAILED_TEXT = 'The AI model could not be downloaded or started. Check the internet connection, then resume.';
/**
 * The browser ran out of memory for the AI (seen when the browser's own processes had taken nearly all of the computer's memory
 * after hours of use and many extension reloads). Not a fault of the AI or the library: closing tabs or restarting the browser frees it.
 */
export const OUT_OF_MEMORY_TEXT = 'The computer ran out of memory for the AI. Nothing in your library was changed. Close other tabs or programs, or restart the browser, then resume.';
/** The model's files were not downloaded this time, so a failure is not about the network. */
export const MODEL_START_FAILED_TEXT = 'The AI model could not be started on the graphics card. Resume to try again; if it keeps happening, reload Photo Cleaner in the browser’s extensions page, or restart the browser.';
const MAX_RATE_LIMITS = 3;
const RATE_LIMIT_WAIT_MS = 30_000;
/**
 * This many photos in a row without a preview means previews stopped working altogether (Google changed
 * them, or the connection is gone), not that a few photos lack one: it pauses rather than counting the
 * whole library as failed.
 */
const MAX_FAILED_IN_A_ROW = 25;
/**
 * Network errors are waited out, not counted as failed photos (2026-11-27): a laptop opened after sleeping is
 * offline for a while, and every preview failed until 25 in a row paused the run, which then needed Resume. It
 * retries with growing gaps (2 s doubling, at most a minute) for up to half an hour in all.
 */
export const NETWORK_PATIENCE_MS = 30 * 60_000;
const networkDelayMs = (attempt: number) => Math.min(2_000 * 2 ** (attempt - 1), 60_000);
export const OFFLINE_TEXT = 'Google Photos could not be reached for half an hour. Nothing in your library was changed. Resume when the connection is back.';
const WAITING_FOR_NETWORK_TEXT = 'Waiting for the connection to come back…';
const PROGRESS_EVERY_MS = 1_000;

export async function runAnalysis(deps: AnalysisDeps): Promise<AnalysisOutcome> {
  return new AnalysisSession(deps).execute();
}

/**
 * How many photos of [account]'s finished library scan an analysis started now would do, as it counts them: those
 * without both a fingerprint at the library's detail and their faces looked for; every photo before the first
 * analysis. Photo Cleaner's own check for new photos analyses by itself only when there are few (shared/actions.ts).
 */
export async function photosLeftToAnalyse(inventory: IndexedDbInventoryStore, store: IndexedDbAnalysisStore, account: string): Promise<number> {
  const run = await inventory.latestRun(account);
  if (run?.status !== 'COMPLETED') throw new Error('Counting the photos to analyse needs a finished library scan.');
  const photoKeys = new Set(newestFirst((await inventory.snapshot(run.id)).items).keys());
  const settings = await store.settings(account);
  if (!settings) return photoKeys.size;
  const analysed = intersect(await store.analysedKeys(settings.modelKey, account), photoKeys);
  const done = intersect(analysed, intersect(await store.facedKeys(FACE_MODEL, account), photoKeys));
  return photoKeys.size - done.size;
}

class AnalysisSession {
  private readonly usageKey: string;
  private readonly startedAt: number;
  private readonly milestones = new Set<string>();
  private usageTotal = 0;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private progress: AnalysisProgress = NO_ANALYSIS;
  /** The photos of the latest scan, newest first, each with the preview link read most recently. */
  private photos = new Map<string, LibraryPhoto>();
  private photoKeys = new Set<string>();
  /** Photos with a fingerprint, with their faces looked for, and with both. */
  private analysed = new Set<string>();
  private faced = new Set<string>();
  private done = new Set<string>();
  /** When each photo of the scan was taken, for [AnalysisProgress.analysedBackToMs]. */
  private takenAt = new Map<string, number>();
  /** What was analysed before this run began: not part of how far it has got ([AnalysisProgress.analysedBackToMs]). */
  private doneBeforeRun = new Set<string>();
  private speed: SpeedMeter | null = null;
  private lastEmitMs = 0;
  private readonly stats: AnalysisStats;
  /** Photos given a fingerprint in this run. */
  private embeddedThisRun = 0;

  constructor(private readonly deps: AnalysisDeps) {
    this.usageKey = deps.usageKey ?? crypto.randomUUID();
    this.now = deps.now ?? Date.now;
    this.startedAt = deps.usageStartedAt ?? this.now();
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.stats = deps.stats ?? new AnalysisStats();
  }

  async execute(): Promise<AnalysisOutcome> {
    const { inventory, account } = this.deps;
    const run = await inventory.latestRun(account);
    if (run?.status !== 'COMPLETED') {
      return { kind: 'not-started', reason: 'The analysis needs a finished library scan. Scan the library first.', why: 'not_scanned' };
    }
    const snapshot = await inventory.snapshot(run.id);
    this.photos = newestFirst(snapshot.items);
    this.photoKeys = new Set(this.photos.keys());
    this.takenAt = new Map(snapshot.items.filter((i) => i.mediaType === 'PHOTO' && i.takenAtMs > 0).map((i) => [i.mediaKey, i.takenAtMs]));
    this.usageTotal = this.photoKeys.size;
    // A resumed job keeps counting from where it was, also when this run stops before the first photo (the AI model fails to
    // start): its progress is saved as it stands, and starting from nothing here made the next resume begin again at 0%.
    this.progress = { ...NO_ANALYSIS, photos: this.photoKeys.size, newPhotos: this.deps.newPhotosThisJob ?? null, newAnalysed: this.deps.newAnalysedThisJob ?? 0 };
    if (this.photoKeys.size === 0) {
      emitUsage({ name: 'analysis_started', params: { work_kind: 'no_work' } }, `${this.usageKey}:started`);
      await this.emit(true);
      emitUsage({ name: 'analysis_finished', params: { result: 'no_work', duration_bucket: 'under_10s' } }, `${this.usageKey}:finished`);
      return { kind: 'completed' };
    }
    try {
      let settings = await this.deps.store.settings(account);
      this.faced = intersect(await this.deps.store.facedKeys(FACE_MODEL, account), this.photoKeys);
      if (settings) {
        await this.readAnalysed(settings.modelKey);
        this.doneBeforeRun = new Set(this.done); // (a new job has none: its speed check's photos count as its own)
        this.usageTotal = Math.max(this.deps.newPhotosThisJob ?? 0, this.photoKeys.size - this.done.size);
        // Nothing new since the last run: no model to start, no library to read again.
        if (this.done.size === this.photoKeys.size) {
          emitUsage({ name: 'analysis_started', params: { work_kind: 'no_work' } }, `${this.usageKey}:started`);
          this.stats.begin(this.photoKeys.size, this.done.size, settings.detail, settings.measuredPhotosPerSecond);
          this.progress = { ...this.progress, detail: settings.detail, newPhotos: 0 };
          await this.emit(true);
          emitUsage({ name: 'analysis_finished', params: { result: 'no_work', duration_bucket: 'under_10s' } }, `${this.usageKey}:finished`);
          return { kind: 'completed' };
        }
        emitUsage({ name: 'analysis_started', params: { work_kind: 'new_work' } }, `${this.usageKey}:started`);
        // Faces alone (a library analysed before faces were looked for) need no AI model.
        if (this.analysed.size < this.photoKeys.size) await this.loadModel();
        await this.prepare();
      } else {
        emitUsage({ name: 'analysis_started', params: { work_kind: 'new_work' } }, `${this.usageKey}:started`);
        await this.loadModel();
        await this.prepare();
        const checking = this.now();
        settings = await this.speedCheck();
        this.stats.add('speedCheckMs', this.now() - checking);
      }
      await this.readAnalysed(settings.modelKey);
      this.stats.begin(this.photoKeys.size, this.done.size, settings.detail, settings.measuredPhotosPerSecond);
      // (New photos found since the job started can make what is left larger than its total: then that counts.)
      const left = this.photoKeys.size - this.done.size;
      const total = Math.max(this.deps.newPhotosThisJob ?? 0, left);
      this.progress = { ...this.progress, detail: settings.detail, stage: 'analysing', newPhotos: total, newAnalysed: total - left };
      this.speed = new SpeedMeter(this.now());
      await this.emit(true);
      await this.analyseLibrary(settings.detail, settings.modelKey);
      this.progress = { ...this.progress, stage: null, waiting: null, etaSeconds: null };
      await this.emit(true);
      emitUsage({ name: 'analysis_finished', params: { result: this.progress.failed > 0 ? 'with_skips' : 'complete', duration_bucket: durationBucket(this.now() - this.startedAt) } }, `${this.usageKey}:finished`);
      return { kind: 'completed' };
    } catch (e) {
      if (e instanceof UserStop) return { kind: 'stopped' };
      if (e instanceof AiFailure) {
        const restart = this.embeddedThisRun >= PHOTOS_BEFORE_RESTART || (this.deps.takeFreshStart?.() ?? false);
        const why = modelFailureReason(e.cause);
        // A fresh start after real progress carries on unseen: not a failure the person meets, so not feature_failed
        // (the owner's error alert), but counted, so a restart that comes back often still shows. (The engine keeps
        // the error in the problem log.)
        emitUsage(restart ? { name: 'analysis_restarted', params: {} } : { name: 'feature_failed', params: { feature: 'analysis', reason: why } });
        if (!restart) {
          this.progress = { ...this.progress, notice: why === 'out_of_memory' ? OUT_OF_MEMORY_TEXT : AI_FAILED_TEXT, waiting: null };
          await this.emit(true);
        }
        return { kind: 'ai failed', reason: why === 'out_of_memory' ? OUT_OF_MEMORY_TEXT : AI_FAILED_TEXT, restart, error: e.cause, why };
      }
      if (e instanceof Pause) {
        this.progress = { ...this.progress, notice: e.message, waiting: null, googleProblem: e.googleProblem };
        await this.emit(true);
        return { kind: 'paused', reason: e.message, untilPhotosOpen: e.untilPhotosOpen, why: e.why };
      }
      throw e;
    }
  }

  /** The photos with a fingerprint made with [modelKey], and with both that and their faces. */
  private async readAnalysed(modelKey: string): Promise<void> {
    this.analysed = intersect(await this.deps.store.analysedKeys(modelKey, this.deps.account), this.photoKeys);
    this.done = intersect(this.analysed, this.faced);
  }

  private async loadModel(): Promise<void> {
    emitUsage({ name: 'model_load_started', params: { feature: 'analysis' } });
    this.progress = { ...this.progress, stage: 'model', modelPercent: null };
    await this.emit(true);
    const loading = this.now();
    try {
      await this.deps.embedder.load((fraction) => {
        this.progress = { ...this.progress, modelPercent: Math.floor(fraction * 100) };
        void this.emit(false);
      });
    } catch (e) {
      // No graphics card access, no disk space, no network for the download: say why, resumable. Usage gets which
      // (network, storage_full, model…) and the problem log the error, for Copy diagnostics.
      const why = reportModelFailure('analysis', 'analysis: loading the AI model', e);
      const fallback = why === 'out_of_memory' ? OUT_OF_MEMORY_TEXT : this.deps.embedder.downloaded === false ? MODEL_START_FAILED_TEXT : MODEL_FAILED_TEXT;
      throw new Pause(plainMessage(e, fallback), why);
    } finally {
      this.stats.add('modelMs', this.now() - loading);
    }
    this.progress = { ...this.progress, modelPercent: null };
    emitUsage({ name: 'model_ready', params: { feature: 'analysis', duration_bucket: durationBucket(this.now() - loading) } });
  }

  /**
   * Fingerprints the newest few photos at the preferred detail, times it, and chooses the detail
   * for this library. At the preferred detail those fingerprints are kept.
   */
  private async speedCheck() {
    this.progress = { ...this.progress, stage: 'speed-check' };
    await this.emit(true);
    const images: { photo: LibraryPhoto; image: RgbaImage }[] = [];
    const keys = [...this.photos.keys()];
    const failures = new PreviewFailures(MAX_FAILED_IN_A_ROW);
    let stopped = false;
    for (let i = 0; i < keys.length && images.length < SPEED_CHECK_PHOTOS + 1; i++) {
      await this.stopIfAsked();
      const photo = this.photos.get(keys[i]!)!;
      if (!photo.thumbUrl) continue;
      const fetched = await this.fetchImage(photo);
      if (fetched) {
        images.push({ photo, image: fetched.image });
        failures.succeeded();
        continue;
      }
      // Previews that stopped working altogether: don't try the whole library (previewFailures.ts).
      const next = failures.failed(i);
      if (next.kind === 'go on') continue;
      if (next.kind === 'stopped') {
        stopped = true;
        break;
      }
      await this.readAgain(new Set(keys.slice(next.from, next.from + next.failed + SPEED_CHECK_PHOTOS + 1)));
      i = next.from - 1;
    }
    if (images.length === 0 && stopped) throw new Pause(PREVIEWS_STOPPED_TEXT, 'preview_unavailable');
    if (images.length === 0) throw new Pause('Not enough photo previews could be fetched for the speed check. Resume to try again.', 'preview_unavailable');
    // The first photo also prepares the graphics card, so it is not timed unless it is the only sample.
    const fingerprints: { photo: LibraryPhoto; image: RgbaImage; vector: Float32Array }[] = [];
    let timedMs = 0;
    for (const [index, { photo, image }] of images.entries()) {
      await this.stopIfAsked();
      const start = this.now();
      const vector = await this.embed(image, PREFERRED_DETAIL);
      if (index > 0 || images.length === 1) timedMs += this.now() - start;
      fingerprints.push({ photo, image, vector });
    }
    const rate = Math.max(1, images.length - 1) / Math.max(timedMs / 1000, 0.001);
    const detail = chooseDetail(rate, this.photoKeys.size);
    const settings = { account: this.deps.account, detail, modelKey: modelKey(detail), measuredPhotosPerSecond: rate, chosenAtMs: this.now() };
    await this.deps.store.saveSettings(settings);
    if (detail === PREFERRED_DETAIL) {
      for (const f of fingerprints) {
        await this.save(f.photo, f.image, f.vector, settings.modelKey);
        // Its faces too, so the speed check's photos are analysed in full; a preview that fails leaves them to the analysis proper.
        if (this.faced.has(f.photo.mediaKey)) continue;
        const faces = await this.fetchImage(f.photo, FACE_INPUT);
        if (faces) await this.saveFaces(f.photo, await this.deps.faces.find(faces.image));
      }
    }
    this.progress = { ...this.progress, speedCheckText: speedCheckText(rate, this.photoKeys.size, detail) };
    return settings;
  }

  /** Fingerprints every photo without one and looks for faces in every photo not looked at yet, newest first. */
  private async analyseLibrary(detail: Detail, key: string): Promise<void> {
    const todo = [...this.photos.keys()].filter((k) => !this.done.has(k));
    let lastPhotoMs = 0;
    let lastEnd: number | null = null;
    // Preview links expire: a run of failures reads the library again once, for fresh links, before deciding
    // previews stopped (previewFailures.ts).
    const failures = new PreviewFailures(MAX_FAILED_IN_A_ROW);
    // Previews download a few photos ahead while the graphics card works on the current one.
    const ahead = this.deps.prefetch ?? 4;
    // Only the photos ahead: each is let go of when its turn comes. Kept for the whole run, their pixels (about
    // 2 MB a photo) filled the background page's memory until the face worker could not allocate any more
    // (0.6.16: "Array buffer allocation failed" after 7,648 photos, about 15 GB).
    const fetches = new Map<number, Promise<Previews | null>>();
    const fetchAhead = (index: number) => {
      const mediaKey = todo[index];
      if (mediaKey !== undefined) fetches.set(index, this.prefetch(this.photos.get(mediaKey)!));
    };
    for (let i = 0; i < ahead; i++) fetchAhead(i);
    for (let i = 0; i < todo.length; i++) {
      await this.stopIfAsked();
      const paceStart = this.now();
      lastEnd ??= paceStart;
      await this.deps.pace(lastPhotoMs, async (waiting) => {
        if (waiting === this.progress.waiting) return;
        this.progress = { ...this.progress, waiting };
        await this.emit(true);
      });
      fetchAhead(i + ahead);
      const previewStart = this.now();
      const fetching = fetches.get(i);
      if (fetching === undefined) throw new Error(`The preview of photo ${i} of this run was never fetched`);
      fetches.delete(i);
      const images = await fetching;
      const photo = this.photos.get(todo[i]!)!;
      if (images === null) {
        this.stats.previewFailed();
        this.progress = { ...this.progress, failed: this.progress.failed + 1 };
        const next = failures.failed(i);
        // Failing again with fresh links is no matter of expired links: previews stopped.
        if (next.kind === 'stopped') throw new Pause(PREVIEWS_STOPPED_TEXT, 'preview_unavailable');
        if (next.kind === 'read again') {
          // Not failed after all, unless they fail again with fresh links: every photo left gets one, and the
          // failed ones are tried again.
          this.progress = { ...this.progress, failed: this.progress.failed - next.failed };
          await this.readAgain(new Set(todo.slice(next.from)));
          for (let j = next.from; j < next.from + ahead; j++) fetchAhead(j);
          i = next.from - 1;
        }
        lastEnd = this.now();
        continue;
      }
      failures.succeeded();
      if (this.progress.waiting === WAITING_FOR_NETWORK_TEXT) this.progress = { ...this.progress, waiting: null };
      const aiStart = this.now();
      // Side by side: the fingerprint on the graphics card, the faces on another processor core (the face worker).
      // A failure of either counts as the AI failing.
      // Each step is timed on its own too, so one that grows shows (Per photo, Copy diagnostics).
      const [fingerprinted, faceSearch] = await Promise.all([
        images.print ? this.timed(() => this.embed(images.print!, detail)) : null,
        images.faces ? this.timed(() => this.ai(() => this.deps.faces.find(images.faces!))) : null,
      ]);
      const vector = fingerprinted?.result ?? null;
      const faces = faceSearch?.result ?? null;
      const saveStart = this.now();
      if (images.print && vector) await this.save(photo, images.print, vector, key);
      if (faces) await this.saveFaces(photo, faces);
      const end = this.now();
      lastPhotoMs = saveStart - aiStart;
      this.progress = { ...this.progress, newAnalysed: this.progress.newAnalysed + 1 };
      const timing: PhotoTiming = {
        other: paceStart - lastEnd, pace: previewStart - paceStart, preview: aiStart - previewStart, ai: saveStart - aiStart,
        fingerprint: fingerprinted?.ms ?? 0, faces: faceSearch?.ms ?? 0, save: end - saveStart,
      };
      this.speed!.record(end, timing);
      this.stats.photo(timing, images.tabHidden);
      await this.emit(false);
      lastEnd = end;
    }
  }

  /**
   * Before the first photo: checks the Google Photos tab is still signed in to this account, reads the library again
   * for upload times when the scan is from before they were kept, and saves what is known of the photos to analyse
   * (upload time and size, for choosing which duplicate to keep).
   */
  private async prepare(): Promise<void> {
    await this.ask('session check', () => this.deps.source.status());
    const todo = [...this.photos.values()].filter((p) => !this.done.has(p.mediaKey));
    const unknown = todo.filter((p) => p.uploadedAtMs === undefined).map((p) => p.mediaKey);
    if (unknown.length > 0) await this.readAgain(new Set(unknown));
    const info: PhotoInfo[] = [];
    for (const { mediaKey } of todo) {
      const { uploadedAtMs, width, height } = this.photos.get(mediaKey)!;
      // Not listed again (gone since the scan): no upload time to save.
      if (uploadedAtMs !== undefined) info.push({ account: this.deps.account, mediaKey, uploadedAtMs, width, height });
    }
    await this.deps.store.savePhotoInfo(info);
  }

  /**
   * Reads the library again, newest first, until it has listed every photo of [wanted] (or it ends), and keeps what it
   * lists of them: fresh preview links, and upload times. The photos left to do are usually the newest, so it rarely
   * reads far.
   */
  private async readAgain(wanted: Set<string>): Promise<void> {
    const missing = new Set(wanted);
    let token: string | null = null;
    do {
      await this.stopIfAsked();
      const page = await this.ask('library', () => this.deps.source.libraryPhotos(token));
      for (const photo of page.entries) {
        if (missing.delete(photo.mediaKey)) this.photos.set(photo.mediaKey, photo);
      }
      token = page.nextPageToken;
    } while (token !== null && missing.size > 0);
  }

  /** [work]'s result, and how long it took. */
  private async timed<T>(work: () => Promise<T>): Promise<{ result: T; ms: number }> {
    const start = this.now();
    const result = await work();
    return { result, ms: this.now() - start };
  }

  private async embed(image: RgbaImage, detail: Detail): Promise<Float32Array> {
    const vector = await this.ai(() => this.deps.embedder.embed(image, detail));
    this.embeddedThisRun++;
    return vector;
  }

  /** Runs the AI, telling its failures (on the graphics card, in its runtime) from everything else. */
  private async ai<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      throw new AiFailure(e);
    }
  }

  private async save(photo: LibraryPhoto, image: RgbaImage, vector: Float32Array, key: string): Promise<void> {
    await this.deps.store.saveEmbedding({ modelKey: key, mediaKey: photo.mediaKey, account: this.deps.account, vector, quality: measureQuality(image), createdAtMs: this.now() });
    this.analysed.add(photo.mediaKey);
    if (this.faced.has(photo.mediaKey)) this.done.add(photo.mediaKey);
  }

  private async saveFaces(photo: LibraryPhoto, faces: Face[]): Promise<void> {
    await this.deps.store.saveFaces({ account: this.deps.account, model: FACE_MODEL, mediaKey: photo.mediaKey, faces });
    this.faced.add(photo.mediaKey);
    if (this.analysed.has(photo.mediaKey)) this.done.add(photo.mediaKey);
  }

  /**
   * Starts fetching ahead the previews [photo] still needs: for its fingerprint, for its faces, or both. A failure
   * surfaces when the photo's turn comes, not as an unhandled error before; null when one can't be had right now.
   */
  private prefetch(photo: LibraryPhoto): Promise<Previews | null> {
    const fetching = (async (): Promise<Previews | null> => {
      // Both sizes at once: one after the other, a photo waited for two of Google's answers, and with a fast
      // graphics card the previews fell behind (test/app/analysisSpeed.test.ts).
      const [print, faces] = await Promise.all([
        this.analysed.has(photo.mediaKey) ? null : this.fetchImage(photo, PREVIEW_SIZE_PX),
        this.faced.has(photo.mediaKey) ? null : this.fetchImage(photo, FACE_INPUT),
      ]);
      if (print === null && !this.analysed.has(photo.mediaKey)) return null;
      if (faces === null && !this.faced.has(photo.mediaKey)) return null;
      const said = [print, faces].flatMap((f) => (f === null || f.tabHidden === null ? [] : [f.tabHidden]));
      return { print: print?.image ?? null, faces: faces?.image ?? null, tabHidden: said.length === 0 ? null : said.includes(true) };
    })();
    fetching.catch(() => {});
    return fetching;
  }

  /**
   * A preview as pixels, [sizePx] on its longer side, and whether the Google Photos tab was out of sight meanwhile; null
   * when this photo's preview can't be had right now (counted as failed).
   */
  private async fetchImage(photo: LibraryPhoto, sizePx: number = PREVIEW_SIZE_PX): Promise<{ image: RgbaImage; tabHidden: boolean | null } | null> {
    if (!photo.thumbUrl) return null;
    let rateLimits = 0;
    let waited = 0;
    let networkAttempts = 0;
    for (;;) {
      let preview: Preview;
      try {
        preview = await this.deps.source.preview(photo.thumbUrl, sizePx);
      } catch (e) {
        if (!(e instanceof SourceError)) throw e; // a bug, not this photo's fault: stops the run with its reason
        switch (e.kind) {
          case 'RATE_LIMIT':
            if (++rateLimits > MAX_RATE_LIMITS) throw new Pause('Google is limiting preview downloads. Resume the analysis later.', 'rate_limit');
            this.stats.rateLimited(RATE_LIMIT_WAIT_MS * rateLimits);
            await this.sleep(RATE_LIMIT_WAIT_MS * rateLimits);
            break;
          case 'SESSION':
          case 'NO_PHOTOS_TAB':
            noteUnclearSignIn(analysisWhere('preview'), e);
            throw new Pause(waitingForPhotosText(e), googleFailureReason(e), true);
          case 'PROTOCOL':
          case 'BAD_REQUEST':
            throw new Pause(INCOMPATIBLE_TEXT, 'google_changed', false, logGoogleProblem(analysisWhere('preview'), e));
          case 'TRANSIENT': // the network, not the photo: waited out, then the same photo again
            waited = await this.waitForNetwork(waited, ++networkAttempts);
            break;
          default: // this photo's preview is missing: counted as failed, tried next time
            return null;
        }
        continue;
      }
      try {
        return { image: await this.deps.decode(preview), tabHidden: preview.tabHidden };
      } catch (e) {
        console.warn('Photo Cleaner: a photo preview could not be decoded', e);
        return null; // counted as failed, tried next time
      }
    }
  }

  /**
   * A request for a library page or which account is signed in, whose answer must be this account's: network failures
   * are waited out and refusals tried again a few times.
   */
  private async ask<T extends { accountFingerprint: string }>(what: 'library' | 'session check', request: () => Promise<T>): Promise<T> {
    let waited = 0;
    let networkAttempts = 0;
    for (let attempt = 1; ; attempt++) {
      const start = this.now();
      try {
        const answer = await request();
        if (what === 'library') this.stats.add('pagesMs', this.now() - start);
        if (answer.accountFingerprint !== this.deps.account) {
          throw new Pause('The Google Photos tab is signed in to a different account. Switch it back, then resume.', 'other_account');
        }
        return answer;
      } catch (e) {
        if (!(e instanceof SourceError)) throw e;
        if (waitsForPhotos(e)) {
          noteUnclearSignIn(analysisWhere(what), e);
          throw new Pause(waitingForPhotosText(e), googleFailureReason(e), true);
        }
        if (isIncompatible(e.kind)) throw new Pause(INCOMPATIBLE_TEXT, 'google_changed', false, logGoogleProblem(analysisWhere(what), e));
        if (e.kind === 'TRANSIENT') {
          waited = await this.waitForNetwork(waited, ++networkAttempts);
          continue;
        }
        if (attempt >= MAX_PAGE_ATTEMPTS) {
          if (e.kind === 'RATE_LIMIT') throw new Pause('Google is limiting requests. Resume the analysis later.', 'rate_limit');
          throw new Pause(refusedText('library', e.rpcCode ?? e.httpStatus), googleFailureReason(e), false, logGoogleProblem(analysisWhere(what), e));
        }
        await this.sleep(5_000 * attempt);
      }
    }
  }

  /**
   * One wait for the network ([attempt], counting from 1), after [waited] ms of waiting: says so while it lasts,
   * and pauses once [NETWORK_PATIENCE_MS] is used up. Returns the time waited in all.
   */
  private async waitForNetwork(waited: number, attempt: number): Promise<number> {
    const delay = networkDelayMs(attempt);
    if (waited + delay > NETWORK_PATIENCE_MS) throw new Pause(OFFLINE_TEXT, 'network');
    if (this.progress.waiting !== WAITING_FOR_NETWORK_TEXT) {
      this.progress = { ...this.progress, waiting: WAITING_FOR_NETWORK_TEXT };
      await this.emit(true);
    }
    this.stats.networkWait(delay);
    await this.sleep(delay);
    await this.stopIfAsked();
    return waited + delay;
  }

  private async stopIfAsked(): Promise<void> {
    if (await this.deps.shouldStop()) throw new UserStop();
  }

  /** The taken date of the oldest photo analysed in this run so far (the run goes newest first); null before the first. */
  private oldestAnalysedMs(): number | null {
    let oldest: number | null = null;
    for (const key of this.done) {
      if (this.doneBeforeRun.has(key)) continue;
      const takenAtMs = this.takenAt.get(key);
      if (takenAtMs !== undefined && (oldest === null || takenAtMs < oldest)) oldest = takenAtMs;
    }
    return oldest;
  }

  /** Progress at most once a second while working, so saving it costs nothing noticeable. */
  private async emit(force: boolean): Promise<void> {
    const now = this.now();
    if (!force && now - this.lastEmitMs < PROGRESS_EVERY_MS) return;
    this.lastEmitMs = now;
    const recent = this.speed?.recent(now) ?? null;
    const rate = recent?.photosPerSecond ?? null;
    const remaining = this.photoKeys.size - this.done.size;
    this.progress = {
      ...this.progress,
      analysed: this.done.size,
      photosPerSecond: rate,
      etaSeconds: rate && remaining > 0 ? Math.round(remaining / rate) : null,
      analysedBackToMs: this.oldestAnalysedMs(),
      perPhotoMs: recent?.perPhoto ?? null,
    };
    await this.deps.onProgress(this.progress);
    const done = this.usageTotal - (this.photoKeys.size - this.done.size);
    if (this.usageTotal > 0 && done > 0) {
      for (const [label, reached] of [['first', true], ['25', done / this.usageTotal >= .25], ['50', done / this.usageTotal >= .5], ['75', done / this.usageTotal >= .75]] as const) {
        if (reached && !this.milestones.has(label)) {
          this.milestones.add(label);
          emitUsage({ name: 'analysis_progress', params: { milestone: label } }, `${this.usageKey}:progress:${label}`);
        }
      }
    }
  }
}

/** The previews a photo still needs: for its fingerprint ([PREVIEW_SIZE_PX]) and for its faces ([FACE_INPUT]); null when it has that already. */
interface Previews {
  print: RgbaImage | null;
  faces: RgbaImage | null;
  /** Whether the Google Photos tab was out of sight while either downloaded; null when its page script did not say. */
  tabHidden: boolean | null;
}

/** The scan's photos (not its videos), newest first, with what the analysis needs of each. */
function newestFirst(items: InventoryItem[]): Map<string, LibraryPhoto> {
  const photos = items.filter((i) => i.mediaType === 'PHOTO').sort((a, b) => b.takenAtMs - a.takenAtMs || (a.mediaKey < b.mediaKey ? -1 : 1));
  return new Map(photos.map((i) => [i.mediaKey, { mediaKey: i.mediaKey, mediaType: 'PHOTO', uploadedAtMs: i.uploadedAtMs, width: i.width, height: i.height, thumbUrl: i.thumbUrl }]));
}

function intersect(a: Set<string>, b: Set<string>): Set<string> {
  return new Set([...a].filter((k) => b.has(k)));
}

/** "Speed check: 5.7 photos a second at detail 140, so your 17,202 photos take about 50 min." */
export function speedCheckText(rate: number, photos: number, detail: Detail): string {
  const minutes = Math.round(photos / rate / 60);
  const duration = minutes >= 90 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
  const base = `Speed check: ${rate.toFixed(1)} photos a second at detail ${PREFERRED_DETAIL}`;
  return detail === PREFERRED_DETAIL
    ? `${base}, so your ${photos.toLocaleString('en-GB')} photos take about ${duration}.`
    : `${base}: about ${duration} for your ${photos.toLocaleString('en-GB')} photos, so this library uses detail ${FALLBACK_DETAIL}, about twice as fast and nearly as good.`;
}
