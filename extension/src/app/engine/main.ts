// The background page (offscreen document): runs every account's library scans and analyses,
// independent of any tab. Google is reached through the service worker (this page has
// no tab access), which runs each request in a Photos tab signed in to the account. One analysis
// at a time uses the graphics card. With nothing left to run it asks to be closed.

import type { ReadOp } from '../../shared/protocol';
import { photosLeftToAnalyse, runAnalysis } from '../ai/analysis';
import { IndexedDbAnalysisStore } from '../ai/analysisStore';
import { decodePreview, TransformersEmbedder } from '../ai/embedder';
import { faceWorker } from '../ai/faceWorkerClient';
import { currentOs, graphicsText, probeGraphics } from '../ai/graphics';
import { decidePace, WAIT_CHECK_MS } from '../ai/gentle';
import { refreshReviewSummary, trashQueueDeps, trashQueuePass } from '../duplicates/session';
import { IndexedDbReviewStore } from '../duplicates/reviewStore';
import { recoverInterrupted } from '../duplicates/trash';
import { IndexedDbInventoryStore } from '../scan/inventoryStore';
import { runScan } from '../scan/session';
import { OpPhotosSource } from '../scan/source';
import { ENGINE_STARTED_KEY } from '../shared/constants';
import { runPageOp } from '../shared/pageOps';
import { IDLE_GRACE_MS } from './idleGrace';
import { ALIVE_EVERY_MS, endJob, markAlive, reportProgress, type AnalysisJob, type Job, type ScanJob } from '../shared/job';
import { IndexedDbPreferences } from '../shared/preferences';
import { IndexedDbProblemLog, keepProblemsHere, problemsSaved, recordUnexpected, type RunEntry, type RunOutcome } from '../shared/problemLog';
import { keepRun as keepRunSummary, type KeptRun } from './runSummary';
import { AnalysisStats, ScanStats, type RunStats } from '../shared/runStats';
import { IndexedDbJobStore, onJobsChanged } from '../shared/store';
import { analyseAfterScan, checkForNewPhotosForQueue } from '../shared/actions';
import { BUILT_VERSION } from '../shared/version';
import { emitUsage } from '../shared/usageClient';
import { watchThisPage } from '../shared/pageWatch';
import { reportFailure } from '../shared/failureReason';
import { takeFreshStart } from '../shared/freshStart';
import type { PauseReason } from '../shared/usage';
import { shouldStayAwake, TrashProgress } from './stayAwake';

keepProblemsHere();
// Its long tasks can block the other pages of the extension too, which usually share its process: watched, without a heartbeat (it is never visible).
watchThisPage('engine', false);

const jobs = new IndexedDbJobStore();
const inventory = new IndexedDbInventoryStore();
const analysis = new IndexedDbAnalysisStore();
const review = new IndexedDbReviewStore();
const embedder = new TransformersEmbedder();
const faces = faceWorker();
const diagnostics = new IndexedDbProblemLog();
const preferences = new IndexedDbPreferences();
const active = new Set<string>();
let trashRunning = false;
const trashProgress = new TrashProgress();
/** Set once this page has asked to be replaced by a fresh one: it starts nothing more. */
let replacing = false;

// --- run summaries (Copy diagnostics) ---

const runSummaryDeps = { saveRun: (run: RunEntry) => diagnostics.saveRun(run), version: BUILT_VERSION, nowMs: () => Date.now() };
const keepRun = (job: Job, run: { stats: RunStats }, refresh?: () => Promise<void>) => keepRunSummary(runSummaryDeps, job.id, run, refresh);

/** Runs [work], keeping its run's summary to the end, also when it stops unexpectedly. */
async function withRunSummary<O extends { kind: RunOutcome }>(kept: KeptRun, work: () => Promise<O>): Promise<O> {
  let outcome: O;
  try {
    outcome = await work();
  } catch (error) {
    await kept.end('stopped unexpectedly');
    throw error;
  }
  await kept.end(outcome.kind);
  return outcome;
}

/** "intel / gen-12lp · linux": the graphics card the browser offers, as WebGPU names it, or why there is none. */
async function graphicsName(): Promise<string> {
  const os = currentOs();
  try {
    return graphicsText(await probeGraphics((navigator as Navigator & { gpu?: Parameters<typeof probeGraphics>[0] }).gpu), os);
  } catch (error) {
    console.warn('Photo Cleaner: could not ask which graphics card there is', error);
    return graphicsText(null, os);
  }
}

/** Whether the AI model's files are on this computer already (the embedder's own check). */
async function modelCached(): Promise<boolean | null> {
  try {
    return await caches.has('transformers-cache');
  } catch (error) {
    console.warn('Photo Cleaner: could not check for the AI model files', error);
    return null;
  }
}

function sourceFor(account: string) {
  return new OpPhotosSource((op: ReadOp, params: Record<string, unknown>) => runPageOp(account, op, params));
}

/** When a scan or analysis stopped for a reason nobody foresaw. Nothing in the library was changed. */
const UNEXPECTED_STOP_TEXT = 'Something unexpected went wrong, so the scan stopped. Nothing in your library was changed. Resume to try again.';

const isRunning = async (id: string) => (await jobs.get(id))?.status === 'running';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function finish(job: Job, outcome: { kind: string; reason?: string; untilPhotosOpen?: boolean; why?: PauseReason }): Promise<void> {
  if (outcome.kind === 'stopped') return; // the user's pause is already saved
  const result = outcome.kind === 'completed' ? 'completed' : outcome.kind === 'failed' ? 'failed' : 'paused';
  await jobs.update(job.id, (j) => (j ? endJob(j, result, outcome.reason ?? null, Date.now(), outcome.untilPhotosOpen === true) : null));
  if (result !== 'completed') emitUsage({ name: 'job_paused', params: { feature: job.kind === 'analysis' ? 'analysis' : 'scan', reason: outcome.why ?? 'other', actor: 'automatic' } });
  if (outcome.untilPhotosOpen) console.info(`Photo Cleaner: ${job.kind} paused until Google Photos is back: ${outcome.reason}`);
}

async function runScanJob(job: ScanJob): Promise<void> {
  const stats = new ScanStats();
  const outcome = await withRunSummary(keepRun(job, stats), () => runScan({
    account: job.account,
    source: sourceFor(job.account),
    store: inventory,
    stats,
    shouldStop: async () => !(await isRunning(job.id)),
    onProgress: async (progress) => void (await jobs.update(job.id, (j) => (j?.kind === 'library-scan' ? reportProgress(j, progress, Date.now()) : j))),
    // Photo Cleaner's own check reads every album, so the scan it leaves is good for a day again.
    fullRead: job.automatic === true,
  }));
  await finish(job, outcome);
  // One Scan does both: a finished library scan starts (or continues) the analysis; after the automatic check, only for a few photos.
  if (outcome.kind === 'completed') {
    await analyseAfterScan(jobs, job, () => photosLeftToAnalyse(inventory, analysis, job.account), () => preferences.autoAnalysisLimit(job.account), Date.now());
  }
}

// --- gentle mode ---

let idleCache: { state: string; atMs: number } | null = null;

async function userActive(): Promise<boolean> {
  if (!idleCache || Date.now() - idleCache.atMs > 10_000) {
    const state = (await chrome.runtime.sendMessage({ kind: 'app-idle-state' })) as string;
    idleCache = { state, atMs: Date.now() };
  }
  return idleCache.state === 'active';
}

async function onBattery(): Promise<boolean> {
  const getBattery = (navigator as Navigator & { getBattery?: () => Promise<{ charging: boolean }> }).getBattery;
  if (!getBattery) return false;
  return !(await getBattery.call(navigator)).charging;
}

async function pace(jobKey: string, lastPhotoMs: number, show: (waiting: string | null) => Promise<void>): Promise<void> {
  for (;;) {
    const job = await jobs.get(jobKey);
    if (job?.kind !== 'analysis' || job.status !== 'running') return; // paused meanwhile: the analysis stops itself
    // The user's Full speed choice holds for every analysis, the one after Photo Cleaner's own check too (2026-12-14).
    const decision = decidePace({ fullSpeed: job.fullSpeed, onBattery: await onBattery(), userActive: await userActive() }, lastPhotoMs);
    switch (decision.kind) {
      case 'go':
        return show(null);
      case 'slow':
        await show(decision.text);
        return sleep(decision.extraMs);
      case 'wait':
        await show(decision.text);
        await sleep(WAIT_CHECK_MS);
    }
  }
}

async function runAnalysisJob(job: AnalysisJob): Promise<void> {
  const stats = new AnalysisStats();
  Object.assign(stats.stats, { fullSpeedAtStart: job.fullSpeed, fullSpeedNow: job.fullSpeed, graphics: await graphicsName(), modelCached: await modelCached() });
  const fullSpeedNow = async () => {
    const now = await jobs.get(job.id);
    stats.stats.fullSpeedNow = now?.kind === 'analysis' ? now.fullSpeed : null;
  };
  const outcome = await withRunSummary(keepRun(job, stats, fullSpeedNow), () => runAnalysis({
    usageKey: `analysis:${job.account}:${job.startedAtMs}`,
    usageStartedAt: job.startedAtMs,
    account: job.account,
    source: sourceFor(job.account),
    inventory,
    store: analysis,
    embedder,
    faces,
    decode: decodePreview,
    // A resumed job goes on counting; a new one (Scan, Check for new photos) starts with no progress.
    newPhotosThisJob: job.progress.newPhotos,
    newAnalysedThisJob: job.progress.newAnalysed,
    shouldStop: async () => !(await isRunning(job.id)),
    takeFreshStart: () => takeFreshStart(Date.now()),
    pace: (lastPhotoMs, show) => pace(job.id, lastPhotoMs, show),
    stats,
    onProgress: async (progress) => void (await jobs.update(job.id, (j) => (j?.kind === 'analysis' ? reportProgress(j, progress, Date.now()) : j))),
  }));
  if (outcome.kind === 'ai failed') {
    console.error('Photo Cleaner: the AI stopped working', outcome.error);
    recordUnexpected(outcome.restart ? 'analysis: the AI failed, starting afresh' : 'analysis: the AI failed', outcome.error);
    if (outcome.restart) {
      // The job stays running: a new background page has a new connection to the graphics card and a
      // new AI runtime, and carries on from what is saved. (Only after this run made progress, or once in a while (freshStart.ts), so it can't loop.)
      replacing = true;
      await problemsSaved();
      await chrome.runtime.sendMessage({ kind: 'app-restart-engine' });
      return;
    }
  }
  await finish(job, outcome);
  // The popup can then say how many groups are waiting, before the review tab is ever opened.
  if (outcome.kind === 'completed') {
    await refreshReviewSummary(job.account).catch((error: unknown) => console.warn('Photo Cleaner: could not work out the groups to review', error));
  }
}

// --- keeping the computer awake (stayAwake.ts) ---

/** What the service worker was last told; it lets the computer sleep by itself once this page is closed. */
let keptAwake = false;

/** Tells the service worker when the computer should be kept awake, or no longer. Only this page knows what is getting on. */
async function keepComputerAwake(): Promise<void> {
  const running = (await jobs.all()).filter((job) => job.status === 'running' && active.has(job.id));
  const on = shouldStayAwake(running, trashProgress.gettingOn(Date.now()), await onBattery());
  if (on === keptAwake) return;
  keptAwake = on;
  try {
    await chrome.runtime.sendMessage({ kind: 'app-keep-awake', on });
  } catch (error) {
    keptAwake = !on; // asked again at the next look
    throw error;
  }
}

/** Looked at when a job starts and every [ALIVE_EVERY_MS]: the charger, Full speed and the trash queue change meanwhile. */
function lookAtKeepingAwake(): void {
  keepComputerAwake().catch((error: unknown) => console.warn('Photo Cleaner: could not say whether to keep the computer awake', error));
}

// --- trash queue ---

/** The review tab used this interval before the queue moved here. It stays responsive without hammering Google. */
const TRASH_QUEUE_EVERY_MS = 2_000;

async function runTrashQueues(): Promise<void> {
  for (;;) {
    const accounts = await review.trashWorkAccounts();
    if (accounts.length === 0) return;
    for (const account of accounts) {
      try {
        const deps = trashQueueDeps(account);
        await recoverInterrupted(deps);
        // Queued photos on a scan out of date: the queue starts "Check for new photos" here, and they go once it is done.
        const { counts } = await trashQueuePass(account, undefined, undefined, async () => {
          if (await checkForNewPhotosForQueue(jobs, account, Date.now())) void check();
        });
        trashProgress.passed(account, counts, Date.now());
      } catch (error) {
        // A passing Google/Photos-tab problem is retried on the next pass. The queue's saved states
        // make every retry safe, including when this page or the browser closes in between.
        console.warn('Photo Cleaner: the background trash queue will try again', error);
      }
    }
    await sleep(TRASH_QUEUE_EVERY_MS);
  }
}

function startTrashQueues(): void {
  if (trashRunning) return;
  trashRunning = true;
  void runTrashQueues()
    .catch((error: unknown) => {
      console.error('Photo Cleaner: the background trash queue stopped unexpectedly', error);
      recordUnexpected('trash queue: stopped unexpectedly', error);
    })
    .finally(() => {
      trashRunning = false;
      void check();
    });
}

let idleTimer: ReturnType<typeof setTimeout> | null = null;

/** Closing this page would lose problems not yet saved; the service worker closes it only if no job is running. */
async function askToBeClosed(): Promise<void> {
  try {
    await problemsSaved();
    await chrome.runtime.sendMessage({ kind: 'app-engine-idle' });
  } catch (error) {
    console.warn('Photo Cleaner: could not ask for this page to be closed', error);
  }
}

/** Starts a run for every running job that doesn't have one (one analysis at a time); after a while with none left, asks to be closed. */
async function check(): Promise<void> {
  if (replacing) return;
  const all = await jobs.all();
  for (const job of all) {
    if (job.status !== 'running' || active.has(job.id)) continue;
    if (job.kind === 'analysis' && [...active].some((id) => id.startsWith('analysis:'))) continue; // the graphics card is busy
    active.add(job.id);
    lookAtKeepingAwake();
    (job.kind === 'library-scan' ? runScanJob(job) : runAnalysisJob(job))
      .catch(async (error: unknown) => {
        // A bug or something truly unexpected: the details go to the console and the problem log (Copy diagnostics).
        console.error('Photo Cleaner: the scan stopped because of an unexpected error', error);
        reportFailure(job.kind === 'analysis' ? 'analysis' : 'scan', `${job.kind === 'library-scan' ? 'scan' : 'analysis'}: stopped unexpectedly`, error);
        await jobs.update(job.id, (j) => (j ? endJob(j, 'paused', UNEXPECTED_STOP_TEXT, Date.now()) : null));
      })
      .finally(() => {
        active.delete(job.id);
        void check();
      });
  }
  if (!trashRunning && (await review.trashWorkAccounts()).length > 0) startTrashQueues();
  if (active.size === 0 && !trashRunning) {
    // Nothing to run: it asks to be closed only after a while, so a resume reuses this page and its loaded model (idleGrace.ts).
    idleTimer ??= setTimeout(() => {
      idleTimer = null;
      void askToBeClosed();
    }, IDLE_GRACE_MS);
  } else if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

/**
 * Every running job this page has in hand says so now and then, also while it waits (a rate limit,
 * gentle mode, the model download): without it, the surfaces show the job as not responding (see
 * notResponding in shared/job.ts).
 */
setInterval(() => {
  for (const id of active) {
    jobs.update(id, (j) => (j ? markAlive(j, Date.now()) : null)).catch((error: unknown) => console.warn('Photo Cleaner: could not say a job is still running', error));
  }
  lookAtKeepingAwake();
}, ALIVE_EVERY_MS);

// This page is going away (the service worker closed its tab, or the extension was reloaded): the graphics memory goes
// back now. Firefox otherwise keeps it until the browser is restarted or short of memory, and every page the analysis
// opened added about 0.7 GB (embedder.ts, release).
addEventListener('pagehide', () => embedder.release());

// A job started or resumed anywhere is picked up straight away.
onJobsChanged(() => void check());
void check();

// For the guard (engine/guard.ts): from here on, an error no longer means the page couldn't start.
(globalThis as Record<string, unknown>)[ENGINE_STARTED_KEY] = true;
