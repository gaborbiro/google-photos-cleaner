import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { analyseAfterScan, CHECK_ON_OPEN_AFTER_MS, checkForNewPhotosForQueue, checkForNewPhotosOnOpen, pause, pauseRunningJobs, resume, resumeWaitingForPhotos, scanButton, setAnalysisFullSpeed, startAnalysis, startScan } from '../../src/app/shared/actions';
import { endJob, ENGINE_FAILED_TEXT, jobId, NO_PROGRESS, reportProgress, startAutomaticScanJob, startScanJob } from '../../src/app/shared/job';
import { keepProblems, problemsSaved, type ProblemEntry } from '../../src/app/shared/problemLog';
import type { AppRequest } from '../../src/app/shared/messages';
import { IndexedDbJobStore } from '../../src/app/shared/store';

function recorder() {
  const sent: AppRequest[] = [];
  return { sent, send: async (request: AppRequest) => void sent.push(request) };
}

const scanOf = (account: string) => jobId('library-scan', account);

describe('scan actions (on the real job store, in memory)', () => {
  it('starting saves a running job and wakes the background page', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { sent, send } = recorder();
    await startScan(store, send, 'acc1', 1_000);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running' });
    expect(sent).toEqual([{ kind: 'app-wake-engine' }]);
  });

  it("the Scan card's button does what its view says", async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { sent, send } = recorder();
    await scanButton({ action: 'start', target: 'library-scan' }, store, send, 'acc1', 1_000);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running' });
    await scanButton({ action: 'pause', target: 'library-scan' }, store, send, 'acc1', 2_000);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'paused' });
    await scanButton({ action: 'resume', target: 'library-scan' }, store, send, 'acc1', 3_000);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running' });
    await scanButton({ action: 'restart', target: 'analysis' }, store, send, 'acc1', 4_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'running' });
    expect(sent).toHaveLength(3); // start, resume and the analysis wake the background page; pausing doesn't
  });

  it("the trash queue's own check for new photos starts only over a finished scan, or none; never over one running, paused or failed", async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    expect(await checkForNewPhotosForQueue(store, 'acc1', 1_000)).toBe(true);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running', startedAtMs: 1_000 });
    // Running: it is already the check.
    expect(await checkForNewPhotosForQueue(store, 'acc1', 2_000)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running', startedAtMs: 1_000 });
    // Paused by the user: it stays paused.
    await pause(store, 'library-scan', 'acc1', 3_000);
    expect(await checkForNewPhotosForQueue(store, 'acc1', 4_000)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'paused' });
    // Failed (needs an update): not started again and again.
    await resume(store, send, 'library-scan', 'acc1', 5_000);
    await store.update(scanOf('acc1'), (job) => (job ? endJob(job, 'failed', 'Update Photo Cleaner', 6_000) : null));
    expect(await checkForNewPhotosForQueue(store, 'acc1', 7_000)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'failed' });
    // Finished: a fresh check.
    await startScan(store, send, 'acc1', 8_000);
    await store.update(scanOf('acc1'), (job) => (job ? endJob(job, 'completed', null, 9_000) : null));
    expect(await checkForNewPhotosForQueue(store, 'acc1', 10_000)).toBe(true);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running', startedAtMs: 10_000 });
  });

  it('keeps each account separate', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    await startScan(store, send, 'acc1', 1_000);
    await startScan(store, send, 'acc2', 1_000);
    await pause(store, 'library-scan', 'acc1', 2_000);
    expect((await store.get(scanOf('acc1')))?.status).toBe('paused');
    expect((await store.get(scanOf('acc2')))?.status).toBe('running');
  });

  it('a pause wins over progress the background page saves after it', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    await startScan(store, send, 'acc1', 1_000);
    await pause(store, 'library-scan', 'acc1', 2_000);
    await store.update(scanOf('acc1'), (job) => (job ? reportProgress(job, { ...NO_PROGRESS, libraryEntries: 500 }, 3_000) : null));
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'paused', progress: { libraryEntries: 0 } });
  });

  it('resuming continues and wakes the background page', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { sent, send } = recorder();
    await startScan(store, send, 'acc1', 1_000);
    await pause(store, 'library-scan', 'acc1', 2_000);
    await resume(store, send, 'library-scan', 'acc1', 3_000);
    expect((await store.get(scanOf('acc1')))?.status).toBe('running');
    expect(sent).toHaveLength(2);
  });

  it('Google Photos open again carries on the jobs that waited for it, for that account only', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    for (const account of ['acc1', 'acc2']) {
      await startScan(store, send, account, 1_000);
      await store.update(jobId('library-scan', account), (j) => (j ? endJob(j, 'paused', 'Google Photos was closed.', 2_000, true) : null));
    }
    expect(await resumeWaitingForPhotos(store, 'acc1', 3_000)).toBe(true);
    expect((await store.get(jobId('library-scan', 'acc1')))!.status).toBe('running');
    expect((await store.get(jobId('library-scan', 'acc2')))!.status).toBe('paused');
    expect(await resumeWaitingForPhotos(store, 'acc1', 4_000)).toBe(false); // nothing left waiting
  });

  it('pausing or resuming an account without a scan saves nothing', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    expect(await pause(store, 'library-scan', 'acc1', 1_000)).toBeNull();
    expect(await resume(store, send, 'library-scan', 'acc1', 1_000)).toBeNull();
    expect(await store.all()).toEqual([]);
  });
});

describe("Photo Cleaner's own check for new photos as it opens (2026-12-10)", () => {
  const HOUR = 3_600_000;
  /** A finished scan of acc1 whose albums were read in full at [readAtMs]. */
  async function finishedScan(store: IndexedDbJobStore, readAtMs: number, finishedAtMs = readAtMs + 60_000) {
    await store.update(scanOf('acc1'), () => endJob(reportProgress(startScanJob('acc1', readAtMs), { ...NO_PROGRESS, albumsReadAtMs: readAtMs }, readAtMs), 'completed', null, finishedAtMs));
  }

  it('starts once the albums were read in full 18 hours ago, as a check that reads every album', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    await finishedScan(store, 1_000);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 1_000 + 18 * HOUR - 1)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'finished' });
    expect(CHECK_ON_OPEN_AFTER_MS).toBe(18 * HOUR);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 1_000 + 18 * HOUR)).toBe(true);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running', startedAtMs: 1_000 + 18 * HOUR, automatic: true });
    // Running: it is the check; asked again a few seconds later, nothing more starts.
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 1_000 + 18 * HOUR + 5_000)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ startedAtMs: 1_000 + 18 * HOUR });
  });

  it('goes by when the albums were read in full, not when the scan finished (a quick refresh carries old albums over)', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    await finishedScan(store, 1_000, 1_000 + 10 * HOUR);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 1_000 + 18 * HOUR)).toBe(true);
  });

  it('starts when the albums seem read in the future: the clock moved back, so their age is unknown', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    await finishedScan(store, 50 * HOUR);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 10 * HOUR)).toBe(true);
  });

  it('never starts the first scan, nor over one running, paused or failed', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    const late = 100 * HOUR;
    expect(await checkForNewPhotosOnOpen(store, 'acc1', late)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toBeNull();
    await startScan(store, send, 'acc1', 1_000);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', late)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running', startedAtMs: 1_000 });
    await pause(store, 'library-scan', 'acc1', 2_000);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', late)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'paused' });
    await resume(store, send, 'library-scan', 'acc1', 2_500);
    await store.update(scanOf('acc1'), (job) => (job ? endJob(job, 'failed', 'Update Photo Cleaner', 3_000) : null));
    expect(await checkForNewPhotosOnOpen(store, 'acc1', late)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'failed' });
  });

  it('waits while an analysis runs', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    await finishedScan(store, 1_000);
    await startAnalysis(store, send, 'acc1', 2_000);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 20 * HOUR)).toBe(false);
  });

  it('waits while the user has paused the analysis: step 1 must not move by itself while step 2 sits paused (2026-12-23)', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    await finishedScan(store, 1_000);
    await startAnalysis(store, send, 'acc1', 2_000);
    await pause(store, 'analysis', 'acc1', 3_000);
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 20 * HOUR)).toBe(false);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'finished' });
    // Resumed and finished, the check is due again.
    await resume(store, send, 'analysis', 'acc1', 4_000);
    await store.update(jobId('analysis', 'acc1'), (job) => (job ? endJob(job, 'completed', null, 5_000) : null));
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 20 * HOUR)).toBe(true);
  });

  it('does not wait for an analysis paused only for want of Google Photos: that is not the user\'s pause', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    await finishedScan(store, 1_000);
    await startAnalysis(store, send, 'acc1', 2_000);
    await store.update(jobId('analysis', 'acc1'), (job) => (job ? endJob(job, 'paused', 'Open Google Photos', 3_000, true) : null));
    expect(await checkForNewPhotosOnOpen(store, 'acc1', 20 * HOUR)).toBe(true);
  });

  it('the analysis follows a scan the user started, however many photos are new', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const scan = endJob(startScanJob('acc1', 1_000), 'completed', null, 2_000);
    await analyseAfterScan(store, scan, async () => 5_000, async () => 300, 3_000);
    const analysis = await store.get(jobId('analysis', 'acc1'));
    expect(analysis).toMatchObject({ status: 'running', startedAtMs: 3_000 });
    expect(analysis).not.toHaveProperty('automatic');
  });

  it('after the automatic check, the analysis follows by itself, at full speed, only for at most the limit of new photos', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    // The user's own choice is gentle; it stays theirs.
    await startAnalysis(store, send, 'acc1', 500);
    await store.update(jobId('analysis', 'acc1'), (job) => (job ? endJob(job, 'completed', null, 600) : null));
    const scan = endJob(startAutomaticScanJob('acc1', 1_000), 'completed', null, 2_000);
    await analyseAfterScan(store, scan, async () => 301, async () => 300, 3_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'finished', startedAtMs: 500 });
    await analyseAfterScan(store, scan, async () => 300, async () => 300, 4_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'running', startedAtMs: 4_000, automatic: true, fullSpeed: false });
    // The next analysis the user starts is theirs again.
    await startAnalysis(store, send, 'acc1', 5_000);
    expect(await store.get(jobId('analysis', 'acc1'))).not.toHaveProperty('automatic');
  });

  it('a limit of 0 never analyses by itself, though nothing new leaves nothing to do anyway', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const scan = endJob(startAutomaticScanJob('acc1', 1_000), 'completed', null, 2_000);
    await analyseAfterScan(store, scan, async () => 1, async () => 0, 3_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toBeNull();
    await analyseAfterScan(store, scan, async () => 0, async () => 0, 3_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'running' });
  });

  it('after the automatic check, an analysis the user paused stays paused; one waiting for Google Photos starts again', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    const scan = endJob(startAutomaticScanJob('acc1', 1_000), 'completed', null, 2_000);
    await startAnalysis(store, send, 'acc1', 500);
    await pause(store, 'analysis', 'acc1', 600);
    const counted: string[] = [];
    await analyseAfterScan(store, scan, async () => { counted.push('left'); return 1; }, async () => 300, 3_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'paused', startedAtMs: 500 });
    expect(counted).toEqual([]);
    await store.update(jobId('analysis', 'acc1'), (job) => (job ? { ...job, resumeWhenPhotosOpen: true } : null));
    await analyseAfterScan(store, scan, async () => 1, async () => 300, 4_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'running', startedAtMs: 4_000, automatic: true });
  });
});

describe('analysis actions', () => {
  it('stage 1 saves full speed without starting analysis, and stage 2 keeps the choice', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { sent, send } = recorder();
    await startScan(store, send, 'acc1', 1_000);
    await setAnalysisFullSpeed(store, 'acc1', true, 2_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'paused', fullSpeed: true });
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running' });
    expect(await store.get(jobId('analysis', 'acc2'))).toBeNull();
    expect(sent).toEqual([{ kind: 'app-wake-engine' }]);

    await startAnalysis(store, send, 'acc1', 3_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'running', fullSpeed: true });
    await setAnalysisFullSpeed(store, 'acc1', false, 4_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ status: 'running', fullSpeed: false });
  });

  it('starting the analysis wakes the background page; full speed is remembered on the job', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { sent, send } = recorder();
    await startAnalysis(store, send, 'acc1', 1_000);
    await setAnalysisFullSpeed(store, 'acc1', true, 2_000);
    expect(await store.get(jobId('analysis', 'acc1'))).toMatchObject({ kind: 'analysis', status: 'running', fullSpeed: true });
    expect(sent).toEqual([{ kind: 'app-wake-engine' }]);
  });

  it('pausing the analysis leaves the scan alone', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    await startScan(store, send, 'acc1', 1_000);
    await startAnalysis(store, send, 'acc1', 1_000);
    await pause(store, 'analysis', 'acc1', 2_000);
    expect((await store.get(jobId('analysis', 'acc1')))?.status).toBe('paused');
    expect((await store.get(jobId('library-scan', 'acc1')))?.status).toBe('running');
  });
});

describe('when the background page fails', () => {
  it("Restart keeps the problem, marks the job in hand again, and asks for a new background page", async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { sent, send } = recorder();
    const saved: ProblemEntry[] = [];
    keepProblems({ add: async (entry) => void saved.push(entry) }, '1.0.0');
    await startScan(store, send, 'acc1', 1_000);
    await scanButton({ action: 'restart-engine', target: 'library-scan' }, store, send, 'acc1', 200_000);
    await problemsSaved();
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'running', aliveAtMs: 200_000 });
    expect(sent).toEqual([{ kind: 'app-wake-engine' }, { kind: 'app-restart-engine' }]);
    expect(saved).toMatchObject([{ where: 'scan: background page not responding', kind: 'UNEXPECTED', message: 'No sign of life for over 90 s; restarted by the user', atMs: 200_000 }]);
  });

  it('a page that could not start pauses only the running jobs, saying why', async () => {
    const store = new IndexedDbJobStore(new IDBFactory());
    const { send } = recorder();
    await startScan(store, send, 'acc1', 1_000);
    await startScan(store, send, 'acc2', 1_000);
    await pause(store, 'library-scan', 'acc2', 1_500);
    expect(await pauseRunningJobs(store, ENGINE_FAILED_TEXT, 2_000)).toBe(1);
    expect(await store.get(scanOf('acc1'))).toMatchObject({ status: 'paused', resumeWhenPhotosOpen: false, progress: { notice: ENGINE_FAILED_TEXT } });
    expect(await store.get(scanOf('acc2'))).toMatchObject({ status: 'paused', progress: { notice: null } });
  });
});