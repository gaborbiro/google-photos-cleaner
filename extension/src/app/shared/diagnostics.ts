// What Copy diagnostics copies: for whoever fixes a problem, what the Scan was doing and what went
// wrong lately (the problem log), as plain text for a problem report. Only counts, steps and the
// structure of Google's answers: never photos, album names or account details.

import type { ReportView } from '../scan/report';
import { n } from './format';
import type { AnalysisJob, ScanJob } from './job';
import { MAX_FREEZES, MAX_PREVIEW_SUMMARIES, MAX_PROBLEMS, MAX_RUNS, PROBLEM_MAX_AGE_MS, type FreezeEntry, type FrameScript, type PreviewEntry, type ProblemEntry, type RunEntry } from './problemLog';
import type { AlbumLaneStats, AnalysisRunStats, ListingStats, ReadKind, RefreshAuditOutcome, ScanRunStats, TabShare } from './runStats';
import type { UsageAnswer } from './usage';

export interface DiagnosticsInput {
  version: string;
  nowMs: number;
  /** The Scan's two jobs for the account shown; null when there is none. */
  scan: ScanJob | null;
  analysis: AnalysisJob | null;
  /** The problem log, newest first. */
  problems: ProblemEntry[];
  /** The recent runs' summaries, the latest-started first. */
  runs: RunEntry[];
  /** The recent freezes of the extension's pages, newest first. */
  freezes: FreezeEntry[];
  /** The recent preview timings, newest first. */
  previews: PreviewEntry[];
  /** The protection report of the account's latest scan; null without one (or while it is worked out). */
  report: ReportView | null;
  /** The answer to the usage statistics question; null when it could not be read. */
  usageAnswer: UsageAnswer | null;
  /** Whether this build can send usage statistics at all. */
  usageConfigured: boolean;
}

/** Whether this installation sends usage statistics, so a report says whether its problem shows up in them. */
export function usageLine(answer: UsageAnswer | null, configured: boolean): string {
  if (!configured) return 'Usage statistics: not set up in this build, nothing is sent';
  switch (answer) {
    case 'yes': return 'Usage statistics: allowed';
    case 'no': return 'Usage statistics: declined';
    case 'unknown': return 'Usage statistics: not answered yet (asked once a scan has finished), nothing sent so far';
    default: return 'Usage statistics: ? (the answer could not be read)';
  }
}

const when = (ms: number) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** "[0][12]["72930366"]": a path into an answer, as code would write it. */
export function pathText(path: (number | string)[]): string {
  return path.map((step) => (typeof step === 'number' ? `[${step}]` : `["${step}"]`)).join('') || '(the whole answer)';
}

function scanLines(scan: ScanJob | null): string[] {
  if (scan === null) return ['Step 1, read your library: not started'];
  const p = scan.progress;
  const counts = `library ${n(p.libraryEntries)} · favourites ${n(p.favouriteEntries)} · archive ${n(p.archiveEntries)}${p.googleScreenshotEntries === undefined ? '' : ` · Google’s screenshots ${n(p.googleScreenshotEntries)}`} · albums ${n(p.albumsRead)} of ${n(p.albumsListed)} read, ${n(p.albumsFailed)} could not be read`;
  return [
    `Step 1, read your library: ${scan.status}${p.phase ? ` at ${p.phase}` : ''}${scan.resumeWhenPhotosOpen ? ', waiting for Google Photos' : ''}${scan.automatic ? ', started by itself on opening' : ''} · ${counts}`,
    ...(p.notice ? [`  ${p.notice}`] : []),
  ];
}

function analysisLines(analysis: AnalysisJob | null): string[] {
  if (analysis === null) return ['Step 2, analyse photos: not started'];
  const p = analysis.progress;
  const counts = `${n(p.analysed)} of ${n(p.photos)} photos analysed · this run ${n(p.newAnalysed)} of ${p.newPhotos === null ? '?' : n(p.newPhotos)} · ${n(p.failed)} could not be fetched`;
  return [
    `Step 2, analyse photos: ${analysis.status}${p.stage ? ` at ${p.stage}` : ''}${analysis.resumeWhenPhotosOpen ? ', waiting for Google Photos' : ''} · ${counts} · detail ${p.detail ?? '?'}${analysis.fullSpeed ? ' · full speed' : ''}${analysis.automatic ? ' · after the check on opening' : ''}`,
    ...(p.notice ? [`  ${p.notice}`] : []),
  ];
}

function problemLines(problem: ProblemEntry, number: number): string[] {
  const codes = [problem.rpcCode !== null ? `code ${problem.rpcCode}` : null, problem.httpStatus !== null ? `HTTP ${problem.httpStatus}` : null].filter((c) => c !== null);
  const lines = [
    `${number}. ${when(problem.atMs)} · version ${problem.version} · ${problem.where}`,
    `   ${problem.kind} · ${problem.message}${codes.length > 0 ? ` · ${codes.join(' · ')}` : ''}`,
  ];
  const a = problem.answer;
  if (problem.request !== null || a !== null) {
    const op = problem.request ? problem.request.op : 'request';
    const sent = problem.request ? ` · sent with ${problem.request.sent.length > 0 ? problem.request.sent.join(', ') : 'nothing'}` : '';
    lines.push(`   Request: ${op}${a ? ` (${a.rpcId})` : ''}${sent}`);
  }
  if (a !== null) {
    if (a.at !== null) lines.push(`   Gave up at: ${pathText(a.at)}`);
    if (a.cause !== null) lines.push(`   Reading failed with: ${a.cause}`);
    if (a.focus !== null) lines.push(`   That part: ${JSON.stringify(a.focus)}`);
    if (a.answer !== null) lines.push(`   Answer: ${JSON.stringify(a.answer)}`);
    if (a.envelope !== null) lines.push('   Envelope:', ...a.envelope.map((line) => `     ${line}`));
  }
  if (problem.stack !== null) lines.push('   In the code:', ...problem.stack.split('\n').map((line) => `     ${line}`));
  return lines;
}

/** "2 h 38 min", "4 min 2 s", "8.1 s", "0 s". */
export function spanText(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 10) return `${Number(seconds.toFixed(1))} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${Math.round(seconds % 60)} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function listingLine(label: string, l: ListingStats): string {
  const retries = [
    l.networkRetries > 0 ? `${n(l.networkRetries)} network ${l.networkRetries === 1 ? 'retry' : 'retries'}` : null,
    l.rateLimits > 0 ? `${n(l.rateLimits)} rate ${l.rateLimits === 1 ? 'limit' : 'limits'}` : null,
    l.refusals > 0 ? `${n(l.refusals)} ${l.refusals === 1 ? 'refusal' : 'refusals'}` : null,
  ].filter((r) => r !== null);
  return `   ${label}: ${n(l.pages)} ${l.pages === 1 ? 'page' : 'pages'}, ${spanText(l.requestMs)} in requests (slowest ${spanText(l.slowestMs)}), waited ${spanText(l.waitedMs)}` +
    (retries.length > 0 ? ` · ${retries.join(' · ')}` : '');
}

function scanRunLines(s: ScanRunStats): string[] {
  const listings = Object.entries(s.listings);
  return [
    ...(s.read === undefined ? [] : [readKindLine(s.read)]),
    ...(listings.length === 0 ? ['   No requests yet'] : listings.map(([label, l]) => listingLine(label, l))),
    ...(s.albumLanes === undefined ? [] : [albumLanesLine(s.albumLanes)]),
    ...(s.refreshAudit === undefined ? [] : refreshAuditLines(s.refreshAudit)),
  ];
}

/** The album contents read in lanes (scan/laneTuner.ts): how many at once, and whether Google made it back off. */
function albumLanesLine(l: AlbumLaneStats): string {
  return `   Album lanes: ${n(l.albumsRead)} ${l.albumsRead === 1 ? 'album' : 'albums'} read in ${spanText(l.wallMs)}, ${n(l.startLanes)} ${l.startLanes === 1 ? 'lane' : 'lanes'} at first, ${n(l.peakLanes)} at most` +
    ` · ${n(l.lanesAdded)} added, ${n(l.backoffs)} ${l.backoffs === 1 ? 'back-off' : 'back-offs'} after rate limits`;
}

/** A full read, or a quick refresh and what it carried over (scan/quickRefresh.ts). */
function readKindLine(r: ReadKind): string {
  return r.kind === 'full read'
    ? '   Full read'
    : `   Quick refresh: ${n(r.albumsCarried)} unchanged ${r.albumsCarried === 1 ? 'album' : 'albums'} carried over, back to the full read of ${when(r.fullReadStartedAtMs)}`;
}

/** The quick-refresh check (scan/refreshAudit.ts): what a quick refresh would have skipped, and missed. */
function refreshAuditLines(outcome: RefreshAuditOutcome): string[] {
  if (outcome.kind === 'no earlier read') return ['   Quick refresh check: no earlier read to compare with'];
  if (outcome.kind === 'failed') return [`   Quick refresh check failed: ${outcome.reason}`];
  const { sincePreviousMs, albums: a, library: l, favourites: f, archive: r } = outcome.audit;
  return [
    `   Quick refresh check, against the read ${spanText(sincePreviousMs)} before (a full read or a quick refresh):`,
    `     Albums: ${n(a.now)} (${n(a.added)} new, ${n(a.removed)} gone) · ${n(a.compared)} compared · ${n(a.photosAdded)} with photos added, ${n(a.onlyPhotosRemoved)} with only photos removed · ${n(a.noModifiedTime)} without a modified time`,
    `     Would skip ${n(a.wouldSkip)} albums (${n(a.pagesSkipped)} of ${n(a.pages)} album pages) · MISSED ${n(a.missedByQuickRefresh)} albums with ${n(a.photosMissed)} photos added (must be 0) · read for nothing ${n(a.readForNothing)}`,
    `     Photos added to albums whose count stayed the same: ${n(a.addedButSameCount)} albums · whose modified time stayed the same: ${n(a.addedButSameModifiedTime)} albums`,
    `     Library: ${n(l.now)} photos (${n(l.added)} new, ${n(l.removed)} gone) · ${n(l.addedBeyondKnown)} new ones taken before the newest known photo · ${n(l.pagesToFirstKnown)} of ${n(l.pages)} pages to the first known photo · favourite flag changed on ${n(l.favouriteChanged)}, archive flag on ${n(l.archiveChanged)}`,
    `     Favourites: ${n(f.added)} added, ${n(f.removed)} removed · Archive: ${n(r.added)} added, ${n(r.removed)} removed`,
  ];
}

const onOff = (value: boolean | null) => (value === null ? '?' : value ? 'on' : 'off');

/** A tab's share of the photos, and its wait for previews per photo. */
function tabShareText(share: TabShare | undefined): string {
  if (share === undefined) return '0 photos';
  return `${n(share.photos)} ${share.photos === 1 ? 'photo' : 'photos'}, waiting for previews ${spanText(share.previewMs)} (${(share.previewMs / share.photos / 1000).toFixed(2)} s a photo)`;
}

/**
 * Where the Google Photos tab was while the photos were done: a browser that slows a tab out of sight (Edge's sleeping
 * tabs) shows as a longer wait for previews while it was hidden (2026-12-10).
 */
function tabLines(s: AnalysisRunStats): string[] {
  if (s.tabHidden === undefined && s.tabShown === undefined) return [];
  return [`   Google Photos tab out of sight: ${tabShareText(s.tabHidden)} · in sight: ${tabShareText(s.tabShown)}`];
}

function analysisRunLines(s: AnalysisRunStats, spanMs: number): string[] {
  const rate = spanMs > 0 ? (s.photosDone * 1000) / spanMs : 0;
  return [
    `   ${n(s.photosDone)} photos done of ${n(s.photos)} (${n(s.alreadyAnalysed)} analysed before this run) · ${n(s.previewsFailed)} previews failed · ${rate.toFixed(1)} photos/s over the run`,
    `   Time: AI ${spanText(s.aiMs)}${s.fingerprintMs === undefined || s.facesMs === undefined ? '' : ` (fingerprints ${spanText(s.fingerprintMs)} · faces ${spanText(s.facesMs)}, side by side)`} · waiting for previews ${spanText(s.previewMs)} · saving ${spanText(s.saveMs)} · held back by gentle mode ${spanText(s.gentleMs)} · other ${spanText(s.otherMs)}` +
      ` · reading the library ${spanText(s.pagesMs)} · AI model ${spanText(s.modelMs)} (${s.modelCached === null ? 'files ?' : s.modelCached ? 'already on this computer' : 'downloaded'}) · speed check ${spanText(s.speedCheckMs)}`,
    ...tabLines(s),
    ...(s.rateLimits > 0 ? [`   Google limited previews ${n(s.rateLimits)} ${s.rateLimits === 1 ? 'time' : 'times'}, ${spanText(s.rateLimitWaitMs)} waited`] : []),
    ...((s.networkWaits ?? 0) > 0 ? [`   Waited for the network ${n(s.networkWaits ?? 0)} ${s.networkWaits === 1 ? 'time' : 'times'}, ${spanText(s.networkWaitMs ?? 0)} in all`] : []),
    `   Detail ${s.detail ?? '?'}${s.measuredPhotosPerSecond === null ? '' : ` (speed check measured ${s.measuredPhotosPerSecond.toFixed(1)} photos/s)`} · full speed ${onOff(s.fullSpeedNow)} (${onOff(s.fullSpeedAtStart)} at start) · graphics: ${s.graphics ?? 'unknown'}`,
  ];
}

function runLines(run: RunEntry, number: number): string[] {
  const spanMs = run.atMs - run.startedAtMs;
  return [
    `${number}. ${run.stats.stage} · ${when(run.startedAtMs)} to ${when(run.atMs)} (${spanText(spanMs)}) · ${run.outcome} · version ${run.version}`,
    ...(run.stats.stage === 'library read' ? scanRunLines(run.stats) : analysisRunLines(run.stats, spanMs)),
  ];
}

/** "review.js · renderGrid at 12,345": a script, as precisely as the browser said. */
function scriptPlace(s: FrameScript): string {
  const where = [s.file || 'no file', s.fn || null, s.at === null ? null : `at ${n(s.at)}`].filter((p) => p !== null).join(' · ');
  return `${where}: ${spanText(s.durationMs)}${s.layoutMs > 0 ? ` (forced layout ${spanText(s.layoutMs)})` : ''}${s.invoker ? `, started by ${s.invoker}` : ''}`;
}

function freezeLines(f: FreezeEntry, number: number): string[] {
  const how = f.seenBy === 'page'
    ? `froze ${spanText(f.durationMs)}, seen by the page (${n(f.frames)} ${f.measuredBy === 'long tasks' ? 'long tasks' : 'long frames'} of 1 s or more)`
    : f.ending === 'closed frozen' ? `stopped answering, then went away still frozen after ${spanText(f.durationMs)} (Exit page, or closed)`
      : f.ending === 'still frozen' ? `stopped answering, still frozen after ${spanText(f.durationMs)}`
        : `stopped answering for ${spanText(f.durationMs)}, seen by the service worker`;
  const scripts = f.seenBy === 'service worker' ? []
    : f.measuredBy === 'long tasks' ? ['   This browser does not say which scripts ran.']
      : f.scripts.length === 0 ? ['   None of this page’s scripts ran long: layout, memory clean-up, or another page of the extension sharing its process.']
        : ['   Scripts, the longest first:', ...f.scripts.map((s) => `     ${scriptPlace(s)}`)];
  return [
    `${number}. ${when(f.atMs)} · version ${f.version} · ${f.surface} · ${how} · library ${f.libraryPhotos === null ? 'not read yet' : `${n(f.libraryPhotos)} photos`}`,
    ...scripts,
  ];
}

function previewLines(p: PreviewEntry, number: number): string {
  return `${number}. ${when(p.atMs)} · version ${p.version} · ${p.surface} · ${n(p.count)} previews · typical ${spanText(p.typicalMs)} · slowest tenth ${spanText(p.slowMs)} · slowest ${spanText(p.slowestMs)} · up to ${n(p.mostAtOnce)} at once${p.failed > 0 ? ` · ${n(p.failed)} failed` : ''}`;
}

/** The text Copy diagnostics copies. */
export function diagnosticsText(input: DiagnosticsInput): string {
  const days = Math.round(PROBLEM_MAX_AGE_MS / 86_400_000);
  return [
    `Photo Cleaner ${input.version} · diagnostics copied ${when(input.nowMs)}`,
    'Without photos, album names or account details. Answers from Google are described by their structure only: "key:44" is an ID of 44 characters, "s:12" a text of 12, "n" a large number.',
    '',
    'Scan',
    ...scanLines(input.scan),
    ...analysisLines(input.analysis),
    '',
    'Protection',
    ...(input.report === null ? ['No protection report (no finished scan, or still being worked out).'] : [...input.report.copyText.split('\n'), ...input.report.diagnosticLines]),
    '',
    input.problems.length === 0
      ? `Problems: none in the last ${days} days.`
      : `Problems, newest first (${input.problems.length}; the last ${MAX_PROBLEMS} of ${days} days are kept):`,
    ...input.problems.flatMap((problem, i) => problemLines(problem, i + 1)),
    '',
    input.runs.length === 0
      ? `Runs: none in the last ${days} days.`
      : `Recent runs, the latest first (${input.runs.length}; the last ${MAX_RUNS} of ${days} days are kept):`,
    ...input.runs.flatMap((run, i) => runLines(run, i + 1)),
    '',
    input.freezes.length === 0
      ? `Freezes: none in the last ${days} days.`
      : `Freezes of a second or more, newest first (${input.freezes.length}; the last ${MAX_FREEZES} of ${days} days are kept):`,
    ...input.freezes.flatMap((freeze, i) => freezeLines(freeze, i + 1)),
    '',
    input.previews.length === 0
      ? `Preview loading: nothing timed in the last ${days} days.`
      : `Preview loading, newest first, from asking Google Photos to having the preview (${input.previews.length}; the last ${MAX_PREVIEW_SUMMARIES} of ${days} days are kept):`,
    ...input.previews.map((p, i) => previewLines(p, i + 1)),
    '',
    usageLine(input.usageAnswer, input.usageConfigured),
  ].join('\n');
}
