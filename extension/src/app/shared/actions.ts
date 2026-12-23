// What the buttons do. Changes go to the job store (saved, announced to every surface);
// the service worker is then asked to make sure the background page is running.

import { NO_ANALYSIS } from '../ai/analysis';
import { albumsReadAtMs, endJob, jobId, markAlive, NOT_RESPONDING_AFTER_MS, pauseJob, resumeIfWaitingForPhotos, resumeJob, setFullSpeed, startAnalysisJob, startAutomaticScanJob, startScanJob, type Job, type JobKind, type ScanJob } from './job';
import type { AppRequest } from './messages';
import type { ScanView } from './jobView';
import { recordProblem } from './problemLog';
import type { JobStore } from './store';
import { emitUsage } from './usageClient';

export type Send = (request: AppRequest) => Promise<unknown>;

/** Scan: reads the library, then the analysis follows by itself. */
export async function startScan(store: JobStore, send: Send, account: string, nowMs: number): Promise<Job | null> {
  const previous = await store.get(jobId('library-scan', account));
  const saved = await store.update(jobId('library-scan', account), () => startScanJob(account, nowMs));
  if (saved) emitUsage({ name: 'scan_requested', params: { attempt_kind: previous ? 'refresh' : 'initial' } });
  await send({ kind: 'app-wake-engine' });
  return saved;
}

/**
 * The trash queue's own "Check for new photos": photos wait in the queue on a scan out of date, so a check starts
 * without the user pressing the button. Only over a finished scan (or none): a scan running is already the check,
 * and one paused or failed stays as the user or the problem left it. Returns whether a check started; the caller
 * then makes sure the background page runs it.
 */
export async function checkForNewPhotosForQueue(store: JobStore, account: string, nowMs: number): Promise<boolean> {
  let started = false;
  await store.update(jobId('library-scan', account), (current) => {
    if (current !== null && current.status !== 'finished') return current;
    started = true;
    return startScanJob(account, nowMs);
  });
  if (started) emitUsage({ name: 'scan_requested', params: { attempt_kind: 'refresh' } });
  return started;
}

/**
 * How long after the albums were last read in full Photo Cleaner checks for new photos by itself as it opens. Short
 * of the day after which nothing can be trashed (SCAN_MAX_AGE_MS), so a session that starts near that limit doesn't
 * run into it and wait for a check before trashing (decided 2026-12-10).
 */
export const CHECK_ON_OPEN_AFTER_MS = 18 * 3_600_000;

/**
 * Photo Cleaner was opened (the popup, the panel or the review tab) with a Google Photos tab signed in to [account]:
 * a check for new photos starts by itself ([ScanJob.automatic]) when the albums were last read in full
 * [CHECK_ON_OPEN_AFTER_MS] ago or more (or "in the future": the clock moved back, so their age is unknown). Only over
 * a finished scan: never the first scan, never over one running, paused or failed, and not while an analysis runs or the user has paused it.
 * Returns whether it started; the caller then makes sure the background page runs it.
 */
export async function checkForNewPhotosOnOpen(store: JobStore, account: string, nowMs: number): Promise<boolean> {
  const analysis = await store.get(jobId('analysis', account));
  if (analysis?.status === 'running') return false;
  // An analysis the user paused stays quiet: the check would move step 1 by itself while step 2 sits paused (2026-12-23).
  // One paused only for want of Google Photos isn't the user's pause (as in analyseAfterScan).
  if (analysis?.status === 'paused' && analysis.resumeWhenPhotosOpen !== true) return false;
  let started = false;
  await store.update(jobId('library-scan', account), (current) => {
    if (current?.kind !== 'library-scan' || current.status !== 'finished') return current;
    const readAt = albumsReadAtMs(current);
    if (readAt <= nowMs && nowMs - readAt < CHECK_ON_OPEN_AFTER_MS) return current;
    started = true;
    return startAutomaticScanJob(account, nowMs);
  });
  if (started) emitUsage({ name: 'scan_requested', params: { attempt_kind: 'refresh' } });
  return started;
}

/**
 * [scan] finished: the analysis follows, so one Scan does both. After Photo Cleaner's own check ([ScanJob.automatic])
 * only when [left] photos to analyse are at most the user's [limit], and not over an analysis the user paused: a
 * large batch would keep the graphics card busy unasked, so Check for new photos on the Scan tab analyses it instead
 * (Duplicates and Clutter say photos aren't analysed yet). That analysis ([AnalysisJob.automatic]) keeps the user's Full speed choice.
 */
export async function analyseAfterScan(store: JobStore, scan: ScanJob, left: () => Promise<number>, limit: () => Promise<number>, nowMs: number): Promise<void> {
  const automatic = scan.automatic === true;
  if (automatic) {
    const analysis = await store.get(jobId('analysis', scan.account));
    if (analysis?.status === 'paused' && analysis.resumeWhenPhotosOpen !== true) return;
    if ((await left()) > (await limit())) return;
  }
  await store.update(jobId('analysis', scan.account), (previous) =>
    startAnalysisJob(scan.account, nowMs, previous?.kind === 'analysis' ? previous : null, NO_ANALYSIS, automatic));
}

/** Analyse again (e.g. after a failure); photos already analysed are skipped. */
export async function startAnalysis(store: JobStore, send: Send, account: string, nowMs: number): Promise<Job | null> {
  const saved = await store.update(jobId('analysis', account), (previous) =>
    startAnalysisJob(account, nowMs, previous?.kind === 'analysis' ? previous : null, NO_ANALYSIS));
  await send({ kind: 'app-wake-engine' });
  return saved;
}

/** The Scan card's button: does what its view says ([action] on [target]). */
export function scanButton(view: Pick<ScanView, 'action' | 'target'> & { action: Exclude<ScanView['action'], 'open-photos' | 'allow-access'> }, store: JobStore, send: Send, account: string, nowMs: number): Promise<Job | null> {
  switch (view.action) {
    case 'start':
    case 'restart':
      return view.target === 'library-scan' ? startScan(store, send, account, nowMs) : startAnalysis(store, send, account, nowMs);
    case 'pause':
      return pause(store, view.target, account, nowMs);
    case 'resume':
      return resume(store, send, view.target, account, nowMs);
    case 'restart-engine':
      return restartEngine(store, send, view.target, account, nowMs);
  }
}

export async function pause(store: JobStore, kind: JobKind, account: string, nowMs: number): Promise<Job | null> {
  const saved = await store.update(jobId(kind, account), (job) => (job ? pauseJob(job, nowMs) : null));
  if (saved) emitUsage({ name: 'job_paused', params: { feature: kind === 'analysis' ? 'analysis' : 'scan', reason: 'user', actor: 'user' } });
  return saved;
}

export async function resume(store: JobStore, send: Send, kind: JobKind, account: string, nowMs: number): Promise<Job | null> {
  const saved = await store.update(jobId(kind, account), (job) => (job ? resumeJob(job, nowMs) : null));
  if (saved) emitUsage({ name: 'job_resumed', params: { feature: kind === 'analysis' ? 'analysis' : 'scan', actor: 'user' } });
  await send({ kind: 'app-wake-engine' });
  return saved;
}

/**
 * Google Photos is open and signed in to [account]: the jobs that paused only for want of it carry
 * on. Returns whether any did (then the background page must run).
 */
export async function resumeWaitingForPhotos(store: JobStore, account: string, nowMs: number): Promise<boolean> {
  let resumed = false;
  for (const kind of ['library-scan', 'analysis'] as const) {
    let changed = false;
    await store.update(jobId(kind, account), (job) => {
      if (!job) return null;
      const next = resumeIfWaitingForPhotos(job, account, nowMs);
      if (next !== job) { resumed = true; changed = true; }
      return next;
    });
    if (changed) emitUsage({ name: 'job_resumed', params: { feature: kind === 'analysis' ? 'analysis' : 'scan', actor: 'automatic' } });
  }
  return resumed;
}

/** The background page couldn't start: every running job pauses, saying why (resumable). Returns how many did. */
export async function pauseRunningJobs(store: JobStore, notice: string, nowMs: number): Promise<number> {
  let paused = 0;
  for (const job of await store.all()) {
    if (job.status !== 'running') continue;
    await store.update(job.id, (current) => (current?.status === 'running' ? endJob(current, 'paused', notice, nowMs) : current));
    paused++;
  }
  return paused;
}

/**
 * Restart on a job whose background page stopped responding: kept in the problem log, then the
 * service worker starts a new page, which carries on from the saved position.
 */
export async function restartEngine(store: JobStore, send: Send, kind: JobKind, account: string, nowMs: number): Promise<Job | null> {
  recordProblem({
    where: `${kind === 'library-scan' ? 'scan' : 'analysis'}: background page not responding`,
    kind: 'UNEXPECTED',
    message: `No sign of life for over ${NOT_RESPONDING_AFTER_MS / 1000} s; restarted by the user`,
    rpcCode: null, httpStatus: null, request: null, answer: null, stack: null,
  }, nowMs);
  const saved = await store.update(jobId(kind, account), (job) => (job ? markAlive(job, nowMs) : null));
  await send({ kind: 'app-restart-engine' });
  return saved;
}

export function setAnalysisFullSpeed(store: JobStore, account: string, fullSpeed: boolean, nowMs: number): Promise<Job | null> {
  return store.update(jobId('analysis', account), (job) => {
    // Stage 1 can set the choice before there is an analysis job. Keep it paused until the
    // photo list is finished; the engine then starts it with this saved choice.
    const analysis = job?.kind === 'analysis' ? job : pauseJob(startAnalysisJob(account, nowMs, null, NO_ANALYSIS), nowMs);
    return setFullSpeed(analysis, fullSpeed, nowMs);
  });
}
