// What the surfaces show for an account's Scan: plain values, worked out here rather than in the UI.
// A Scan is one job for the user in two stages: reading the photo list (the library scan), then
// analysing the new photos (the analysis, which a finished library scan starts by itself). They
// are saved as two jobs, each resumable; here they become two visible steps with one button.

import { chromeCommandFor } from '../ai/graphics';
import { MODEL_DOWNLOAD_BYTES } from '../ai/model';
import { ALBUMS_READ_TOO_LONG_AGO, SCAN_MAX_AGE_MS, type ReportView } from '../scan/report';
import { diagnosticsText } from './diagnostics';
import { feedbackView, type FeedbackView } from './feedback';
import { count, n } from './format';
import { googleProblemLine } from './googleProblems';
import { albumsReadAtMs, NOT_RESPONDING_TEXT, notResponding, type AnalysisJob, type Job, type JobKind, type ScanJob } from './job';
import { WORK_TABS, type AccountAnswer, type ReviewTab } from './messages';
import type { ReviewSummary } from '../duplicates/reviewStore';
import type { ProtectionChoices } from './preferences';
import type { FreezeEntry, PreviewEntry, ProblemEntry, RunEntry } from './problemLog';
import { ALLOW_ACCESS_LABEL, NO_SITE_ACCESS_WAITING_TEXT } from './siteAccess';
import type { UsageAnswer } from './usage';

/**
 * How an account is named on screen: its email when a Photos tab is signed in to it right
 * now, otherwise the start of its fingerprint (the only thing stored).
 */
export function accountLabel(fingerprint: string, email: string | null): string {
  return email ?? `account ${fingerprint.slice(0, 8)}…`;
}

export type ScanAction = 'start' | 'pause' | 'resume' | 'restart' | 'restart-engine' | 'open-photos' | 'allow-access';

interface ScanSummary {
  /** "Not scanned yet", "Scanning", "Scan paused", "Scan stopped", "Scan complete" or "Scan out of date". */
  title: string;
  /** The status dot beside the title: complete, needs attention (paused, out of date) or stopped; null without one. */
  tone: 'positive' | 'caution' | 'negative' | null;
  /** "Stage 1 of 2 · Reading your photo list: albums"; null when nothing is under way. */
  stage: string | null;
  /** 0–100 for the bar while analysing; null when there is no measure (the photo list's length is unknown up front). */
  percent: number | null;
  /** Reading the photo list: the bar moves without a measure. */
  indeterminate: boolean;
  lines: string[];
  /** Why it is going slower or waiting right now. */
  waiting: string | null;
  /** A retry, a reset or why it stopped; null when all is well. */
  notice: string | null;
  /** "Started 14:02 · last step 14:03" while reading the photo list. */
  timesText: string | null;
  /** restart-engine: the background page stopped responding; a new one carries on. */
  action: ScanAction;
  actionLabel: string;
  /** Which of the two saved jobs the button acts on. */
  target: JobKind;
  /** Whether the protection details belong to this Scan: once its photo list is read (not a previous scan's while reading). */
  protectionKnown: boolean;
  /** For the tab, as on the desktop: "scanning", "needed", "out of date" or "done". */
  tabStatus: 'scanning' | 'paused' | 'needed' | 'out of date' | 'done';
  /** The Full speed switch throughout both scan stages; null when it isn't shown. */
  fullSpeed: boolean | null;
  /** While photos are being analysed, in the review tab: that nobody has to wait for the end to start, one line for each tab that has appeared or is coming (see [analysisHints]). */
  hints: readonly string[];
  /** "Per photo (ms): AI 325 …": where each photo's time goes, behind a speed icon in the review tab; null elsewhere. */
  perPhotoText: string | null;
  /** The finder animation (a magnifier over photos) while photos are analysed, in the review tab. No percentage: the analysis goes newest first, so any number would read as nearly done. */
  animating: boolean;
}

export interface ScanStepView {
  number: 1 | 2;
  title: string;
  description: string;
  /** stalled: running, but its background page stopped responding (see notResponding in job.ts). */
  state: 'pending' | 'running' | 'stalled' | 'paused' | 'failed' | 'complete' | 'stale';
  statusText: string;
  phase: string | null;
  /** "Detail 140", the AI analysis's level of detail: shown quietly beside the protection details' scan times. */
  detailText: string | null;
  /**
   * In the protection details and their copied report: Google's details behind the scan's or the
   * analysis's stop, for a support request ("For support: analysis: preview · PROTOCOL · …").
   */
  supportLines: string[];
  /** On the step itself, while it is stopped: Google's details behind it (the same line), when the protection details can't show them. */
  problemLines: string[];
  /** Whether the step stopped or paused because something went wrong: it then offers Copy diagnostics. */
  diagnostics: boolean;
  lines: string[];
  percent: number | null;
  indeterminate: boolean;
  waiting: string | null;
  notice: string | null;
  /** A warning whose remedy can be done now: the button shown with that warning. */
  noticeAction: { action: ScanAction; actionLabel: string; target: JobKind } | null;
  timesText: string | null;
  fullSpeed: boolean | null;
  hints: readonly string[];
  perPhotoText: string | null;
  animating: boolean;
  protectionKnown: boolean;
}

export interface ScanView extends ScanSummary {
  steps: [ScanStepView, ScanStepView];
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** Calendar days from [a] to [b] in local time: 0 the same day, 1 the day before… */
function daysBetween(a: number, b: number): number {
  const midnight = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  return Math.round((midnight(b) - midnight(a)) / 86_400_000);
}

/** "Checked today 21:40", "Checked yesterday 18:52", "Checked 6 days ago", then the date. */
export function checkedText(finishedAt: number, nowMs: number): string {
  const days = daysBetween(finishedAt, nowMs);
  if (days <= 0) return `Checked today ${clock(finishedAt)}`;
  if (days === 1) return `Checked yesterday ${clock(finishedAt)}`;
  if (days < 30) return `Checked ${days} days ago`;
  return `Checked ${day(finishedAt)}`;
}

function duration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

const NONE = { tone: null, stage: null, percent: null, indeterminate: false, lines: [], waiting: null, notice: null, noticeAction: null, timesText: null, fullSpeed: null, hints: [], perPhotoText: null, animating: false, protectionKnown: false };

/** The Scan tab's title with its status: "Scan (done)". */
export function scanTabTitle(view: ScanView): string {
  return scanTabControl(view) === null ? `Scan (${view.tabStatus})` : 'Scan';
}

/** A running scan shows a pause button on its tab and one the user paused a play button; every other status is told in words. */
export function scanTabControl(view: ScanView): ReviewPageView['scanControl'] {
  if (view.tabStatus === 'scanning' && view.action === 'pause') return { action: 'pause', target: view.target, label: 'Pause scanning' };
  if (view.tabStatus === 'paused' && view.action === 'resume') return { action: 'resume', target: view.target, label: 'Resume scanning' };
  return null;
}

/** The browser tab's title, so the Scan can be followed from any tab: "42% · Scanning · Photo Cleaner". */
export function documentTitle(view: ScanView): string {
  if (view.tabStatus === 'scanning') return view.percent !== null ? `${view.percent}% · Scanning · Photo Cleaner` : 'Scanning… · Photo Cleaner';
  return view.title === 'Scan paused' ? 'Scan paused · Photo Cleaner' : 'Photo Cleaner';
}

/** Where a Scan is shown: the popup or the review tab. */
export type ScanSurface = 'popup' | 'tab';

/** The finished Scan's action: reads the photo list again and analyses the new photos. */
const CHECK_FOR_NEW_PHOTOS = 'Check for new photos';

/** The account's Scan: what it is doing, how far it is and the one button the user needs next. */
export function scanView(scan: ScanJob | null, analysis: AnalysisJob | null, nowMs: number, surface: ScanSurface, shown: ShownTabs = ALL_SHOWN): ScanView {
  const summary = scanSummary(scan, analysis, nowMs, surface, shown);
  return { ...summary, steps: scanSteps(scan, analysis, summary, nowMs) };
}

function scanSummary(scan: ScanJob | null, analysis: AnalysisJob | null, nowMs: number, surface: ScanSurface, shown: ShownTabs): ScanSummary {
  if (scan === null) return { ...NONE, title: 'Not scanned yet', action: 'start', actionLabel: 'Scan library', target: 'library-scan', tabStatus: 'needed' };
  if (scan.status !== 'finished') return readingView(scan, analysis?.fullSpeed ?? false, nowMs);
  const summary: ScanSummary = analysis === null
    ? { ...NONE, title: 'Photos not analysed yet', stage: 'Stage 2 of 2 · Analysing photos', action: 'start', actionLabel: 'Analyse photos', target: 'analysis', tabStatus: 'needed', protectionKnown: true, fullSpeed: false }
    : analysingView(scan, analysis, nowMs, surface, shown);
  // Resuming the analysis on an old photo list would never let anything be trashed: read it again first.
  return staleMidAnalysis(scan, analysis, nowMs)
    ? { ...summary, tone: 'caution', action: 'restart', actionLabel: CHECK_FOR_NEW_PHOTOS, target: 'library-scan', tabStatus: 'out of date' }
    : summary;
}

/** The albums were read in full more than a day ago: the scan no longer proves what is protected. */
function albumsTooOld(scan: ScanJob, nowMs: number): boolean {
  // A scan reads its albums no later than it finishes, so this covers the scan's own age too.
  return nowMs - albumsReadAtMs(scan) > SCAN_MAX_AGE_MS;
}

/** The finished photo list is out of date, as the shared rules say ([albumsTooOld]). */
function scanStale(scan: ScanJob, nowMs: number): boolean {
  return scan.status === 'finished' && albumsTooOld(scan, nowMs);
}

/** The photo list is out of date and the analysis is neither running nor finished: the next step is a fresh read. */
function staleMidAnalysis(scan: ScanJob | null, analysis: AnalysisJob | null, nowMs: number): boolean {
  return scan !== null && scanStale(scan, nowMs) && (analysis === null || (analysis.status !== 'running' && analysis.status !== 'finished'));
}

/**
 * Step 1's notice when its photo list is out of date and the analysis stopped part way: the next step is a fresh read.
 * A finished Scan that is merely old says nothing: the tabs show it as it was, and the trash queue checks for new
 * photos by itself before it trashes anything (decided 2026-12-12: users waited on the warning for nothing).
 */
const STALE_MID_ANALYSIS_TEXT =
  `Out of date, so nothing can be trashed yet: ${ALBUMS_READ_TOO_LONG_AGO}. The “Check for new photos” button reads your photos and every album again; the analysis then carries on where it was.`;

/**
 * The button of a stage that waits for Google Photos: Allow access when Photo Cleaner may no longer use
 * photos.google.com (its [notice] says so), else Open Google Photos.
 */
function waitingForPhotos(notice: string | null): { action: ScanAction; actionLabel: string } {
  return notice === NO_SITE_ACCESS_WAITING_TEXT
    ? { action: 'allow-access', actionLabel: ALLOW_ACCESS_LABEL }
    : { action: 'open-photos', actionLabel: 'Open Google Photos' };
}

/** Stage 1: reading the photo list (the library scan). */
function readingView(scan: ScanJob, fullSpeed: boolean | null, nowMs: number): ScanSummary {
  const p = scan.progress;
  const base = {
    ...NONE,
    fullSpeed,
    stage: 'Stage 1 of 2 · Reading your photo list',
    lines: [
      `Library: ${count(p.libraryEntries, 'entry', 'entries')}` + (p.libraryReachedMs !== null ? `, reached photos from ${day(p.libraryReachedMs)}` : ''),
      `Favourite photos: ${count(p.favouriteEntries, 'entry', 'entries')}`,
      `Archived photos: ${count(p.archiveEntries, 'entry', 'entries')}`,
      // Jobs saved before Google's screenshots were read don't have the count.
      ...(p.googleScreenshotEntries === undefined ? [] : [`Google’s screenshots: ${count(p.googleScreenshotEntries, 'entry', 'entries')}`]),
      `Albums: ${n(p.albumsRead)} of ${n(p.albumsListed)} read` + (p.albumsFailed > 0 ? `, ${n(p.albumsFailed)} could not be read` : ''),
    ],
    notice: p.notice,
    timesText: `Started ${clock(scan.startedAtMs)} · last step ${clock(scan.updatedAtMs)}`,
    target: 'library-scan' as const,
  };
  switch (scan.status) {
    case 'running':
      if (notResponding(scan, nowMs)) return { ...base, ...NOT_RESPONDING };
      return { ...base, title: 'Scanning', indeterminate: true, action: 'pause', actionLabel: 'Pause', tabStatus: 'scanning' };
    case 'paused':
      if (scan.resumeWhenPhotosOpen === true) return { ...base, title: 'Scan paused', tone: 'caution', ...waitingForPhotos(p.notice), tabStatus: 'paused' };
      return { ...base, title: 'Scan paused', tone: 'caution', action: 'resume', actionLabel: 'Resume', tabStatus: 'paused' };
    default:
      return { ...base, title: 'Scan stopped', tone: 'negative', action: 'restart', actionLabel: 'Start a new scan', tabStatus: 'needed' };
  }
}

/** Said beside the analysis while it runs (2026-12-27): the review tabs work on what is analysed so far, and more joins as it goes. */
export const DUPLICATES_COMING_HINT = 'We’ll show Duplicates as soon as we find some. Photos are looked through newest first.';
export const START_NOW_HINT = 'You don’t have to wait. Start reviewing Duplicates now: photos are looked through newest first, so more turns up as it goes.';
export const CLUTTER_HINT = 'Clutter is ready to look at too. It may shift a little while the rest is analysed.';

/** Which of the work tabs that have something to say about the analysis have appeared (tabReveal.ts). */
export interface ShownTabs {
  duplicates: boolean;
  clutter: boolean;
}
const ALL_SHOWN: ShownTabs = { duplicates: true, clutter: true };

/** What the Scan tab says while photos are analysed: one line about Duplicates (coming, or ready), one about Clutter once it is there. */
export function analysisHints(shown: ShownTabs): readonly string[] {
  return [shown.duplicates ? START_NOW_HINT : DUPLICATES_COMING_HINT, ...(shown.clutter ? [CLUTTER_HINT] : [])];
}

/** Stage 2: analysing the new photos; once done, the Scan is up to date. */
function analysingView(scan: ScanJob, job: AnalysisJob, nowMs: number, surface: ScanSurface, shown: ShownTabs): ScanSummary {
  const p = job.progress;
  if (job.status === 'finished') {
    const finishedAt = scan.finishedAtMs ?? job.updatedAtMs;
    // However old: the tabs show it as it was, and the trash queue checks for new photos before trashing (STALE_MID_ANALYSIS_TEXT).
    return {
      ...NONE,
      protectionKnown: true,
      title: 'Scan complete',
      tone: 'positive',
      lines: [
        // No total here: under "Find duplicates and clutter" it read as the number of photos found (the user, 2026-12-31).
        'Ready to review' + (p.failed > 0 ? ` · ${count(p.failed, 'photo', 'photos')} could not be read (tried again next time)` : ''),
        checkedText(finishedAt, nowMs),
      ],
      notice: null,
      // A repeat Scan only re-reads the list of photos (minutes) and analyses the new ones; nothing is analysed twice.
      action: 'restart',
      actionLabel: CHECK_FOR_NEW_PHOTOS,
      target: 'library-scan',
      tabStatus: 'done',
    };
  }
  // The bar fills once for the model download (only the first time: then it moves without a measure while the
  // model is got ready from this computer). Analysing photos has none (2026-12-27): it goes newest first, so "42%" or
  // "at 2019" would read as nearly done when it is not; the count of photos looked at says how far it has got.
  const percent = p.stage === 'model' ? p.modelPercent : null;
  const lines: string[] = [];
  if (p.stage === 'model') {
    lines.push(p.modelPercent !== null
      ? `Downloading the AI model (once): ${p.modelPercent}% of about ${Math.round(MODEL_DOWNLOAD_BYTES / 1e7) * 10} MB`
      : 'Getting the AI model ready on the graphics card (about 10–20 s)…');
  }
  // One line (the user, 2026-12-27): the photos looked at, their share of this run's new photos (a number, not a bar) and the speed.
  const checked = p.newPhotos ? `${count(p.newAnalysed, 'photo', 'photos')} checked` : null;
  const share = p.stage === 'analysing' && p.newPhotos ? `${Math.floor((p.newAnalysed * 100) / p.newPhotos)}% · ` : '';
  const speed = job.status === 'running' && p.photosPerSecond !== null ? `${share}${p.photosPerSecond.toFixed(1)} photos a second` : null;
  const failed = p.newPhotos && p.failed > 0 ? `${n(p.failed)} could not be fetched (tried again next time)` : null;
  const progress = [checked, speed, failed].filter((part) => part !== null).join(' · ');
  if (progress !== '') lines.push(progress);
  // Where each photo's time goes: only in the review tab, which has room for it, and behind a small speed icon there.
  let perPhotoText: string | null = null;
  if (surface === 'tab' && job.status === 'running' && p.perPhotoMs !== null) {
    const t = p.perPhotoMs;
    const ms = (value: number) => Math.round(value);
    // The AI's steps run side by side, so they don't add up to its time; each shows on its own.
    const steps = t.fingerprint === undefined || t.faces === undefined ? '' : ` (fingerprint ${ms(t.fingerprint)} · faces ${ms(t.faces)}, side by side)`;
    perPhotoText = `Per photo (ms): AI ${ms(t.ai)}${steps} · preview ${ms(t.preview)} · save ${ms(t.save)} · gentle ${ms(t.pace)} · other ${ms(t.other)}`;
  }
  const base = {
    ...NONE,
    protectionKnown: true,
    stage: `Stage 2 of 2 · ${ANALYSIS_PHASES[p.stage ?? 'analysing']}`,
    percent,
    // (The speed check's verdict isn't shown: the live speed and time left say it better.)
    lines,
    perPhotoText,
    notice: p.notice,
    target: 'analysis' as const,
    fullSpeed: job.fullSpeed,
  };
  switch (job.status) {
    case 'running':
      if (notResponding(job, nowMs)) return { ...base, ...NOT_RESPONDING };
      return {
        ...base, title: 'Scanning', indeterminate: p.stage === 'model' && p.modelPercent === null, waiting: p.waiting, action: 'pause', actionLabel: 'Pause', tabStatus: 'scanning',
        hints: surface === 'tab' && p.stage === 'analysing' ? analysisHints(shown) : [], animating: surface === 'tab' && p.stage === 'analysing',
      };
    case 'paused':
      if (job.resumeWhenPhotosOpen === true) return { ...base, title: 'Scan paused', tone: 'caution', ...waitingForPhotos(p.notice), tabStatus: 'paused' };
      return { ...base, title: 'Scan paused', tone: 'caution', action: 'resume', actionLabel: 'Resume', tabStatus: 'paused' };
    default:
      return { ...base, title: 'Scan stopped', tone: 'negative', action: 'restart', actionLabel: 'Try again', tabStatus: 'needed' };
  }
}

const ANALYSIS_PHASES = { model: 'Getting the AI model ready', 'speed-check': 'Checking this computer’s speed', analysing: 'Analysing photos' };
const STEP_STATUS = { pending: 'Not started', running: 'In progress', stalled: 'Not responding', paused: 'Paused', failed: 'Stopped', complete: 'Complete', stale: 'Needs a refresh' };

/** A running stage whose background page stopped responding: say so, and offer to start a new one. */
const NOT_RESPONDING = {
  title: 'Scan not responding', tone: 'negative', notice: NOT_RESPONDING_TEXT, indeterminate: false, waiting: null,
  action: 'restart-engine', actionLabel: 'Restart', tabStatus: 'needed',
} as const;

/** Keep the completed library report visible while analysis works, and never show old results as a new run's. */
function scanSteps(scan: ScanJob | null, analysis: AnalysisJob | null, summary: ScanSummary, nowMs: number): [ScanStepView, ScanStepView] {
  const libraryReady = scan?.status === 'finished';
  // Only when the analysis stopped part way on an old photo list ([STALE_MID_ANALYSIS_TEXT]); an old finished Scan is complete.
  const stale = staleMidAnalysis(scan, analysis, nowMs);
  const scanStalled = scan !== null && notResponding(scan, nowMs);
  const libraryState = stale ? 'stale' : scanStalled ? 'stalled' : scan?.status === 'finished' ? 'complete' : scan?.status ?? 'pending';
  const analysisReady = libraryReady && analysis !== null;
  const analysisStalled = analysisReady && notResponding(analysis, nowMs);
  const analysisState = analysisReady ? (analysis.status === 'finished' ? 'complete' : analysisStalled ? 'stalled' : analysis.status) : 'pending';
  const library = scan ? readingView(scan, false, nowMs) : null;
  const detail = analysis?.progress.detail;
  const detailText = detail !== undefined && detail !== null ? `Detail ${detail}` : null;
  const supportLines = [scan?.progress.googleProblem, analysis?.progress.googleProblem]
    .filter((problem) => problem !== undefined && problem !== null)
    .map(googleProblemLine);
  const scanStopped = scan !== null && stoppedByProblem(scan);
  const analysisStopped = analysisReady && stoppedByProblem(analysis);
  const summaryAction = { action: summary.action, actionLabel: summary.actionLabel, target: summary.target };
  return [
    {
      ...NONE,
      number: 1,
      title: 'Read your library',
      description: 'Count your photos and check which ones are protected.',
      state: libraryState,
      statusText: STEP_STATUS[libraryState],
      phase: null,
      detailText,
      supportLines,
      problemLines: scanStopped && !libraryReady ? problemLine(scan) : [],
      diagnostics: scanStopped || scanStalled,
      // Once read, the report supplies the final counts; don't keep the live counters above it.
      lines: libraryReady ? [] : library?.lines ?? [],
      indeterminate: scan?.status === 'running' && !scanStalled,
      notice: stale ? STALE_MID_ANALYSIS_TEXT : scanStalled ? NOT_RESPONDING_TEXT : scan?.progress.notice ?? null,
      noticeAction: summary.target === 'library-scan' && (stale || scan?.resumeWhenPhotosOpen === true) ? summaryAction : null,
      timesText: libraryReady ? checkedText(scan.finishedAtMs ?? scan.updatedAtMs, nowMs) : library?.timesText ?? null,
      protectionKnown: libraryReady,
    },
    {
      ...NONE,
      number: 2,
      title: 'Find duplicates and clutter',
      description: 'Find similar photos and sort out clutter, on this computer.',
      state: analysisState,
      statusText: analysisReady ? STEP_STATUS[analysisState] : scan ? 'Up next' : 'Not started',
      phase: analysisReady && analysis.status !== 'finished' ? ANALYSIS_PHASES[analysis.progress.stage ?? 'analysing'] : null,
      detailText: null,
      supportLines: [],
      // Its line is in step 1's protection details, which are shown by then.
      problemLines: [],
      diagnostics: analysisStopped || analysisStalled,
      lines: analysisReady ? (analysis.status === 'finished' ? [summary.lines[0]] : summary.lines) : [],
      percent: analysisReady ? summary.percent : null,
      indeterminate: analysisReady && summary.indeterminate,
      waiting: analysisReady ? summary.waiting : 'Starts automatically after step 1.',
      notice: analysisStalled ? NOT_RESPONDING_TEXT : analysisReady ? analysis.progress.notice : null,
      noticeAction: summary.target === 'analysis' && analysisReady && analysis.resumeWhenPhotosOpen === true ? summaryAction : null,
      fullSpeed: analysis?.fullSpeed ?? false,
      hints: analysisReady ? summary.hints : [],
      perPhotoText: analysisReady ? summary.perPhotoText : null,
      animating: analysisReady && summary.animating,
    },
  ];
}

/**
 * Stopped, or paused, because something went wrong: not finished, not running, not waiting only
 * for Google Photos to open again, and with a reason to show (the user's own pause has none).
 */
function stoppedByProblem(job: Job): boolean {
  return job.status === 'failed' || (job.status === 'paused' && job.progress.notice !== null && job.resumeWhenPhotosOpen !== true);
}

/** Google's details behind [job]'s stop, as one line; none when it stopped for another reason. */
function problemLine(job: Job): string[] {
  const problem = job.progress.googleProblem;
  return problem ? [googleProblemLine(problem)] : [];
}

/** In the protection details and their copied report, so a support request says which version ran: "Photo Cleaner 0.4.14". */
export function versionLine(version: string): string {
  return `Photo Cleaner ${version}`;
}

/** Whether [step] offers Copy diagnostics: it stopped because of a problem, or its report says nothing can be trashed. */
export function offersDiagnostics(step: ScanStepView, report: ReportView | null | undefined): boolean {
  return step.diagnostics || (step.protectionKnown && report?.tone === 'bad');
}

/** What Copy report copies: the protection report, the version, then Google's details behind a stop, if any. */
export function copyReportText(report: ReportView, step: ScanStepView, version: string): string {
  return [report.copyText, versionLine(version), ...step.supportLines].join('\n');
}

/** A step's protection report, shown once the step knows what is protected and the report is worked out. */
export interface StepReportView {
  report: ReportView;
  /** "Detail 140", beside the scan times. */
  detailText: string | null;
  versionText: string;
  supportLines: string[];
  /** What Copy report copies. */
  copyText: string;
}

export interface ScanCardStepView extends ScanStepView {
  /** The step under way: marked as the current one for screen readers. */
  current: boolean;
  /** Offers Copy diagnostics (see [offersDiagnostics]). */
  diagnosticsOffered: boolean;
  /** Its protection report (summary, warning, folded details); null while there is none to show. */
  report: StepReportView | null;
  /** The terminal command that "Copy Chrome command" copies, beside a notice that explains it (Chrome on Linux without WebGPU); null otherwise. */
  chromeCommand: string | null;
}

export interface ScanCardView extends Omit<ScanView, 'steps'> {
  /** A library never scanned, in the review tab: just the one big button, none of the steps (2026-12-27). */
  firstRun: boolean;
  steps: [ScanCardStepView, ScanCardStepView];
  /** The title's button; not shown when a step's warning carries the same action. */
  actionShown: boolean;
  /**
   * The card's action is highlighted, on the title or in a step's warning, when the user must act for anything to go
   * on. Not for Pause, nor ever for Check for new photos: when trashing needs a fresh check, the trash queue starts it.
   */
  actionPrimary: boolean;
}

/** The Scan card, as drawn in the popup and the review tab, with the protection report of [version]. */
export function scanCardView(scan: ScanJob | null, analysis: AnalysisJob | null, report: ReportView | null | undefined, nowMs: number, surface: ScanSurface, version: string, shown: ShownTabs = ALL_SHOWN): ScanCardView {
  const view = scanView(scan, analysis, nowMs, surface, shown);
  const card = (step: ScanStepView): ScanCardStepView => ({
    ...step,
    current: step.state === 'running',
    diagnosticsOffered: offersDiagnostics(step, report),
    chromeCommand: chromeCommandFor(step.notice),
    report: step.protectionKnown && report
      ? { report, detailText: step.detailText, versionText: versionLine(version), supportLines: step.supportLines, copyText: copyReportText(report, step, version) }
      : null,
  });
  return {
    ...view,
    // Never scanned: just the Scan button, in the tab and the popup, with none of the steps (the user, 2026-12-28).
    firstRun: scan === null,
    steps: [card(view.steps[0]), card(view.steps[1])],
    actionShown: !view.steps.some((step) => step.noticeAction !== null),
    actionPrimary: view.action !== 'pause' && view.actionLabel !== CHECK_FOR_NEW_PHOTOS,
  };
}

/** A copy button's text: its own label, then "Copied" once it has copied. */
export function copyButtonText(copied: boolean, label: string): string {
  return copied ? 'Copied' : label;
}

/**
 * What Copy diagnostics copies, once the problem log and the usage statistics answer have loaded
 * (null until then, when the button can't be pressed yet).
 */
export function diagnosticsCopyText(input: {
  log: { problems: ProblemEntry[]; runs: RunEntry[]; freezes: FreezeEntry[]; previews: PreviewEntry[] } | undefined;
  usageAnswer: UsageAnswer | null | undefined;
  usageConfig: unknown;
  version: string;
  nowMs: number;
  scan: ScanJob | null;
  analysis: AnalysisJob | null;
  report: ReportView | null;
}): string | null {
  const { log, usageAnswer, usageConfig, version, nowMs, scan, analysis, report } = input;
  if (log === undefined || usageAnswer === undefined) return null;
  return diagnosticsText({ version, nowMs, scan, analysis, problems: log.problems, runs: log.runs, freezes: log.freezes, previews: log.previews, report, usageAnswer, usageConfigured: usageConfig !== null });
}

// --- the review tab's page ---

/** The account the review tab shows: the one in its address (a link from another account's row), else the one signed in. */
export function reviewAccount(requested: string | null, signedIn: { fingerprint: string } | null): string | null {
  return requested ?? signedIn?.fingerprint ?? null;
}

/** The review tab was opened again after an erase (its address says "erased"): it starts from nothing and says so. */
export function erasedAddress(search: string): boolean {
  return new URLSearchParams(search).has('erased');
}

/** The review tab's address after an erase: "erased=ai" after the AI data only, "erased=1" after everything. */
export function erasedSearch(erased: 'all' | 'ai'): string {
  return `?erased=${erased === 'ai' ? 'ai' : '1'}`;
}

/** What the review tab says when opened again after an erase (see [erasedAddress]); null otherwise. */
export function erasedNotice(search: string): { title: string; text: string } | null {
  const erased = new URLSearchParams(search).get('erased');
  if (erased === null) return null;
  if (erased === 'ai') {
    return {
      title: 'The AI data has been erased from this computer.',
      text: "Your choices and Photo Cleaner's trash history were kept, and your photos in Google Photos were not touched. Scan your library again, then let the analysis run, to see Duplicates and Clutter again.",
    };
  }
  return {
    title: "Photo Cleaner's data has been erased from this computer.",
    text: 'Your photos in Google Photos were not touched. Scan your library again to start over.',
  };
}

/** The account the review tab's address asks for ("?account=…"); none after an erase, which leaves no account. */
export function addressAccount(search: string): string | null {
  return erasedAddress(search) ? null : new URLSearchParams(search).get('account');
}

export interface OtherAccountRow {
  account: string;
  href: string;
  label: string;
  scanTitle: string;
}

export interface ReviewPageView {
  /** The account whose library this is, as shown: "someone@example.com"; null with no account yet. */
  accountName: string | null;
  /** At the foot of the Settings tab, so the user can tell an update has loaded (see [versionLabel]). */
  versionLabel: string;
  /** Settings' Feedback card: where to write, the email's subject naming the version. */
  feedback: FeedbackView;
  /** The tabs' labels. The Scan tab's carries its status: "Scan (done)". */
  tabLabels: Record<ReviewTab, string>;
  /** The Scan tab's pause or play button, instead of "(scanning)" or "(paused)" in its name; null when the scan is neither running nor paused by the user. */
  scanControl: { action: 'pause' | 'resume'; target: JobKind; label: string } | null;
  /**
   * The work tabs to draw. A library never scanned shows the Scan tab alone: Duplicates, Clutter and Search have nothing to
   * show yet, and the one thing to do is press Scan library (2026-12-27). Everything while the jobs are still loading.
   */
  workTabs: readonly ReviewTab[];
  /** While the analysis runs, how many [REFRESH_EVERY_PHOTOS] it has analysed: Duplicates builds its groups again when it changes. Null when it isn't running. */
  duplicatesStep: number | null;
  /** The analysis is running (Duplicates, Clutter and Search say they are still looking). */
  analysing: boolean;
  /** What the work tabs' appearing reads (tabReveal.ts); null while the jobs are still loading. [firstRun]: never scanned. */
  revealFacts: { firstRun: boolean; analysed: number; analysisFinished: boolean } | null;
  /** The browser tab's title, with the Scan's progress: "42% · Scanning · Photo Cleaner" (see [documentTitle]). */
  documentTitle: string;
  /** While the Scan runs, the browser tab's icon turns, so it shows from any tab. */
  tabIconSpinning: boolean;
  /**
   * Which photos are never trashed, on every work tab, since the choices themselves are in Settings:
   * "Never trashed: favourites and archived photos." Null with no account or while the choices load.
   */
  protectionText: string | null;
  /** The same, as padlocks on the tabs that have them (Search first). */
  protection: ProtectionView | null;
  /** Other accounts scanned on this computer, each a link to its own review. */
  otherAccounts: OtherAccountRow[];
  /**
   * Changes when the duplicate groups must be built again: when a library scan or the analysis
   * finishes (their finish time changes; pausing and progress don't) or the protection choices
   * change. Null while the jobs and the choices are still loading.
   */
  refreshKey: string | null;
  /**
   * The background page is free for work nobody asked for yet (Clutter's categories, worked out before its tab is
   * opened): the jobs have loaded, and no library scan or analysis is running or about to start ([backgroundBusy]).
   */
  backgroundIdle: boolean;
  /**
   * A Google Photos tab signed in to the account shown answers, so previews can be fetched. When it turns true (the
   * user opened Google Photos, or signed in), the work tabs try again the previews that failed meanwhile.
   */
  photosReachable: boolean;
}

/**
 * Duplicates builds its groups again each time this many more photos are analysed, while the analysis runs: about a
 * minute apart at 5 photos a second (the user, 2026-12-27: no need to wait for the end to start).
 */
export const REFRESH_EVERY_PHOTOS = 300;

/** How long after a finished scan the analysis it starts may take to show as running. */
export const ANALYSIS_FOLLOWS_SCAN_MS = 60_000;

/**
 * A library scan or the analysis is running, or a scan has just finished and the analysis it starts (engine/main.ts,
 * "One Scan does both") is not running yet: the two are written one after the other, and a page can read between.
 * A paused job is not busy: it waits for the user or for Google Photos.
 */
export function backgroundBusy(scan: ScanJob | null, analysis: AnalysisJob | null, nowMs: number): boolean {
  if (scan?.status === 'running' || analysis?.status === 'running') return true;
  const scanFinishedAtMs = scan?.status === 'finished' ? scan.finishedAtMs : null;
  return scanFinishedAtMs !== null && analysis !== null && analysis.startedAtMs < scanFinishedAtMs && nowMs - scanFinishedAtMs < ANALYSIS_FOLLOWS_SCAN_MS;
}

/**
 * The version as the review tab shows it, so an update can be seen to have loaded:
 * "v0.4.14", or "v0.4.14 · local build" for one loaded unpacked (see LOCAL_BUILD in version.ts), and
 * "v0.4.14 · local build · b13-code-shape" for one built in a coding agent's worktree (WORKTREE).
 */
export function versionLabel(version: string, localBuild: boolean, worktree: string | null): string {
  if (!localBuild) return `v${version}`;
  return worktree === null ? `v${version} · local build` : `v${version} · local build · ${worktree}`;
}

const PROTECTED_KINDS: { key: keyof ProtectionChoices; name: string }[] = [
  { key: 'favourites', name: 'favourites' },
  { key: 'albums', name: 'photos in an album' },
  { key: 'archived', name: 'archived photos' },
];

/** The protection choices in a line: "Never trashed: favourites, photos in an album and archived photos." */
export function protectionText(choices: ProtectionChoices): string {
  const names = PROTECTED_KINDS.filter((k) => choices[k.key]).map((k) => k.name);
  if (names.length === 0) return 'Favourites, photos in an album and archived photos may all be offered for the trash.';
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Never trashed: ${list}.`;
}

/** One kind of photo on a work tab's protection row: locked while it is never trashed. */
export interface ProtectionLock {
  kind: keyof ProtectionChoices;
  name: string;
  locked: boolean;
}

/** The protection row of a work tab (Search first): a padlock per kind, and what the choices mean as a whole. */
export interface ProtectionView {
  locks: ProtectionLock[];
  /** What the choices mean: "Favourites and archived photos won’t be offered for trashing". */
  text: string;
}

const LOCK_ORDER: { key: keyof ProtectionChoices; name: string; inText: string }[] = [
  { key: 'favourites', name: 'Favourites', inText: 'favourites' },
  { key: 'archived', name: 'Archive', inText: 'archived photos' },
  { key: 'albums', name: 'Albums', inText: 'photos in albums' },
];

export function protectionView(choices: ProtectionChoices): ProtectionView {
  const protectedKinds = LOCK_ORDER.filter((k) => choices[k.key]).map((k) => k.inText);
  const first = protectedKinds[0];
  const list = first === undefined ? '' : protectedKinds.length === 1 ? first : `${protectedKinds.slice(0, -1).join(', ')} and ${protectedKinds[protectedKinds.length - 1]}`;
  return {
    locks: LOCK_ORDER.map(({ key, name }) => ({ kind: key, name, locked: choices[key] })),
    text: first === undefined ? 'All photos can be suggested for trashing' : `${list.charAt(0).toUpperCase()}${list.slice(1)} won’t be offered for trashing`,
  };
}

/** The choices after one kind's padlock is clicked: shut if it was open, open if it was shut. */
export function protectionToggled(view: ProtectionView, kind: keyof ProtectionChoices): ProtectionChoices {
  const choices = { favourites: false, albums: false, archived: false };
  for (const l of view.locks) choices[l.kind] = l.kind === kind ? !l.locked : l.locked;
  return choices;
}

export function reviewPageView(input: {
  selected: string | null;
  signedIn: { fingerprint: string; email: string | null } | null;
  jobs: Job[];
  scan: ScanJob | null | undefined;
  analysis: AnalysisJob | null | undefined;
  choices: ProtectionChoices | undefined;
  nowMs: number;
  version: string;
  localBuild: boolean;
  /** The worktree a local build comes from (WORKTREE in version.ts): it leads the tab's title, so side-by-side builds can be told apart. */
  worktree: string | null;
}): ReviewPageView {
  const { selected, signedIn, jobs, scan, analysis, choices, nowMs, version, localBuild, worktree } = input;
  const emailOf = (account: string) => (signedIn?.fingerprint === account ? signedIn.email : null);
  const analysisOf = (account: string) => jobs.find((j): j is AnalysisJob => j.kind === 'analysis' && j.account === account) ?? null;
  const shown = selected !== null && scan !== undefined && analysis !== undefined ? scanView(scan, analysis, nowMs, 'tab') : null;
  return {
    accountName: selected === null ? null : accountLabel(selected, emailOf(selected)),
    versionLabel: versionLabel(version, localBuild, worktree),
    feedback: feedbackView(version),
    tabLabels: { scan: shown ? scanTabTitle(shown) : 'Scan', duplicates: 'Duplicates', categories: 'Clutter', search: 'Search', settings: 'Settings' },
    scanControl: shown ? scanTabControl(shown) : null,
    workTabs: selected !== null && scan === null ? ['scan'] : WORK_TABS,
    revealFacts: selected === null || scan === undefined || analysis === undefined ? null : { firstRun: scan === null, analysed: analysis?.progress.analysed ?? 0, analysisFinished: analysis?.status === 'finished' },
    analysing: analysis?.status === 'running',
    duplicatesStep: analysis?.status === 'running' ? Math.floor(analysis.progress.analysed / REFRESH_EVERY_PHOTOS) : null,
    documentTitle: (worktree === null ? '' : `${worktree} · `) + (shown ? documentTitle(shown) : 'Photo Cleaner'),
    tabIconSpinning: shown?.tabStatus === 'scanning',
    protectionText: selected === null || choices === undefined ? null : protectionText(choices),
    protection: selected === null || choices === undefined ? null : protectionView(choices),
    otherAccounts: jobs
      .filter((j): j is ScanJob => j.kind === 'library-scan' && j.account !== selected)
      .map((j) => ({
        account: j.account,
        href: `?account=${encodeURIComponent(j.account)}`,
        label: accountLabel(j.account, emailOf(j.account)),
        scanTitle: scanView(j, analysisOf(j.account), nowMs, 'tab').title,
      })),
    refreshKey: scan === undefined || analysis === undefined || choices === undefined ? null
      : `${scan?.finishedAtMs ?? '-'}:${analysis?.finishedAtMs ?? '-'}:${JSON.stringify(choices)}`,
    backgroundIdle: selected !== null && scan !== undefined && analysis !== undefined && !backgroundBusy(scan, analysis, nowMs),
    photosReachable: selected !== null && signedIn?.fingerprint === selected,
  };
}

// --- the popup ---

export interface SurfaceView {
  /**
   * `opening`: the popup has just opened Google Photos behind it, and waits to hear who is signed in;
   * `looking`: still asking which account is signed in (at most a few seconds); `no-photos`: no Google
   * Photos tab is open; `problem`: no account can be told (a tab is asleep, not responding or signed
   * out, or the extension itself did not answer); `account`: signed in to [account]. [problemText]
   * says why there's no account.
   */
  state: 'looking' | 'opening' | 'no-photos' | 'problem' | 'account';
  problemText: string | null;
  account: string | null;
  /** The account signed in to Google Photos, as shown: "someone@example.com". */
  accountName: string | null;
  /**
   * The popup offers Open Google Photos (which brings the Photos tab forward, or opens one behind it): whenever
   * the answer came without an account. Not while looking, which ends within seconds, so the button
   * doesn't flash up each time the popup opens.
   */
  offerPhotos: boolean;
  /**
   * The popup offers Allow access to Google Photos, in place of Open Google Photos: Photo Cleaner may no longer
   * use photos.google.com (shared/siteAccess.ts), so opening it would not help.
   */
  offerAccess: boolean;
}

/** [opening]: Google Photos is being opened; until that ends, only an account or missing access is news. */
export function surfaceView(answer: AccountAnswer | undefined, opening = false): SurfaceView {
  const none = { problemText: null, account: null, accountName: null, offerAccess: false };
  if (answer === undefined) return { ...none, state: 'looking', offerPhotos: false };
  if (answer.account) {
    const { fingerprint, email } = answer.account;
    return { ...none, state: 'account', account: fingerprint, accountName: accountLabel(fingerprint, email), offerPhotos: false };
  }
  if (answer.noSiteAccess === true) return { ...none, state: 'problem', problemText: answer.problem, offerPhotos: false, offerAccess: true };
  if (opening) return { ...none, state: 'opening', offerPhotos: false };
  return { ...none, state: answer.photosTabOpen === false ? 'no-photos' : 'problem', problemText: answer.problem, offerPhotos: true };
}

/** The popup's one button to the review tab: what it says, and which tab it opens there. */
export interface LaunchButton {
  text: string;
  /** null: the tab last open there (Scan the first time). */
  tab: ReviewTab | null;
}

/**
 * "Open in tab" until there is something to clean: groups wait, or an analysis has finished (so Clutter and Search have
 * their photos). Then "Review my photos": it says a look, not that pressing it cleans anything, and not how many
 * groups wait, which only discouraged (the user, 2026-12-31).
 *
 * It opens Duplicates while groups are known to wait, otherwise the tab last open there: nothing to review yet, or the
 * last count may be wrong (a scan or analysis finished since, the scan is out of date so nothing can be offered, or the
 * protection choices changed). The Scan tab's title says when the scan needs doing.
 */
export function launchButton(summary: ReviewSummary | null, scan: ScanJob | null | undefined, analysis: AnalysisJob | null | undefined, choices: ProtectionChoices | undefined, nowMs: number): LaunchButton {
  const somethingToClean = (summary?.groupsToReview ?? 0) > 0 || analysis?.status === 'finished';
  const text = somethingToClean ? 'Review my photos' : 'Open in tab';
  const toLast: LaunchButton = { text, tab: null };
  if (!summary || summary.groupsToReview === 0 || !scan || scan.finishedAtMs === null || choices === undefined) return toLast;
  if (scan.finishedAtMs > summary.atMs || (analysis?.finishedAtMs ?? 0) > summary.atMs) return toLast;
  if (albumsTooOld(scan, nowMs)) return toLast;
  if (JSON.stringify(choices) !== JSON.stringify(summary.protection)) return toLast;
  return { text, tab: 'duplicates' };
}
