// What Copy diagnostics copies: the Scan's state and the problem log, as plain text for a report.

import { describe, expect, it } from 'vitest';
import { NO_ANALYSIS } from '../../src/app/ai/analysis';
import { diagnosticsText, pathText, spanText, usageLine } from '../../src/app/shared/diagnostics';
import { INCOMPATIBLE_TEXT } from '../../src/app/shared/googleProblems';
import { endJob, NO_PROGRESS, reportProgress, startAnalysisJob, startScanJob } from '../../src/app/shared/job';
import type { ProblemEntry, RunEntry } from '../../src/app/shared/problemLog';

const NOW = new Date(2026, 9, 20, 14, 2, 5).getTime();
const AT = new Date(2026, 9, 20, 14, 1, 22).getTime();

const stopped = endJob(
  reportProgress(startScanJob('acc1', NOW), { ...NO_PROGRESS, phase: 'ALBUM_LIST', libraryEntries: 18_432, favouriteEntries: 15, archiveEntries: 0 }, NOW),
  'failed', INCOMPATIBLE_TEXT, NOW,
);

const albumListProblem: ProblemEntry = {
  id: 7, atMs: AT, version: '0.4.13', where: 'scan: album list', kind: 'PROTOCOL', message: 'Album has 10 fields, expected 9 or 12', rpcCode: null, httpStatus: null,
  request: { op: 'listAlbumsPage', sent: [] },
  answer: { rpcId: 'Z5xsfc', at: [0, 1], answer: [[['key:44'], ['key:44', null]], 'id:140'], focus: ['key:44', null], envelope: null, cause: null },
  stack: null,
};

describe('the diagnostics text', () => {
  it("says the version, the Scan's state, then each problem: where, how, which request, where it gave up and the answer's structure", () => {
    expect(diagnosticsText({ version: '0.4.13', nowMs: NOW, scan: stopped, analysis: null, problems: [albumListProblem], runs: [], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true })).toBe([
      'Photo Cleaner 0.4.13 · diagnostics copied 20 Oct 2026, 14:02:05',
      'Without photos, album names or account details. Answers from Google are described by their structure only: "key:44" is an ID of 44 characters, "s:12" a text of 12, "n" a large number.',
      '',
      'Scan',
      'Step 1, read your library: failed at ALBUM_LIST · library 18,432 · favourites 15 · archive 0 · Google’s screenshots 0 · albums 0 of 0 read, 0 could not be read',
      `  ${INCOMPATIBLE_TEXT}`,
      'Step 2, analyse photos: not started',
      '',
      'Protection',
      'No protection report (no finished scan, or still being worked out).',
      '',
      'Problems, newest first (1; the last 50 of 30 days are kept):',
      '1. 20 Oct 2026, 14:01:22 · version 0.4.13 · scan: album list',
      '   PROTOCOL · Album has 10 fields, expected 9 or 12',
      '   Request: listAlbumsPage (Z5xsfc) · sent with nothing',
      '   Gave up at: [0][1]',
      '   That part: ["key:44",null]',
      '   Answer: [[["key:44"],["key:44",null]],"id:140"]',
      '',
      'Runs: none in the last 30 days.',
      '',
      'Freezes: none in the last 30 days.',
      '',
      'Preview loading: nothing timed in the last 30 days.',
      '',
      'Usage statistics: not answered yet (asked once a scan has finished), nothing sent so far',
    ].join('\n'));
  });

  it('a scan saved before Google’s screenshots were read says nothing about them', () => {
    const { googleScreenshotEntries: _, ...older } = stopped.progress;
    const text = diagnosticsText({ version: '0.4.13', nowMs: NOW, scan: { ...stopped, progress: older }, analysis: null, problems: [], runs: [], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text).toContain('· archive 0 · albums 0 of 0 read');
    expect(text).not.toContain('screenshots');
  });

  it('a refusal, an envelope, an unexpected error and the analysis', () => {
    const analysis = endJob(reportProgress(startAnalysisJob('acc1', NOW, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 10, analysed: 4, newPhotos: 6, newAnalysed: 0, detail: 140 }, NOW), 'paused', 'Stopped.', NOW);
    const refused: ProblemEntry = {
      ...albumListProblem, id: 8, kind: 'RPC_ERROR', message: 'RPC Z5xsfc returned error code 3', rpcCode: 3, request: { op: 'listAlbumsPage', sent: ['pageToken'] },
      answer: { rpcId: 'Z5xsfc', at: null, answer: null, focus: null, envelope: ['3 lines, 80 characters', 'wrb.fr Z5xsfc ["s:6","id:6",null,null,null,[3],"id:7"]'], cause: null },
    };
    const unexpected: ProblemEntry = { ...albumListProblem, id: 9, kind: 'UNEXPECTED', where: 'analysis: stopped unexpectedly', message: 'TypeError: x is undefined', request: null, answer: null, stack: 'at a (engine.js:1:2)\nat b (engine.js:3:4)' };
    const text = diagnosticsText({ version: '0.4.13', nowMs: NOW, scan: stopped, analysis, problems: [unexpected, refused], runs: [], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text).toContain('Step 2, analyse photos: paused at analysing · 4 of 10 photos analysed · this run 0 of 6 · 0 could not be fetched · detail 140\n  Stopped.');
    expect(text).toContain([
      '1. 20 Oct 2026, 14:01:22 · version 0.4.13 · analysis: stopped unexpectedly',
      '   UNEXPECTED · TypeError: x is undefined',
      '   In the code:',
      '     at a (engine.js:1:2)',
      '     at b (engine.js:3:4)',
      '2. 20 Oct 2026, 14:01:22 · version 0.4.13 · scan: album list',
      '   RPC_ERROR · RPC Z5xsfc returned error code 3 · code 3',
      '   Request: listAlbumsPage (Z5xsfc) · sent with pageToken',
      '   Envelope:',
      '     3 lines, 80 characters',
      '     wrb.fr Z5xsfc ["s:6","id:6",null,null,null,[3],"id:7"]',
    ].join('\n'));
  });

  it("says when the scan and the analysis are Photo Cleaner's own check on opening (2026-12-10)", () => {
    const analysis = { ...startAnalysisJob('acc1', NOW, null, NO_ANALYSIS, true), progress: { ...NO_ANALYSIS, detail: 140 as const } };
    const text = diagnosticsText({ version: '0.4.13', nowMs: NOW, scan: { ...stopped, automatic: true }, analysis, problems: [], runs: [], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text).toContain('Step 1, read your library: failed at ALBUM_LIST, started by itself on opening · library 18,432');
    expect(text).toContain('Step 2, analyse photos: running · 0 of 0 photos analysed · this run 0 of ? · 0 could not be fetched · detail 140 · after the check on opening');
  });

  it('with nothing logged and nothing scanned, says so', () => {
    const text = diagnosticsText({ version: '0.4.13', nowMs: NOW, scan: null, analysis: null, problems: [], runs: [], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text.split('\n').slice(3)).toEqual(['Scan', 'Step 1, read your library: not started', 'Step 2, analyse photos: not started', '', 'Protection', 'No protection report (no finished scan, or still being worked out).', '', 'Problems: none in the last 30 days.', '', 'Runs: none in the last 30 days.', '', 'Freezes: none in the last 30 days.', '', 'Preview loading: nothing timed in the last 30 days.', '', 'Usage statistics: not answered yet (asked once a scan has finished), nothing sent so far']);
  });

  it('ends with whether usage statistics are sent, so a report says whether its problem shows up in them', () => {
    expect(usageLine('yes', true)).toBe('Usage statistics: allowed');
    expect(usageLine('no', true)).toBe('Usage statistics: declined');
    expect(usageLine('unknown', true)).toBe('Usage statistics: not answered yet (asked once a scan has finished), nothing sent so far');
    expect(usageLine(null, true)).toBe('Usage statistics: ? (the answer could not be read)');
    for (const answer of ['yes', 'no', 'unknown', null] as const) expect(usageLine(answer, false)).toBe('Usage statistics: not set up in this build, nothing is sent');
    const text = diagnosticsText({ version: '0.4.13', nowMs: NOW, scan: null, analysis: null, problems: [], runs: [], freezes: [], previews: [], report: null, usageAnswer: 'no', usageConfigured: true });
    expect(text.split('\n').at(-1)).toBe('Usage statistics: declined');
  });

  it('writes a path into an answer as code would', () => {
    expect(pathText([0, 12, '72930366', 3])).toBe('[0][12]["72930366"][3]');
    expect(pathText([])).toBe('(the whole answer)');
  });
});

describe('the recent runs in the diagnostics text', () => {
  it('a library read per listing, and an analysis with where its time went', () => {
    const start = new Date(2026, 9, 20, 12, 0, 0).getTime();
    const scanRun: RunEntry = {
      type: 'run', runKey: 'library-scan:acc1@1', version: '0.4.38', startedAtMs: start, atMs: start + 16 * 60_000, outcome: 'completed',
      stats: { stage: 'library read', listings: {
        library: { pages: 98, requestMs: 242_000, slowestMs: 8_100, networkRetries: 0, rateLimits: 0, refusals: 0, waitedMs: 30_000 },
        'album contents': { pages: 410, requestMs: 500_000, slowestMs: 4_000, networkRetries: 2, rateLimits: 1, refusals: 0, waitedMs: 90_000 },
      } },
    };
    const analysisRun: RunEntry = {
      type: 'run', runKey: 'analysis:acc1@2', version: '0.4.38', startedAtMs: start + 20 * 60_000, atMs: start + 20 * 60_000 + 3_600_000, outcome: 'running',
      stats: {
        stage: 'analysis', photos: 48_685, alreadyAnalysed: 1_000, photosDone: 14_400, previewsFailed: 12, detail: 70, measuredPhotosPerSecond: 4.4,
        modelMs: 40_000, modelCached: true, speedCheckMs: 0, pagesMs: 120_000, aiMs: 2_400_000, previewMs: 300_000, saveMs: 30_000, gentleMs: 0, otherMs: 28_000,
        rateLimits: 3, rateLimitWaitMs: 180_000, fullSpeedAtStart: false, fullSpeedNow: true, graphics: 'intel / gen-12lp',
      },
    };
    const text = diagnosticsText({ version: '0.4.38', nowMs: NOW, scan: null, analysis: null, problems: [], runs: [analysisRun, scanRun], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text.slice(text.indexOf('Recent runs'))).toBe([
      'Recent runs, the latest first (2; the last 20 of 30 days are kept):',
      '1. analysis · 20 Oct 2026, 12:20:00 to 20 Oct 2026, 13:20:00 (1 h 0 min) · running · version 0.4.38',
      '   14,400 photos done of 48,685 (1,000 analysed before this run) · 12 previews failed · 4.0 photos/s over the run',
      '   Time: AI 40 min 0 s · waiting for previews 5 min 0 s · saving 30 s · held back by gentle mode 0 s · other 28 s · reading the library 2 min 0 s · AI model 40 s (already on this computer) · speed check 0 s',
      '   Google limited previews 3 times, 3 min 0 s waited',
      '   Detail 70 (speed check measured 4.4 photos/s) · full speed on (off at start) · graphics: intel / gen-12lp',
      '2. library read · 20 Oct 2026, 12:00:00 to 20 Oct 2026, 12:16:00 (16 min 0 s) · completed · version 0.4.38',
      '   library: 98 pages, 4 min 2 s in requests (slowest 8.1 s), waited 30 s',
      '   album contents: 410 pages, 8 min 20 s in requests (slowest 4 s), waited 1 min 30 s · 2 network retries · 1 rate limit',
      '',
      'Freezes: none in the last 30 days.',
      '',
      'Preview loading: nothing timed in the last 30 days.',
      '',
      'Usage statistics: not answered yet (asked once a scan has finished), nothing sent so far',
    ].join('\n'));
  });

  it('a run summary splits the AI\'s time into its two steps, which run side by side', () => {
    const start = new Date(2026, 11, 6, 19, 0, 0).getTime();
    const run: RunEntry = {
      type: 'run', runKey: 'analysis:acc1@3', version: '0.6.5', startedAtMs: start, atMs: start + 3_600_000, outcome: 'running',
      stats: {
        stage: 'analysis', photos: 48_406, alreadyAnalysed: 14_567, photosDone: 10_000, previewsFailed: 0, detail: 140, measuredPhotosPerSecond: 3.6,
        modelMs: 16_000, modelCached: true, speedCheckMs: 0, pagesMs: 3_000, aiMs: 2_810_000, fingerprintMs: 2_800_000, facesMs: 1_300_000,
        previewMs: 60_000, saveMs: 80_000, gentleMs: 0, otherMs: 80_000, rateLimits: 0, rateLimitWaitMs: 0, fullSpeedAtStart: true, fullSpeedNow: true, graphics: 'nvidia / turing · linux',
      },
    };
    const text = diagnosticsText({ version: '0.6.5', nowMs: NOW, scan: null, analysis: null, problems: [], runs: [run], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text).toContain('   Time: AI 46 min 50 s (fingerprints 46 min 40 s · faces 21 min 40 s, side by side) · waiting for previews 1 min 0 s · ');
  });

  it('a run summary says how long previews took while the Google Photos tab was out of sight and in sight', () => {
    const start = new Date(2026, 11, 10, 22, 25, 0).getTime();
    const run = (tabs: { tabHidden?: { photos: number; previewMs: number }; tabShown?: { photos: number; previewMs: number } }): RunEntry => ({
      type: 'run', runKey: 'analysis:acc1@5', version: '0.6.16.18', startedAtMs: start, atMs: start + 2_100_000, outcome: 'running',
      stats: {
        stage: 'analysis', photos: 17_354, alreadyAnalysed: 11, photosDone: 4_000, previewsFailed: 0, detail: 140, measuredPhotosPerSecond: 5.5,
        modelMs: 15_000, modelCached: false, speedCheckMs: 8_000, pagesMs: 0, aiMs: 900_000, previewMs: 1_000_000, saveMs: 10_000, gentleMs: 0, otherMs: 2_000,
        rateLimits: 0, rateLimitWaitMs: 0, fullSpeedAtStart: false, fullSpeedNow: true, graphics: 'nvidia / blackwell · win', ...tabs,
      },
    });
    const text = (r: RunEntry) => diagnosticsText({ version: '0.6.16.18', nowMs: NOW, scan: null, analysis: null, problems: [], runs: [r], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text(run({ tabHidden: { photos: 3_000, previewMs: 960_000 }, tabShown: { photos: 1_000, previewMs: 40_000 } })))
      .toContain('\n   Google Photos tab out of sight: 3,000 photos, waiting for previews 16 min 0 s (0.32 s a photo) · in sight: 1,000 photos, waiting for previews 40 s (0.04 s a photo)\n');
    expect(text(run({ tabShown: { photos: 1, previewMs: 50 } }))).toContain('   Google Photos tab out of sight: 0 photos · in sight: 1 photo, waiting for previews ');
    // Stats saved before the tab was watched say nothing of it.
    expect(text(run({}))).not.toContain('Google Photos tab');
  });

  it('a finished library read says what a quick refresh would have skipped and missed', () => {
    const start = new Date(2026, 11, 7, 9, 0, 0).getTime();
    const run = (refreshAudit: NonNullable<Extract<RunEntry['stats'], { stage: 'library read' }>['refreshAudit']>): RunEntry => ({
      type: 'run', runKey: 'library-scan:acc1@4', version: '0.6.9', startedAtMs: start, atMs: start + 600_000, outcome: 'completed',
      stats: { stage: 'library read', listings: {}, refreshAudit },
    });
    const text = (r: RunEntry) => diagnosticsText({ version: '0.6.9', nowMs: NOW, scan: null, analysis: null, problems: [], runs: [r], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text(run({
      kind: 'compared',
      audit: {
        sincePreviousMs: 26 * 3_600_000,
        albums: {
          now: 120, added: 1, removed: 0, compared: 118, photosAdded: 3, onlyPhotosRemoved: 1, noModifiedTime: 0, addedButSameCount: 1, addedButSameModifiedTime: 0,
          wouldSkip: 113, missedByQuickRefresh: 0, photosMissed: 0, readForNothing: 1, pages: 900, pagesSkipped: 850,
        },
        library: { now: 48_000, added: 40, removed: 2, addedBeyondKnown: 5, pages: 96, pagesToFirstKnown: 1, favouriteChanged: 1, archiveChanged: 0 },
        favourites: { added: 1, removed: 0 },
        archive: { added: 0, removed: 0 },
      },
    }))).toContain([
      '   No requests yet',
      '   Quick refresh check, against the read 26 h 0 min before (a full read or a quick refresh):',
      '     Albums: 120 (1 new, 0 gone) · 118 compared · 3 with photos added, 1 with only photos removed · 0 without a modified time',
      '     Would skip 113 albums (850 of 900 album pages) · MISSED 0 albums with 0 photos added (must be 0) · read for nothing 1',
      '     Photos added to albums whose count stayed the same: 1 albums · whose modified time stayed the same: 0 albums',
      '     Library: 48,000 photos (40 new, 2 gone) · 5 new ones taken before the newest known photo · 1 of 96 pages to the first known photo · favourite flag changed on 1, archive flag on 0',
      '     Favourites: 1 added, 0 removed · Archive: 0 added, 0 removed',
    ].join('\n'));
    expect(text(run({ kind: 'no earlier read' }))).toContain('   Quick refresh check: no earlier read to compare with');
    const read = (r: NonNullable<Extract<RunEntry['stats'], { stage: 'library read' }>['read']>): RunEntry => ({ ...run({ kind: 'no earlier read' }), stats: { stage: 'library read', listings: {}, read: r } });
    expect(text(read({ kind: 'full read', fullReadStartedAtMs: start, albumsCarried: 0 }))).toContain('completed · version 0.6.9\n   Full read\n   No requests yet');
    expect(text(read({ kind: 'quick refresh', fullReadStartedAtMs: start - 3 * 86_400_000, albumsCarried: 80 })))
      .toContain('\n   Quick refresh: 80 unchanged albums carried over, back to the full read of 4 Dec 2026, 09:00:00\n');
    expect(text(read({ kind: 'quick refresh', fullReadStartedAtMs: start, albumsCarried: 1 }))).toContain('Quick refresh: 1 unchanged album carried over');
    expect(text(run({ kind: 'failed', reason: 'Out of memory' }))).toContain('   Quick refresh check failed: Out of memory');
  });

  it('a finished library read says how its albums were read in lanes', () => {
    const start = new Date(2026, 11, 27, 9, 0, 0).getTime();
    const lanes = (albumLanes: NonNullable<Extract<RunEntry['stats'], { stage: 'library read' }>['albumLanes']>): RunEntry => ({
      type: 'run', runKey: 'library-scan:acc1@5', version: '0.6.21', startedAtMs: start, atMs: start + 600_000, outcome: 'completed',
      stats: { stage: 'library read', listings: {}, albumLanes },
    });
    const text = (r: RunEntry) => diagnosticsText({ version: '0.6.21', nowMs: NOW, scan: null, analysis: null, problems: [], runs: [r], freezes: [], previews: [], report: null, usageAnswer: 'unknown', usageConfigured: true });
    expect(text(lanes({ albumsRead: 412, wallMs: 242_000, startLanes: 3, peakLanes: 6, lanesAdded: 3, backoffs: 1 })))
      .toContain('   Album lanes: 412 albums read in 4 min 2 s, 3 lanes at first, 6 at most · 3 added, 1 back-off after rate limits\n');
    expect(text(lanes({ albumsRead: 1, wallMs: 900, startLanes: 1, peakLanes: 1, lanesAdded: 0, backoffs: 0 })))
      .toContain('   Album lanes: 1 album read in 0.9 s, 1 lane at first, 1 at most · 0 added, 0 back-offs after rate limits\n');
  });

  it('writes spans of time plainly', () => {
    expect([0, 450, 8_100, 42_000, 242_000, 5_400_000].map(spanText)).toEqual(['0 s', '0.5 s', '8.1 s', '42 s', '4 min 2 s', '1 h 30 min']);
  });
});