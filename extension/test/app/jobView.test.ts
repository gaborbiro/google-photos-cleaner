import { describe, expect, it } from 'vitest';
import { ALLOW_ACCESS_LABEL, NO_SITE_ACCESS, NO_SITE_ACCESS_TEXT, NO_SITE_ACCESS_WAITING_TEXT } from '../../src/app/shared/siteAccess';
import { SourceError, waitingForPhotosText } from '../../src/app/scan/source';
import { NO_ANALYSIS } from '../../src/app/ai/analysis';
import { noGraphicsText } from '../../src/app/ai/graphics';
import { endJob, markAlive, NO_PROGRESS, NOT_RESPONDING_TEXT, pauseJob, reportProgress, setFullSpeed, startAnalysisJob, startScanJob } from '../../src/app/shared/job';
import type { ReportView } from '../../src/app/scan/report';
import {
  accountLabel, addressAccount, ANALYSIS_FOLLOWS_SCAN_MS, backgroundBusy, checkedText, copyButtonText, copyReportText, diagnosticsCopyText, documentTitle, erasedAddress, erasedNotice, erasedSearch, launchButton,
  protectionText, protectionToggled, protectionView, REFRESH_EVERY_PHOTOS, reviewAccount, reviewPageView, scanCardView, scanTabControl, scanTabTitle, scanView, START_NOW_HINT, DUPLICATES_COMING_HINT, CLUTTER_HINT, surfaceView, versionLabel, versionLine,
} from '../../src/app/shared/jobView';
import { accountAnswer, checkPhotosOpened, markScanning, requestedReviewTab, reviewUrl } from '../../src/app/shared/messages';
import { ALL_PROTECTED } from '../../src/app/shared/preferences';

const NOW = new Date(2026, 9, 14, 21, 40).getTime();

describe('one Scan in two stages', () => {
  // Running, with the background page saying it still has them in hand (see the not-responding test).
  const reading = markAlive(reportProgress(
    startScanJob('acc1', 0),
    // A full read that started 10 minutes before it finished, which dates its album contents.
    { ...NO_PROGRESS, phase: 'LIBRARY', libraryEntries: 12_500, albumsListed: 0, libraryReachedMs: new Date(2021, 4, 3).getTime(), albumsReadAtMs: NOW - 10 * 60_000 },
    1_000,
  ), NOW);
  const scanned = endJob(reading, 'completed', null, NOW);
  const analysing = markAlive(reportProgress(
    startAnalysisJob('acc1', 0, null, NO_ANALYSIS),
    { ...NO_ANALYSIS, stage: 'analysing', photos: 17_202, analysed: 4_300, newPhotos: 17_202, newAnalysed: 4_300, photosPerSecond: 5.7, etaSeconds: 2_265, detail: 140 },
    1,
  ), NOW);

  it('offers to scan when nothing has run yet', () => {
    expect(scanView(null, null, NOW, 'tab')).toMatchObject({ title: 'Not scanned yet', action: 'start', actionLabel: 'Scan library', target: 'library-scan', lines: [], stage: null, fullSpeed: null });
  });

  it('shows both steps before starting, with the speed choice in analysis only', () => {
    const [library, analysis] = scanView(null, null, NOW, 'tab').steps;
    expect(library).toMatchObject({ number: 1, title: 'Read your library', state: 'pending', statusText: 'Not started', protectionKnown: false, fullSpeed: null });
    expect(analysis).toMatchObject({ number: 2, title: 'Find duplicates and clutter', state: 'pending', statusText: 'Not started', fullSpeed: false, waiting: 'Starts automatically after step 1.' });
  });

  it('keeps library counts and protection in step 1 while step 2 analyses', () => {
    const [library, analysis] = scanView(scanned, analysing, NOW, 'tab').steps;
    expect(library).toMatchObject({ state: 'complete', statusText: 'Complete', protectionKnown: true, percent: null, fullSpeed: null, timesText: 'Checked today 21:40' });
    expect(library.lines).toEqual([]); // The final counts are supplied by the protection report.
    expect(analysis).toMatchObject({ state: 'running', statusText: 'In progress', percent: null, animating: true, hints: [START_NOW_HINT, CLUTTER_HINT], fullSpeed: false, protectionKnown: false });
    expect(library.detailText).toBe('Detail 140'); // Shown beside the protection details' scan times.
    expect(analysis.detailText).toBeNull();
    expect(analysis.lines[0]).toBe('4,300 photos checked · 24% · 5.7 photos a second'); // one line (2026-12-27)
  });

  it('does not present a previous analysis or protection report as the new scan completing', () => {
    const previous = endJob(setFullSpeed(analysing, true, NOW), 'completed', null, NOW);
    const [library, analysis] = scanView(reading, previous, NOW, 'tab').steps;
    expect(library).toMatchObject({ state: 'running', protectionKnown: false, indeterminate: true });
    expect(analysis).toMatchObject({ state: 'pending', statusText: 'Up next', fullSpeed: true, percent: null });
    expect(analysis.lines).toEqual([]);
    expect(library.detailText).toBe('Detail 140');
  });

  // Changed on 2026-12-12 at the owner's wish: an old library was flagged "Needs a refresh" with a warning. The tabs show
  // it as it was, and the trash queue checks for new photos by itself, so there is nothing for the user to do.
  it('keeps analysis detail after completion, and an old library is complete, without a warning', () => {
    const done = endJob(analysing, 'completed', null, NOW);
    const [library, analysis] = scanView(scanned, done, NOW + 2 * 86_400_000, 'tab').steps;
    expect(library).toMatchObject({ state: 'complete', statusText: 'Complete', protectionKnown: true, notice: null, noticeAction: null, timesText: 'Checked 2 days ago' });
    expect(analysis).toMatchObject({ state: 'complete', statusText: 'Complete', fullSpeed: false });
    expect(library.detailText).toBe('Detail 140');
    expect(analysis.notice).toBeNull();
  });

  it.each(['paused', 'failed'] as const)('shows which step is %s without changing the other step', (state) => {
    const libraryStopped = scanView(endJob(reading, state, 'Library problem.', NOW), analysing, NOW, 'tab').steps;
    expect(libraryStopped[0]).toMatchObject({ state, notice: 'Library problem.' });
    expect(libraryStopped[1]).toMatchObject({ state: 'pending', notice: null });
    const analysisStopped = scanView(scanned, endJob(analysing, state, 'Analysis problem.', NOW), NOW, 'tab').steps;
    expect(analysisStopped[0]).toMatchObject({ state: 'complete', notice: null });
    expect(analysisStopped[1]).toMatchObject({ state, notice: 'Analysis problem.' });
  });

  it('stage 1 reads the photo list: counts, how far back it has got, a bar without a measure', () => {
    const view = scanView(reading, null, NOW, 'tab');
    expect(view).toMatchObject({ title: 'Scanning', stage: 'Stage 1 of 2 · Reading your photo list', action: 'pause', target: 'library-scan', indeterminate: true, percent: null, fullSpeed: false });
    expect(view.lines[0]).toBe('Library: 12,500 entries, reached photos from 3 May 2021');
  });

  it('full speed stays visible and keeps its choice across both stages and pauses', () => {
    const fullSpeed = setFullSpeed(analysing, true, NOW);
    const previous = endJob(fullSpeed, 'completed', null, NOW);
    expect(scanView(reading, previous, NOW, 'tab').fullSpeed).toBe(true);
    expect(scanView(pauseJob(reading, NOW), fullSpeed, NOW, 'tab').fullSpeed).toBe(true);
    expect(scanView(scanned, null, NOW, 'tab').fullSpeed).toBe(false);
    for (const stage of ['model', 'speed-check', 'analysing'] as const) {
      const job = reportProgress(fullSpeed, { ...fullSpeed.progress, stage }, NOW);
      expect(scanView(scanned, job, NOW, 'tab').fullSpeed).toBe(true);
      expect(scanView(scanned, pauseJob(job, NOW), NOW, 'tab').fullSpeed).toBe(true);
    }
  });

  it("Photo Cleaner's own check on opening and the analysis after it show the user's Full speed choice, gentle or not (2026-12-14)", () => {
    const automaticReading = { ...reading, automatic: true };
    for (const chosen of [false, true]) {
      const previous = endJob(setFullSpeed(analysing, chosen, NOW), 'completed', null, NOW);
      expect(scanView(automaticReading, previous, NOW, 'tab').fullSpeed).toBe(chosen);
      expect(scanView(automaticReading, previous, NOW, 'tab').steps[1].fullSpeed).toBe(chosen);
      expect(scanView(pauseJob(automaticReading, NOW), previous, NOW, 'tab').fullSpeed).toBe(chosen);
      const automaticAnalysis = { ...setFullSpeed(analysing, chosen, NOW), automatic: true };
      const automaticScanned = endJob(automaticReading, 'completed', null, NOW);
      expect(scanView(automaticScanned, automaticAnalysis, NOW, 'tab').fullSpeed).toBe(chosen);
      expect(scanView(automaticScanned, automaticAnalysis, NOW, 'tab').steps[1].fullSpeed).toBe(chosen);
      expect(scanView(automaticScanned, pauseJob(automaticAnalysis, NOW), NOW, 'tab').fullSpeed).toBe(chosen);
      expect(scanView(automaticScanned, endJob(automaticAnalysis, 'completed', null, NOW), NOW, 'tab').steps[1].fullSpeed).toBe(chosen);
    }
  });

  it("Google's details behind a stop go to step 1's protection details and its copied report, for a support request", () => {
    expect(scanView(scanned, analysing, NOW, 'tab').steps[0].supportLines).toEqual([]);
    const problem = { where: 'analysis: preview', kind: 'PROTOCOL' as const, message: 'Preview response is not an image', rpcCode: 3, httpStatus: 400 };
    const stopped = endJob(reportProgress(analysing, { ...analysing.progress, googleProblem: problem }, 1), 'paused', 'Not understood.', NOW);
    const [library, analysis] = scanView(scanned, stopped, NOW, 'tab').steps;
    const line = 'For support: analysis: preview · PROTOCOL · Preview response is not an image · code 3 · HTTP 400';
    expect(library.supportLines).toEqual([line]);
    expect(analysis.supportLines).toEqual([]);
    expect(copyReportText({ copyText: 'Protection coverage complete' } as ReportView, library, '1.2.3')).toBe(`Protection coverage complete\nPhoto Cleaner 1.2.3\n${line}`);
    // Saved before the details existed: nothing to show.
    const { googleProblem: _, ...older } = stopped.progress;
    expect(scanView(scanned, { ...stopped, progress: older }, NOW, 'tab').steps[0].supportLines).toEqual([]);
    expect(copyReportText({ copyText: 'Report' } as ReportView, scanView(scanned, analysing, NOW, 'tab').steps[0], '1.2.3')).toBe('Report\nPhoto Cleaner 1.2.3');
  });

  it('the protection details and their copied report say which version ran', () => {
    expect(versionLine('0.4.14')).toBe('Photo Cleaner 0.4.14');
  });

  it('a step that stopped because something went wrong offers Copy diagnostics; one stopped early shows its support line itself', () => {
    const problem = { where: 'scan: album list', kind: 'PROTOCOL' as const, message: 'Album has 10 fields, expected 9 or 12', rpcCode: null, httpStatus: null };
    const failedEarly = endJob(reportProgress(reading, { ...reading.progress, phase: 'ALBUM_LIST', googleProblem: problem }, 1_000), 'failed', 'Not understood.', 2_000);
    const [library, analysis] = scanView(failedEarly, null, NOW, 'tab').steps;
    expect(library).toMatchObject({ state: 'failed', diagnostics: true, protectionKnown: false, problemLines: ['For support: scan: album list · PROTOCOL · Album has 10 fields, expected 9 or 12'] });
    expect(analysis).toMatchObject({ diagnostics: false, problemLines: [] });
    // Paused by a problem (repeated network failures, a refusal): also offered.
    expect(scanView(endJob(reading, 'paused', 'Repeated network problems.', 2_000), null, NOW, 'tab').steps[0]).toMatchObject({ diagnostics: true, problemLines: [] });
    // Not for the user's own pause, a pause that only waits for Google Photos, a running or a finished step.
    expect(scanView(pauseJob(reading, 2_000), null, NOW, 'tab').steps[0].diagnostics).toBe(false);
    expect(scanView(endJob(reading, 'paused', 'Google Photos was closed.', 2_000, true), null, NOW, 'tab').steps[0].diagnostics).toBe(false);
    expect(scanView(reading, null, NOW, 'tab').steps[0].diagnostics).toBe(false);
    expect(scanView(scanned, analysing, NOW, 'tab').steps.map((s) => s.diagnostics)).toEqual([false, false]);
    // Stage 2 stopped: offered there; its support line stays in step 1's protection details.
    const analysisStopped = endJob(reportProgress(analysing, { ...analysing.progress, googleProblem: { ...problem, where: 'analysis: preview' } }, 1), 'paused', 'Not understood.', NOW);
    const steps = scanView(scanned, analysisStopped, NOW, 'tab').steps;
    expect(steps.map((s) => s.diagnostics)).toEqual([false, true]);
    expect(steps.map((s) => s.problemLines)).toEqual([[], []]);
  });

  it('a running stage whose background page shows no sign of life for 90 s is not responding, and offers Restart', () => {
    const lastSign = NOW - 60_000;
    const quiet = markAlive(reportProgress(startScanJob('acc1', 0), { ...NO_PROGRESS, phase: 'ALBUM_LIST' }, 1_000), lastSign);
    // Under 90 s, also through a long wait: the page stamps the job while it waits.
    expect(scanView(quiet, null, lastSign + 90_000, 'tab')).toMatchObject({ title: 'Scanning', action: 'pause', indeterminate: true });
    const view = scanView(quiet, null, lastSign + 90_001, 'tab');
    expect(view).toMatchObject({ title: 'Scan not responding', tone: 'negative', action: 'restart-engine', actionLabel: 'Restart', target: 'library-scan', indeterminate: false, notice: NOT_RESPONDING_TEXT, tabStatus: 'needed' });
    expect(view.steps[0]).toMatchObject({ state: 'stalled', statusText: 'Not responding', indeterminate: false, notice: NOT_RESPONDING_TEXT, diagnostics: true });
    // Progress is a sign of life too (and a job saved before the stamps existed has only that).
    expect(scanView(reportProgress(quiet, quiet.progress, lastSign + 80_000), null, lastSign + 120_000, 'tab').title).toBe('Scanning');
    expect(scanView(reportProgress(startScanJob('acc1', 0), NO_PROGRESS, lastSign), null, lastSign + 100_000, 'tab').title).toBe('Scan not responding');
    // Only a running stage can be not responding.
    expect(scanView(pauseJob(quiet, lastSign), null, NOW + 1_000_000, 'tab').title).toBe('Scan paused');
    // Stage 2 the same way.
    const quietAnalysis = markAlive(analysing, lastSign);
    const later = scanView(scanned, quietAnalysis, lastSign + 91_000, 'tab');
    expect(later).toMatchObject({ title: 'Scan not responding', action: 'restart-engine', target: 'analysis', notice: NOT_RESPONDING_TEXT });
    expect(later.steps.map((s) => [s.state, s.diagnostics])).toEqual([['complete', false], ['stalled', true]]);
    expect(later.steps[1].notice).toBe(NOT_RESPONDING_TEXT);
  });

  it('with the photo list over a day old and the analysis not running, the next step is a fresh read, which the analysis then follows', () => {
    const dayLater = NOW + 25 * 60 * 60 * 1000;
    const paused = endJob(analysing, 'paused', 'Google may have changed something.', NOW);
    const view = scanView(scanned, paused, dayLater, 'tab');
    expect(view).toMatchObject({ title: 'Scan paused', tone: 'caution', action: 'restart', actionLabel: 'Check for new photos', target: 'library-scan', tabStatus: 'out of date' });
    expect(view.steps[0]).toMatchObject({
      state: 'stale',
      notice: 'Out of date, so nothing can be trashed yet: your albums were last read in full more than a day ago. The “Check for new photos” button reads your photos and every album again; the analysis then carries on where it was.',
    });
    expect(view.steps[1]).toMatchObject({ state: 'paused', notice: 'Google may have changed something.' });
    // The same when it stopped, or never started.
    expect(scanView(scanned, endJob(analysing, 'failed', 'Broken.', NOW), dayLater, 'tab')).toMatchObject({ actionLabel: 'Check for new photos', target: 'library-scan' });
    expect(scanView(scanned, null, dayLater, 'tab')).toMatchObject({ title: 'Photos not analysed yet', actionLabel: 'Check for new photos', target: 'library-scan' });
    // Within the day, the analysis is resumed as before; while it runs, it can be paused.
    expect(scanView(scanned, paused, NOW + 60_000, 'tab')).toMatchObject({ action: 'resume', target: 'analysis' });
    expect(scanView(scanned, markAlive(analysing, dayLater), dayLater, 'tab')).toMatchObject({ action: 'pause', target: 'analysis' });
    // A finished analysis says nothing (changed on 2026-12-12: the trash queue checks for new photos by itself).
    expect(scanView(scanned, endJob(analysing, 'completed', null, NOW), dayLater, 'tab').steps[0].notice).toBeNull();
  });

  it('a paused or stopped stage 1 is resumed or started again', () => {
    expect(scanView(endJob(reading, 'paused', 'The session ended.', 2_000), null, NOW, 'tab')).toMatchObject({ title: 'Scan paused', action: 'resume', actionLabel: 'Resume', target: 'library-scan', notice: 'The session ended.', indeterminate: false });
    expect(scanView(pauseJob(reading, 2_000), null, NOW, 'tab').action).toBe('resume');
    expect(scanView(endJob(reading, 'failed', 'Not understood.', 2_000), null, NOW, 'tab')).toMatchObject({ title: 'Scan stopped', actionLabel: 'Start a new scan', target: 'library-scan' });
  });

  it('offers to open Google Photos when either stage is waiting for it', () => {
    const waitingForPhotos = 'Google Photos was closed. Open photos.google.com, signed in to this account; the scan continues by itself.';
    expect(scanView(endJob(reading, 'paused', waitingForPhotos, 2_000, true), null, NOW, 'tab'))
      .toMatchObject({ title: 'Scan paused', action: 'open-photos', actionLabel: 'Open Google Photos', target: 'library-scan', notice: waitingForPhotos });
    expect(scanView(scanned, endJob(analysing, 'paused', waitingForPhotos, 2_000, true), NOW, 'tab'))
      .toMatchObject({ title: 'Scan paused', action: 'open-photos', actionLabel: 'Open Google Photos', target: 'analysis', notice: waitingForPhotos });
    expect(scanView(endJob(reading, 'paused', waitingForPhotos, 2_000, true), null, NOW, 'tab').steps[0].noticeAction)
      .toEqual({ action: 'open-photos', actionLabel: 'Open Google Photos', target: 'library-scan' });
    expect(scanView(scanned, endJob(analysing, 'paused', waitingForPhotos, 2_000, true), NOW, 'tab').steps[1].noticeAction)
      .toEqual({ action: 'open-photos', actionLabel: 'Open Google Photos', target: 'analysis' });
  });

  it('offers to allow access, not to open Google Photos, when either stage waits for access to photos.google.com', () => {
    const waiting = waitingForPhotosText(new SourceError(NO_SITE_ACCESS.kind, NO_SITE_ACCESS.message));
    expect(waiting).toBe(NO_SITE_ACCESS_WAITING_TEXT);
    expect(scanView(endJob(reading, 'paused', waiting, 2_000, true), null, NOW, 'tab'))
      .toMatchObject({ title: 'Scan paused', action: 'allow-access', actionLabel: ALLOW_ACCESS_LABEL, target: 'library-scan', notice: waiting });
    expect(scanView(scanned, endJob(analysing, 'paused', waiting, 2_000, true), NOW, 'tab').steps[1].noticeAction)
      .toEqual({ action: 'allow-access', actionLabel: ALLOW_ACCESS_LABEL, target: 'analysis' });
  });

  it('says "1 entry", not "1 entries"', () => {
    const view = scanView(reportProgress(startScanJob('acc1', 0), { ...NO_PROGRESS, favouriteEntries: 1, archiveEntries: 2 }, 1_000), null, NOW, 'tab');
    expect(view.lines[1]).toBe('Favourite photos: 1 entry');
    expect(view.lines[2]).toBe('Archived photos: 2 entries');
  });

  it('counts Google’s screenshots while reading; a scan saved before they were read has no such line', () => {
    const view = scanView(reportProgress(startScanJob('acc1', 0), { ...NO_PROGRESS, googleScreenshotEntries: 942 }, 1_000), null, NOW, 'tab');
    expect(view.lines[3]).toBe('Google’s screenshots: 942 entries');
    expect(view.lines[4]).toMatch(/^Albums:/);
    const { googleScreenshotEntries: _, ...older } = NO_PROGRESS;
    const before = scanView(reportProgress(startScanJob('acc1', 0), older, 1_000), null, NOW, 'tab');
    expect(before.lines.some((l) => l.includes('screenshots'))).toBe(false);
  });

  it('stage 2 analyses the new photos: the bar fills for the model download, then for the photos', () => {
    const downloading = scanView(scanned, reportProgress(analysing, { ...NO_ANALYSIS, stage: 'model', modelPercent: 42, photos: 17_202 }, 1), NOW, 'tab');
    expect(downloading).toMatchObject({ title: 'Scanning', stage: 'Stage 2 of 2 · Getting the AI model ready', percent: 42, indeterminate: false, target: 'analysis' });
    expect(downloading.lines[0]).toBe('Downloading the AI model (once): 42% of about 320 MB');
    // Until the Duplicates tab has appeared, the hint says it is coming; "start reviewing now" only once it is there.
    expect(scanView(scanned, analysing, NOW, 'tab', { duplicates: false, clutter: false }).hints).toEqual([DUPLICATES_COMING_HINT]);
    expect(scanView(scanned, analysing, NOW, 'tab', { duplicates: true, clutter: false }).hints).toEqual([START_NOW_HINT]); // no word of Clutter before its tab is there
    expect(scanView(scanned, analysing, NOW, 'tab', { duplicates: false, clutter: true }).hints).toEqual([DUPLICATES_COMING_HINT, CLUTTER_HINT]);
    const view = scanView(scanned, analysing, NOW, 'tab');
    expect(view).toMatchObject({ title: 'Scanning', stage: 'Stage 2 of 2 · Analysing photos', percent: null, animating: true, hints: [START_NOW_HINT, CLUTTER_HINT], action: 'pause', target: 'analysis', fullSpeed: false, indeterminate: false });
    // No total and no time left: going newest first, either would read as nearly done (2026-12-27).
    expect(view.lines).toEqual(['4,300 photos checked · 24% · 5.7 photos a second']);
    expect(view.steps[0].detailText).toBe('Detail 140');
  });

  it('with the model’s files already on this computer, says nothing of a download: the bar moves without a measure', () => {
    const readying = reportProgress(analysing, { ...NO_ANALYSIS, stage: 'model', modelPercent: null, photos: 17_202 }, 1);
    const view = scanView(scanned, readying, NOW, 'tab');
    expect(view).toMatchObject({ title: 'Scanning', stage: 'Stage 2 of 2 · Getting the AI model ready', percent: null, indeterminate: true });
    expect(view.lines[0]).toBe('Getting the AI model ready on the graphics card (about 10–20 s)…');
    expect(view.lines.join(' ')).not.toContain('Download');
    expect(view.steps[1]).toMatchObject({ percent: null, indeterminate: true, phase: 'Getting the AI model ready' });
    // Paused while getting it ready: the bar stands still.
    expect(scanView(scanned, endJob(readying, 'paused', 'Paused.', 2), NOW, 'tab')).toMatchObject({ title: 'Scan paused', indeterminate: false });
  });

  it('shows where each photo’s time goes in the review tab only', () => {
    const timed = reportProgress(analysing, { ...analysing.progress, perPhotoMs: { ai: 120.4, preview: 30.6, save: 5, pace: 40, other: 2 } }, 1);
    const perPhoto = 'Per photo (ms): AI 120 · preview 31 · save 5 · gentle 40 · other 2';
    // Behind the speed icon, not among the lines.
    expect(scanView(scanned, timed, NOW, 'tab').steps[1]).toMatchObject({ perPhotoText: perPhoto, lines: ['4,300 photos checked · 24% · 5.7 photos a second'] });
    expect(scanView(scanned, timed, NOW, 'popup').steps[1]).toMatchObject({ lines: ['4,300 photos checked · 24% · 5.7 photos a second'], animating: false, hints: [], perPhotoText: null }); // the popup has no room for the animation, the hint or the times
  });

  it('shows the AI\'s two steps on their own: they run side by side, so they don\'t add up to its time', () => {
    const timed = reportProgress(analysing, { ...analysing.progress, perPhotoMs: { ai: 281, fingerprint: 279.6, faces: 131.2, preview: 30.6, save: 5, pace: 0, other: 2 } }, 1);
    expect(scanView(scanned, timed, NOW, 'tab').steps[1].perPhotoText)
      .toBe('Per photo (ms): AI 281 (fingerprint 280 · faces 131, side by side) · preview 31 · save 5 · gentle 0 · other 2');
  });

  it('checking again counts only the new photos, not the whole library', () => {
    const again = reportProgress(analysing, { ...analysing.progress, analysed: 17_200, newPhotos: 3, newAnalysed: 1 }, 1);
    const view = scanView(scanned, again, NOW, 'tab');
    expect(view.percent).toBeNull();
    expect(view.lines[0]).toBe('1 photo checked · 33% · 5.7 photos a second');
  });

  it('a paused or stopped stage 2 is resumed or tried again', () => {
    const paused = scanView(scanned, pauseJob(analysing, 2), NOW, 'tab');
    expect(paused).toMatchObject({ title: 'Scan paused', action: 'resume', actionLabel: 'Resume', target: 'analysis', fullSpeed: false });
    expect(paused.steps[1].statusText).toBe('Paused');
    const resumed = scanView(scanned, analysing, NOW, 'tab');
    expect(resumed.actionLabel).toBe('Pause');
    expect(resumed.steps[1].statusText).toBe('In progress');
    expect(scanView(scanned, endJob(analysing, 'failed', 'Broken.', 2), NOW, 'tab')).toMatchObject({ title: 'Scan stopped', actionLabel: 'Try again', target: 'analysis' });
  });

  it('once both stages are done the scan is complete, and offers to check for new photos', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_202 }, 2), 'completed', null, NOW);
    expect(scanView(scanned, done, NOW + 3_600_000, 'tab')).toMatchObject({
      title: 'Scan complete', stage: null, percent: null, fullSpeed: null, notice: null,
      lines: ['17,202 photos · ready to review', 'Checked today 21:40'],
      action: 'restart', actionLabel: 'Check for new photos', target: 'library-scan',
    });
    const withFailures = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_200, failed: 2 }, 2), 'completed', null, NOW);
    expect(scanView(scanned, withFailures, NOW, 'tab').lines[0]).toBe('17,202 photos · 2 could not be read (tried again next time)');
  });

  it('the status dot: green when complete, amber when paused or out of date, red when stopped, none while scanning', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_202 }, 2), 'completed', null, NOW);
    expect(scanView(scanned, done, NOW, 'tab').tone).toBe('positive');
    expect(scanView(scanned, done, NOW + 2 * 86_400_000, 'tab').tone).toBe('positive');
    expect(scanView(scanned, pauseJob(analysing, 2), NOW + 2 * 86_400_000, 'tab').tone).toBe('caution');
    expect(scanView(endJob(reading, 'paused', null, 2_000), null, NOW, 'tab').tone).toBe('caution');
    expect(scanView(scanned, pauseJob(analysing, 2), NOW, 'tab').tone).toBe('caution');
    expect(scanView(endJob(reading, 'failed', 'Not understood.', 2_000), null, NOW, 'tab').tone).toBe('negative');
    expect(scanView(scanned, endJob(analysing, 'failed', 'Broken.', 2), NOW, 'tab').tone).toBe('negative');
    expect(scanView(reading, null, NOW, 'tab').tone).toBeNull();
    expect(scanView(scanned, analysing, NOW, 'tab').tone).toBeNull();
    expect(scanView(null, null, NOW, 'tab').tone).toBeNull();
  });

  // Changed on 2026-12-12 at the owner's wish: it said "Scan out of date" with a warning, and users waited on it for nothing.
  it('after a day the finished scan is still complete: it says when it was checked, and offers a check quietly', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_202 }, 2), 'completed', null, NOW);
    expect(scanView(scanned, done, NOW + 2 * 86_400_000, 'tab')).toMatchObject({
      title: 'Scan complete',
      lines: ['17,202 photos · ready to review', 'Checked 2 days ago'],
      notice: null,
      actionLabel: 'Check for new photos',
      tabStatus: 'done',
    });
    expect(scanView(scanned, done, NOW + 2 * 86_400_000, 'tab').steps[0].noticeAction).toBeNull();
  });

  it('a quick refresh finished now is out of date once the full read it carried albums from is more than a day old', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_202 }, 2), 'completed', null, NOW);
    const hour = 3_600_000;
    // Checked a minute ago; the albums it carried over unchanged were read in full 11 hours earlier.
    const refreshed = endJob(reportProgress(startScanJob('acc1', NOW - 60_000), { ...NO_PROGRESS, albumsReadAtMs: NOW - 11 * hour }, NOW - 30_000), 'completed', null, NOW);
    expect(scanView(refreshed, done, NOW, 'tab')).toMatchObject({ title: 'Scan complete', lines: ['17,202 photos · ready to review', 'Checked today 21:40'] });
    expect(scanView(refreshed, done, NOW + 13 * hour, 'tab').title).toBe('Scan complete');
    // A day after the full read, though checked only 13 hours ago, it no longer proves what is protected: with the
    // analysis stopped part way, the next step is a fresh read. (Finished, it is simply complete: see above.)
    const view = scanView(refreshed, pauseJob(analysing, 2), NOW + 13 * hour + 1, 'tab');
    expect(view).toMatchObject({ tabStatus: 'out of date', actionLabel: 'Check for new photos' });
    expect(view.steps[0]).toMatchObject({ state: 'stale', notice: expect.stringContaining('Out of date, so nothing can be trashed yet') });
    expect(scanView(refreshed, pauseJob(analysing, 2), NOW + 13 * hour, 'tab').tabStatus).toBe('paused');
    expect(launchButton({ account: 'acc1', groupsToReview: 3, atMs: NOW + 1, protection: ALL_PROTECTED }, refreshed, done, ALL_PROTECTED, NOW + 13 * hour + 1))
      .toEqual({ text: 'Review my photos', tab: null });
  });

  it('a scan saved before it recorded when its albums were read is dated from its start', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_202 }, 2), 'completed', null, NOW);
    const older = endJob(reportProgress(startScanJob('acc1', NOW - 60_000), NO_PROGRESS, NOW - 30_000), 'completed', null, NOW);
    // Seen where an old photo list still shows: the analysis stopped part way on it.
    const paused = pauseJob(analysing, 2);
    expect(scanView(older, paused, NOW + 86_400_000 - 60_000, 'tab').tabStatus).toBe('paused');
    expect(scanView(older, paused, NOW + 86_400_000 - 59_000, 'tab').tabStatus).toBe('out of date');
    expect(scanView(older, done, NOW + 86_400_000 - 59_000, 'tab').title).toBe('Scan complete');
  });

  it('a photo list read without an analysis yet offers to analyse', () => {
    expect(scanView(scanned, null, NOW, 'tab')).toMatchObject({ title: 'Photos not analysed yet', action: 'start', actionLabel: 'Analyse photos', target: 'analysis' });
  });

  it('protection details belong to the Scan once its photo list is read', () => {
    expect(scanView(null, null, NOW, 'tab').protectionKnown).toBe(false);
    expect(scanView(reading, null, NOW, 'tab').protectionKnown).toBe(false);
    expect(scanView(scanned, analysing, NOW, 'tab').protectionKnown).toBe(true);
    expect(scanView(scanned, null, NOW, 'tab').protectionKnown).toBe(true);
  });

  it('the Scan tab says where the step stands, as on the desktop', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_202 }, 2), 'completed', null, NOW);
    expect(scanTabTitle(scanView(null, null, NOW, 'tab'))).toBe('Scan (needed)');
    // Running or paused by the user: a pause or play button on the tab says it, not words.
    expect(scanTabTitle(scanView(reading, null, NOW, 'tab'))).toBe('Scan');
    expect(scanTabControl(scanView(reading, null, NOW, 'tab'))).toMatchObject({ action: 'pause', label: 'Pause scanning' });
    expect(scanTabTitle(scanView(pauseJob(reading, 2_000), null, NOW, 'tab'))).toBe('Scan');
    expect(scanTabControl(scanView(pauseJob(reading, 2_000), null, NOW, 'tab'))).toMatchObject({ action: 'resume', label: 'Resume scanning' });
    expect(scanTabTitle(scanView(scanned, analysing, NOW, 'tab'))).toBe('Scan');
    expect(scanTabControl(scanView(scanned, pauseJob(analysing, 2), NOW, 'tab'))).toMatchObject({ action: 'resume', target: 'analysis' });
    // Paused until Google Photos opens: no play button, the words say it.
    const waiting = scanView({ ...pauseJob(reading, NOW), resumeWhenPhotosOpen: true }, null, NOW, 'tab');
    expect(scanTabControl(waiting)).toBeNull();
    expect(scanTabTitle(waiting)).toBe('Scan (paused)');
    expect(scanTabControl(scanView(null, null, NOW, 'tab'))).toBeNull();
    expect(scanTabTitle(scanView(scanned, done, NOW, 'tab'))).toBe('Scan (done)');
    expect(scanTabTitle(scanView(scanned, done, NOW + 2 * 86_400_000, 'tab'))).toBe('Scan (done)');
    expect(scanTabTitle(scanView(scanned, pauseJob(analysing, 2), NOW + 2 * 86_400_000, 'tab'))).toBe('Scan (out of date)');
  });

  it('the browser tab shows the progress, so the Scan can be followed from any tab', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 17_202 }, 2), 'completed', null, NOW);
    expect(documentTitle(scanView(reading, null, NOW, 'tab'))).toBe('Scanning… · Photo Cleaner');
    expect(documentTitle(scanView(scanned, analysing, NOW, 'tab'))).toBe('Scanning… · Photo Cleaner');
    expect(documentTitle(scanView(scanned, pauseJob(analysing, 2), NOW, 'tab'))).toBe('Scan paused · Photo Cleaner');
    expect(documentTitle(scanView(scanned, done, NOW, 'tab'))).toBe('Photo Cleaner');
  });

  it('names an account by its email when known, otherwise by its fingerprint', () => {
    expect(accountLabel('a1b2c3d4e5f60718', 'me@example.com')).toBe('me@example.com');
    expect(accountLabel('a1b2c3d4e5f60718', null)).toBe('account a1b2c3d4…');
  });
});

describe('the Scan card', () => {
  const reading = markAlive(reportProgress(startScanJob('acc1', 0), { ...NO_PROGRESS, phase: 'LIBRARY', libraryEntries: 10 }, 1_000), NOW);
  const scanned = endJob(reading, 'completed', null, NOW);
  const analysing = markAlive(reportProgress(
    startAnalysisJob('acc1', 0, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 10, analysed: 4, newPhotos: 10, newAnalysed: 4, detail: 140 }, 1,
  ), NOW);
  const report = { summary: 'All 10 photos checked.', warningText: null, copyText: 'Report', tone: 'good' } as unknown as ReportView;

  it('has the scan view, with the title button shown unless a warning carries it, and Pause not highlighted', () => {
    const running = scanCardView(scanned, analysing, report, NOW, 'tab', '1.2.3');
    expect(running).toMatchObject({ title: 'Scanning', action: 'pause', actionShown: true, actionPrimary: false });
    expect(scanCardView(null, null, null, NOW, 'popup', '1.2.3')).toMatchObject({ action: 'start', actionShown: true, actionPrimary: true });
    // Never scanned: only the button, on the popup as on the tab; once there is a scan, the steps.
    expect(scanCardView(null, null, null, NOW, 'popup', '1.2.3').firstRun).toBe(true);
    expect(scanCardView(null, null, null, NOW, 'tab', '1.2.3').firstRun).toBe(true);
    expect(scanCardView(scanned, analysing, report, NOW, 'popup', '1.2.3').firstRun).toBe(false);
    // Paused until Google Photos opens again: the step's warning carries the button, so the title has none.
    const waiting = pauseJob({ ...reading, resumeWhenPhotosOpen: true }, NOW);
    const card = scanCardView({ ...waiting, resumeWhenPhotosOpen: true }, null, null, NOW, 'tab', '1.2.3');
    expect(card.steps[0].noticeAction).not.toBeNull();
    expect(card.actionShown).toBe(false);
  });

  // Changed on 2026-12-09 at the owner's wish: never highlighted, also out of date (the trash queue checks by itself).
  it('keeps Check for new photos quiet, up to date or not, on the title and in a step’s warning', () => {
    const done = endJob(reportProgress(analysing, { ...analysing.progress, analysed: 10 }, 2), 'completed', null, NOW);
    const fresh = endJob(reportProgress(startScanJob('acc1', NOW - 60_000), NO_PROGRESS, NOW - 30_000), 'completed', null, NOW);
    expect(scanCardView(fresh, done, report, NOW, 'popup', '1.2.3'))
      .toMatchObject({ title: 'Scan complete', actionLabel: 'Check for new photos', actionShown: true, actionPrimary: false });
    // Out of date and finished (changed on 2026-12-12): no warning, so the title keeps the button, quiet.
    const stale = scanCardView(fresh, done, report, NOW + 2 * 86_400_000, 'popup', '1.2.3');
    expect(stale).toMatchObject({ title: 'Scan complete', actionLabel: 'Check for new photos', actionShown: true, actionPrimary: false });
    expect(stale.steps[0].noticeAction).toBeNull();
    // Out of date with the analysis paused: still quiet.
    expect(scanCardView(scanned, pauseJob(analysing, 2), report, NOW + 2 * 86_400_000, 'popup', '1.2.3'))
      .toMatchObject({ actionLabel: 'Check for new photos', tabStatus: 'out of date', actionPrimary: false });
    // A step's warning whose button the user must press (Google Photos closed) is highlighted.
    const waiting = pauseJob({ ...reading, resumeWhenPhotosOpen: true }, NOW);
    expect(scanCardView({ ...waiting, resumeWhenPhotosOpen: true }, null, null, NOW, 'tab', '1.2.3')).toMatchObject({ actionLabel: 'Open Google Photos', actionPrimary: true });
  });

  it('marks the running step as the current one', () => {
    expect(scanCardView(reading, null, null, NOW, 'tab', '1.2.3').steps.map((s) => s.current)).toEqual([true, false]);
    expect(scanCardView(scanned, analysing, report, NOW, 'tab', '1.2.3').steps.map((s) => s.current)).toEqual([false, true]);
  });

  it('gives the protection report to the step that knows what is protected, once it is worked out', () => {
    const [library, analysis] = scanCardView(scanned, analysing, report, NOW, 'tab', '1.2.3').steps;
    expect(library.report).toEqual({ report, detailText: 'Detail 140', versionText: 'Photo Cleaner 1.2.3', supportLines: [], copyText: 'Report\nPhoto Cleaner 1.2.3' });
    expect(analysis.report).toBeNull();
    expect(scanCardView(scanned, analysing, undefined, NOW, 'tab', '1.2.3').steps[0].report).toBeNull(); // still working it out
    expect(scanCardView(reading, null, report, NOW, 'tab', '1.2.3').steps[0].report).toBeNull(); // a previous scan's, while reading
  });

  it('offers Copy diagnostics where a step stopped on a problem, or its report says nothing can be trashed', () => {
    expect(scanCardView(scanned, analysing, report, NOW, 'tab', '1.2.3').steps.map((s) => s.diagnosticsOffered)).toEqual([false, false]);
    const bad = { ...report, tone: 'bad' } as ReportView;
    expect(scanCardView(scanned, analysing, bad, NOW, 'tab', '1.2.3').steps.map((s) => s.diagnosticsOffered)).toEqual([true, false]);
    const failed = endJob(analysing, 'failed', 'The AI stopped.', NOW);
    expect(scanCardView(scanned, failed, report, NOW, 'tab', '1.2.3').steps.map((s) => s.diagnosticsOffered)).toEqual([false, true]);
  });

  it('Chrome on Linux without WebGPU offers the command that starts Chrome with it; no other notice does', () => {
    const command = 'google-chrome --ozone-platform=x11 --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE';
    const stopped = (reason: string) => endJob(analysing, 'paused', reason, NOW);
    const linux = scanCardView(scanned, stopped(noGraphicsText({ kind: 'no-card' }, 'linux')), report, NOW, 'tab', '1.2.3');
    expect(linux.steps.map((s) => s.chromeCommand)).toEqual([null, command]);
    for (const os of ['win', 'mac', null]) {
      expect(scanCardView(scanned, stopped(noGraphicsText({ kind: 'no-card' }, os)), report, NOW, 'tab', '1.2.3').steps[1].chromeCommand).toBeNull();
    }
    expect(scanCardView(scanned, stopped('Google may have changed something.'), report, NOW, 'tab', '1.2.3').steps[1].chromeCommand).toBeNull();
  });

  it('copy buttons say when they have copied', () => {
    expect(copyButtonText(false, 'Copy report')).toBe('Copy report');
    expect(copyButtonText(true, 'Copy report')).toBe('Copied');
  });

  it('Copy diagnostics copies once the problem log and the usage answer have loaded', () => {
    const input = { log: { problems: [], runs: [], freezes: [], previews: [] }, usageAnswer: null, usageConfig: null, version: '1.2.3', nowMs: NOW, scan: scanned, analysis: analysing, report: null };
    expect(diagnosticsCopyText({ ...input, log: undefined })).toBeNull();
    expect(diagnosticsCopyText({ ...input, usageAnswer: undefined })).toBeNull();
    expect(diagnosticsCopyText(input)).toContain('1.2.3');
  });

});

describe('the review tab', () => {
  const finishedScan = (account: string) => endJob(startScanJob(account, NOW - 60_000), 'completed', null, NOW);

  it('shows the account in its address, else the one signed in', () => {
    expect(reviewAccount('acc2', { fingerprint: 'acc1' })).toBe('acc2');
    expect(reviewAccount(null, { fingerprint: 'acc1' })).toBe('acc1');
    expect(reviewAccount(null, null)).toBeNull();
    expect(addressAccount('?account=acc2')).toBe('acc2');
    expect(addressAccount('')).toBeNull();
    // After an erase there is no account to show, whatever the address said.
    expect(addressAccount('?account=acc2&erased=1')).toBeNull();
    expect(erasedAddress('?erased=1')).toBe(true);
    expect(erasedAddress('?account=acc2')).toBe(false);
  });

  it('after an erase, says which: everything, or the AI data with the choices kept', () => {
    expect(erasedSearch('all')).toBe('?erased=1');
    expect(erasedSearch('ai')).toBe('?erased=ai');
    for (const erased of ['all', 'ai'] as const) {
      expect(erasedAddress(erasedSearch(erased))).toBe(true);
      expect(addressAccount(`${erasedSearch(erased)}&account=acc2`)).toBeNull();
    }
    expect(erasedNotice('?account=acc2')).toBeNull();
    expect(erasedNotice(erasedSearch('all'))).toEqual({
      title: "Photo Cleaner's data has been erased from this computer.",
      text: 'Your photos in Google Photos were not touched. Scan your library again to start over.',
    });
    expect(erasedNotice(erasedSearch('ai'))).toEqual({
      title: 'The AI data has been erased from this computer.',
      text: "Your choices and Photo Cleaner's trash history were kept, and your photos in Google Photos were not touched. Scan your library again, then let the analysis run, to see Duplicates and Clutter again.",
    });
  });

  it('titles the browser tab with the Scan’s progress, and turns its icon while the Scan runs', () => {
    const input = { selected: 'acc1', signedIn: null, jobs: [], choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.14', localBuild: false, worktree: null };
    const running = reportProgress(startAnalysisJob('acc1', 0, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 10, analysed: 4, newPhotos: 10, newAnalysed: 4 }, 1);
    const scanning = reviewPageView({ ...input, scan: finishedScan('acc1'), analysis: markAlive(running, NOW) });
    expect(scanning).toMatchObject({ documentTitle: 'Scanning… · Photo Cleaner', tabIconSpinning: true });
    expect(reviewPageView({ ...input, scan: finishedScan('acc1'), analysis: endJob(running, 'completed', null, NOW) })).toMatchObject({ documentTitle: 'Photo Cleaner', tabIconSpinning: false });
    expect(reviewPageView({ ...input, scan: undefined, analysis: undefined })).toMatchObject({ documentTitle: 'Photo Cleaner', tabIconSpinning: false }); // loading
    expect(reviewPageView({ ...input, selected: null, scan: null, analysis: null })).toMatchObject({ documentTitle: 'Photo Cleaner', tabIconSpinning: false });
  });

  it('Duplicates is built again each step of photos the analysis gets through, and only while it runs', () => {
    const input = { selected: 'acc1', signedIn: null, jobs: [], choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.14', localBuild: false, worktree: null };
    const at = (analysed: number) => markAlive(reportProgress(startAnalysisJob('acc1', 0, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 17_202, analysed, newPhotos: 17_202, newAnalysed: analysed }, 1), NOW);
    const step = (analysed: number) => reviewPageView({ ...input, scan: finishedScan('acc1'), analysis: at(analysed) }).duplicatesStep;
    expect(step(0)).toBe(0);
    expect(step(REFRESH_EVERY_PHOTOS - 1)).toBe(0);
    expect(step(REFRESH_EVERY_PHOTOS)).toBe(1);
    expect(step(4_300)).toBe(Math.floor(4_300 / REFRESH_EVERY_PHOTOS));
    expect(reviewPageView({ ...input, scan: finishedScan('acc1'), analysis: endJob(at(500), 'completed', null, NOW) }).duplicatesStep).toBeNull();
    expect(reviewPageView({ ...input, scan: finishedScan('acc1'), analysis: pauseJob(at(500), NOW) }).duplicatesStep).toBeNull();
    expect(reviewPageView({ ...input, scan: undefined, analysis: undefined }).duplicatesStep).toBeNull(); // loading
  });

  it('names the account, shows the version, labels the tabs and lists the other accounts with links', () => {
    const page = reviewPageView({
      selected: 'acc1', signedIn: { fingerprint: 'acc1', email: 'someone@example.com' },
      jobs: [finishedScan('acc1'), finishedScan('acc2-0123456789')], scan: finishedScan('acc1'), analysis: null, choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.14', localBuild: false, worktree: null,
    });
    expect(page.accountName).toBe('someone@example.com');
    expect(page.versionLabel).toBe('v0.4.14');
    expect(page.tabLabels).toEqual({ scan: 'Scan (needed)', duplicates: 'Duplicates', categories: 'Clutter', search: 'Search', settings: 'Settings' });
    expect(page.protectionText).toBe('Never trashed: favourites, photos in an album and archived photos.');
    expect(page.feedback.mailto).toBe('mailto:nomadworkz@gmail.com?subject=Photo%20Cleaner%20feedback%20(v0.4.14)');
    expect(page.otherAccounts).toEqual([{ account: 'acc2-0123456789', href: '?account=acc2-0123456789', label: 'account acc2-012…', scanTitle: 'Photos not analysed yet' }]);
  });

  it('says beside the version when it is a local build, so it can be told from the store version', () => {
    expect(versionLabel('0.4.61', false, null)).toBe('v0.4.61');
    expect(versionLabel('0.4.61', true, null)).toBe('v0.4.61 · local build');
    const page = reviewPageView({ selected: null, signedIn: null, jobs: [], scan: null, analysis: null, choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.61', localBuild: true, worktree: null });
    expect(page.versionLabel).toBe('v0.4.61 · local build');
  });

  it('names the worktree a local build comes from, beside the version and leading the tab title, so builds open side by side can be told apart', () => {
    expect(versionLabel('0.4.61', true, 'b13-code-shape')).toBe('v0.4.61 · local build · b13-code-shape');
    expect(versionLabel('0.4.61', false, 'b13-code-shape')).toBe('v0.4.61');
    const input = { selected: 'acc1', signedIn: null, jobs: [], scan: null, analysis: null, choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.61', localBuild: true };
    expect(reviewPageView({ ...input, worktree: 'b13-code-shape' }).documentTitle).toBe(`b13-code-shape · ${reviewPageView({ ...input, worktree: null }).documentTitle}`);
    expect(reviewPageView({ ...input, worktree: 'b13-code-shape' }).versionLabel).toBe('v0.4.61 · local build · b13-code-shape');
  });

  it('the protection row has a padlock per kind, favourites, archive, albums, and says what the choices mean', () => {
    const at = (favourites: boolean, albums: boolean, archived: boolean) => protectionView({ favourites, albums, archived });
    expect(at(true, true, true).text).toBe('Favourites, archived photos and photos in albums won’t be offered for trashing');
    expect(at(true, false, true).text).toBe('Favourites and archived photos won’t be offered for trashing');
    expect(at(true, false, false).text).toBe('Favourites won’t be offered for trashing');
    expect(at(false, true, false).text).toBe('Photos in albums won’t be offered for trashing');
    expect(at(false, false, false).text).toBe('All photos can be suggested for trashing');
    expect(at(true, false, true).locks).toEqual([{ kind: 'favourites', name: 'Favourites', locked: true }, { kind: 'archived', name: 'Archive', locked: true }, { kind: 'albums', name: 'Albums', locked: false }]);
    // Clicking a padlock changes only its own kind.
    expect(protectionToggled(at(true, false, true), 'albums')).toEqual({ favourites: true, albums: true, archived: true });
    expect(protectionToggled(at(true, true, true), 'favourites')).toEqual({ favourites: false, albums: true, archived: true });
    expect(protectionToggled(at(false, false, false), 'archived')).toEqual({ favourites: false, albums: false, archived: true });
    const input = { selected: 'acc1', signedIn: null, jobs: [], scan: null, analysis: null, choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.14', localBuild: false, worktree: null };
    expect(reviewPageView(input).protection?.locks.every((l) => l.locked)).toBe(true);
    expect(reviewPageView({ ...input, choices: undefined }).protection).toBeNull();
  });

  it('names which photos are never trashed, since the choices themselves are in Settings', () => {
    expect(protectionText({ favourites: true, albums: false, archived: true })).toBe('Never trashed: favourites and archived photos.');
    expect(protectionText({ favourites: false, albums: true, archived: false })).toBe('Never trashed: photos in an album.');
    expect(protectionText({ favourites: false, albums: false, archived: false })).toBe('Favourites, photos in an album and archived photos may all be offered for the trash.');
    const input = { selected: 'acc1', signedIn: null, jobs: [], scan: null, analysis: null, choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.14', localBuild: false, worktree: null };
    expect(reviewPageView({ ...input, choices: undefined }).protectionText).toBeNull(); // still loading
    expect(reviewPageView({ ...input, selected: null }).protectionText).toBeNull(); // no account
  });

  it('builds the groups again only when a scan or the analysis finishes, or the choices change', () => {
    const input = { selected: 'acc1', signedIn: null, jobs: [], scan: finishedScan('acc1'), analysis: null, choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.14', localBuild: false, worktree: null };
    const key = reviewPageView(input).refreshKey;
    expect(key).not.toBeNull();
    expect(reviewPageView({ ...input, nowMs: NOW + 1_000 }).refreshKey).toBe(key);
    expect(reviewPageView({ ...input, choices: { ...ALL_PROTECTED, favourites: false } }).refreshKey).not.toBe(key);
    expect(reviewPageView({ ...input, scan: endJob(startScanJob('acc1', 0), 'completed', null, NOW + 5) }).refreshKey).not.toBe(key);
    expect(reviewPageView({ ...input, choices: undefined }).refreshKey).toBeNull(); // still loading
    expect(reviewPageView({ ...input, selected: null }).accountName).toBeNull();
  });

  it('is free for Clutter’s categories only while no scan or analysis runs or is about to start', () => {
    const scanFinished = endJob(startScanJob('acc1', 0), 'completed', null, NOW);
    const analysisDone = endJob(startAnalysisJob('acc1', NOW + 1, null, NO_ANALYSIS), 'completed', null, NOW + 2);
    const input = { selected: 'acc1', signedIn: null, jobs: [], scan: scanFinished, analysis: analysisDone, choices: ALL_PROTECTED, nowMs: NOW + 3, version: '0.4.14', localBuild: false, worktree: null };
    expect(reviewPageView(input).backgroundIdle).toBe(true);
    // Running: a scan, or the analysis (the graphics card's work, which the sorting would hold up).
    expect(reviewPageView({ ...input, scan: startScanJob('acc1', NOW) }).backgroundIdle).toBe(false);
    expect(reviewPageView({ ...input, analysis: startAnalysisJob('acc1', NOW + 1, null, NO_ANALYSIS) }).backgroundIdle).toBe(false);
    // Paused: waiting for the user or for Google Photos, so nothing runs.
    expect(reviewPageView({ ...input, analysis: pauseJob(startAnalysisJob('acc1', NOW + 1, null, NO_ANALYSIS), NOW + 2) }).backgroundIdle).toBe(true);
    // A scan that has just finished, its analysis not written as running yet: about to start.
    const rescanned = endJob(startScanJob('acc1', NOW + 5), 'completed', null, NOW + 10);
    expect(reviewPageView({ ...input, scan: rescanned, nowMs: NOW + 11 }).backgroundIdle).toBe(false);
    expect(backgroundBusy(rescanned, analysisDone, NOW + 10 + ANALYSIS_FOLLOWS_SCAN_MS - 1)).toBe(true);
    // ... unless it never came (the background page closed between the two): Clutter isn't held up for good.
    expect(backgroundBusy(rescanned, analysisDone, NOW + 10 + ANALYSIS_FOLLOWS_SCAN_MS)).toBe(false);
    // A scan that stopped starts no analysis; with no analysis ever, there is nothing to wait for.
    expect(reviewPageView({ ...input, scan: endJob(startScanJob('acc1', NOW + 5), 'failed', null, NOW + 10), nowMs: NOW + 11 }).backgroundIdle).toBe(true);
    expect(reviewPageView({ ...input, analysis: null }).backgroundIdle).toBe(true);
    // Not before the jobs have loaded, nor with no account.
    expect(reviewPageView({ ...input, scan: undefined }).backgroundIdle).toBe(false);
    expect(reviewPageView({ ...input, analysis: undefined }).backgroundIdle).toBe(false);
    expect(reviewPageView({ ...input, selected: null }).backgroundIdle).toBe(false);
  });

  it('can fetch previews only while a Google Photos tab signed in to the account shown answers', () => {
    const input = { selected: 'acc1', signedIn: null, jobs: [], scan: null, analysis: null, choices: ALL_PROTECTED, nowMs: NOW, version: '0.4.14', localBuild: false, worktree: null };
    expect(reviewPageView(input).photosReachable).toBe(false);
    expect(reviewPageView({ ...input, signedIn: { fingerprint: 'acc1', email: null } }).photosReachable).toBe(true);
    // Another account's tab can't fetch this one's previews.
    expect(reviewPageView({ ...input, signedIn: { fingerprint: 'acc2', email: null } }).photosReachable).toBe(false);
    expect(reviewPageView({ ...input, selected: null, signedIn: { fingerprint: 'acc1', email: null } }).photosReachable).toBe(false);
  });
});

describe('the popup', () => {
  it("say where things stand: still looking, no Google Photos, a tab that can't say, or the account", () => {
    expect(surfaceView(undefined)).toMatchObject({ state: 'looking', account: null, offerPhotos: false });
    expect(surfaceView({ account: null, problem: 'No Google Photos tab is open.', photosTabOpen: false }))
      .toMatchObject({ state: 'no-photos', problemText: 'No Google Photos tab is open.', offerPhotos: true });
    expect(surfaceView({ account: null, problem: 'Google Photos is signed out in this tab.', photosTabOpen: true }))
      .toMatchObject({ state: 'problem', problemText: 'Google Photos is signed out in this tab.', offerPhotos: true });
    expect(surfaceView({ account: { fingerprint: 'acc1', email: 'someone@example.com' }, problem: null, photosTabOpen: true }))
      .toEqual({ state: 'account', problemText: null, account: 'acc1', accountName: 'someone@example.com', offerPhotos: false, offerAccess: false });
  });

  it('while Google Photos is being opened says so, offering no second tab; an account ends it at once', () => {
    const noTab = { account: null, problem: 'No Google Photos tab is open.', photosTabOpen: false };
    expect(surfaceView(noTab, true)).toMatchObject({ state: 'opening', problemText: null, offerPhotos: false });
    expect(surfaceView(noTab, false)).toMatchObject({ state: 'no-photos', offerPhotos: true });
    expect(surfaceView({ account: { fingerprint: 'acc1', email: null }, problem: null, photosTabOpen: true }, true)).toMatchObject({ state: 'account', account: 'acc1' });
    expect(surfaceView({ account: null, problem: NO_SITE_ACCESS_TEXT, photosTabOpen: null, noSiteAccess: true }, true)).toMatchObject({ state: 'problem', offerAccess: true });
  });

  it('offer to allow access, not to open Google Photos, when Photo Cleaner may no longer use photos.google.com', () => {
    expect(surfaceView({ account: null, problem: NO_SITE_ACCESS_TEXT, photosTabOpen: null, noSiteAccess: true }))
      .toEqual({ state: 'problem', problemText: NO_SITE_ACCESS_TEXT, account: null, accountName: null, offerPhotos: false, offerAccess: true });
    // Every other answer without an account offers Google Photos instead.
    expect(surfaceView({ account: null, problem: 'No Google Photos tab is open.', photosTabOpen: false })).toMatchObject({ offerAccess: false });
  });

  it('say why when the extension itself failed, not that no Google Photos tab is open', () => {
    expect(surfaceView({ account: null, problem: 'The extension is restarting; try again in a moment.', photosTabOpen: null }))
      .toMatchObject({ state: 'problem', problemText: 'The extension is restarting; try again in a moment.', offerPhotos: true });
  });
});

describe("the background's answer to which account is signed in", () => {
  it('is used as it is', () => {
    const answer = { account: { fingerprint: 'acc1', email: null }, problem: null, photosTabOpen: true };
    expect(accountAnswer(answer)).toBe(answer);
  });

  it('when the request failed, has no account and the error as its reason', () => {
    expect(accountAnswer({ error: 'Could not open the saved data.' })).toEqual({ account: null, problem: 'Could not open the saved data.', photosTabOpen: null });
  });

  it('when nobody answered, has no account and says the extension did not answer', () => {
    for (const reply of [undefined, null, true, {}]) {
      expect(accountAnswer(reply)).toEqual({ account: null, problem: expect.stringContaining('The extension did not answer'), photosTabOpen: null });
    }
  });
});

describe("the background's answer to Open Google Photos", () => {
  it('is taken as done when it says so', () => {
    expect(() => checkPhotosOpened(true)).not.toThrow();
  });

  it('when the request failed, throws its error', () => {
    expect(() => checkPhotosOpened({ error: 'Could not open the saved data.' })).toThrow('Could not open the saved data.');
  });

  it('when nobody answered, throws saying the extension did not answer', () => {
    for (const reply of [undefined, null, false, {}, { tabId: 3 }]) expect(() => checkPhotosOpened(reply)).toThrow('The extension did not answer');
  });
});

describe("the popup's button to the review tab", () => {
  const scanned = endJob(startScanJob('acc1', NOW - 60_000), 'completed', null, NOW);
  const summary = { account: 'acc1', groupsToReview: 1_731, atMs: NOW + 1_000, protection: ALL_PROTECTED };
  const toLast = { text: 'Review my photos', tab: null };

  it('opens Duplicates while groups wait and that count can be trusted, without saying how many', () => {
    expect(launchButton(summary, scanned, null, ALL_PROTECTED, NOW + 2_000)).toEqual({ text: 'Review my photos', tab: 'duplicates' });
    expect(launchButton({ ...summary, groupsToReview: 1 }, scanned, null, ALL_PROTECTED, NOW + 2_000)).toEqual({ text: 'Review my photos', tab: 'duplicates' });
  });

  it('opens the tab last open there when there is nothing to review or the count may be wrong', () => {
    const at = NOW + 2_000;
    expect(launchButton(null, scanned, null, ALL_PROTECTED, at)).toEqual({ text: 'Open in tab', tab: null });
    expect(launchButton({ ...summary, groupsToReview: 0 }, scanned, null, ALL_PROTECTED, at)).toEqual({ text: 'Open in tab', tab: null });
    expect(launchButton(summary, endJob(startScanJob('acc1', 0), 'completed', null, NOW + 5_000), null, ALL_PROTECTED, at)).toEqual(toLast); // scanned since
    expect(launchButton(summary, startScanJob('acc1', NOW + 1_500), null, ALL_PROTECTED, at)).toEqual(toLast); // scanning now
    expect(launchButton(summary, scanned, null, { ...ALL_PROTECTED, albums: false }, at)).toEqual(toLast); // other choices
    expect(launchButton(summary, scanned, null, ALL_PROTECTED, NOW + 25 * 3_600_000)).toEqual(toLast); // the scan is out of date
    expect(launchButton(summary, undefined, undefined, undefined, at)).toEqual(toLast); // still loading
  });

  it('says Open in tab until there is something to clean, then Review my photos', () => {
    const text = (summaryNow: typeof summary | null, analysis: Parameters<typeof launchButton>[2]) => launchButton(summaryNow, scanned, analysis, ALL_PROTECTED, NOW + 2_000).text;
    const running = startAnalysisJob('acc1', NOW, null, NO_ANALYSIS);
    expect(launchButton(null, null, null, ALL_PROTECTED, NOW).text).toBe('Open in tab'); // never scanned
    expect(text(null, running)).toBe('Open in tab');
    expect(text(summary, running)).toBe('Review my photos'); // groups found while the analysis goes on
    // No duplicates, but the photos are sorted into Clutter and can be searched.
    expect(text({ ...summary, groupsToReview: 0 }, endJob(running, 'completed', null, NOW))).toBe('Review my photos');
  });
});

describe("the review tab's address", () => {
  it('names the account and the tab to open', () => {
    expect(reviewUrl('chrome-extension://x/review.html', 'acc 1', 'duplicates')).toBe('chrome-extension://x/review.html?account=acc%201#duplicates');
    expect(reviewUrl('chrome-extension://x/review.html', null, 'scan')).toBe('chrome-extension://x/review.html#scan');
    expect(reviewUrl('chrome-extension://x/review.html', 'acc 1', null)).toBe('chrome-extension://x/review.html?account=acc%201'); // the tab last open there
  });

  it('is read back for the tab asked for, and nothing else', () => {
    expect(requestedReviewTab('#duplicates')).toBe('duplicates');
    expect(requestedReviewTab('#categories')).toBe('categories');
    expect(requestedReviewTab('#search')).toBe('search');
    expect(requestedReviewTab('#settings')).toBe('settings');
    expect(requestedReviewTab('')).toBeNull();
    expect(requestedReviewTab('#trash')).toBeNull();
  });

  it('carries "scanning" during a scan, added once and taken off whole, the rest untouched', () => {
    const page = 'chrome-extension://x/review.html';
    expect(markScanning(`${page}?account=acc%201`, true)).toBe(`${page}?account=acc%201&scanning`);
    expect(markScanning(`${page}?account=acc%201&scanning`, true)).toBe(`${page}?account=acc%201&scanning`);
    expect(markScanning(`${page}?account=acc%201&scanning`, false)).toBe(`${page}?account=acc%201`);
    expect(markScanning(`${page}?scanning&account=acc%201`, false)).toBe(`${page}?account=acc%201`);
    expect(markScanning(page, true)).toBe(`${page}?scanning`);
    expect(markScanning(`${page}?scanning`, false)).toBe(page);
    expect(markScanning(`${page}?erased`, false)).toBe(`${page}?erased`);
    expect(markScanning(`${page}?account=scanningx`, false)).toBe(`${page}?account=scanningx`);
  });
});

describe('when the library was last checked', () => {
  it('says today and yesterday with the time, then how many days ago, then the date', () => {
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
    expect(checkedText(at(14, 9, 5), at(14, 21))).toBe('Checked today 09:05');
    expect(checkedText(at(13, 23, 50), at(14, 0, 10))).toBe('Checked yesterday 23:50'); // just before midnight
    expect(checkedText(at(8, 18), at(14, 9))).toBe('Checked 6 days ago');
    expect(checkedText(new Date(2026, 7, 1, 12).getTime(), at(14, 9))).toBe('Checked 1 Aug 2026');
  });
});
