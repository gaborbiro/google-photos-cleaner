// What the user reads when Google Photos answers in a way Photo Cleaner can't use. Photo Cleaner
// talks to Google Photos the way Google's own web page does, through requests Google doesn't
// document and can change at any time. When an answer doesn't fit, everything stops before anything
// is changed and says so plainly; the technical details go to the console and the problem log
// (problemLog.ts), which the user can copy into a problem report (Copy diagnostics).

import { GOOGLE_READ_REQUEST_IDS, type ErrorKind, type OpError } from '../../shared/protocol';
import { scrubbed } from '../../shared/scrub';
import { SourceError } from '../scan/source';
import { checkedDiagnostic, recordProblem } from './problemLog';
import type { GoogleProblemKind, GoogleRequest, GoogleStage, UsageFeature } from './usage';
import { emitUsage } from './usageClient';
import { googleFailureReason } from './failureReason';

/**
 * Google's answer didn't have the shape this version expects (PROTOCOL), or a request no longer fits
 * (BAD_REQUEST, e.g. previews moved to an address it doesn't know): Google Photos changed, or this
 * version has a bug. Waiting won't help; an update will.
 */
export function isIncompatible(kind: ErrorKind): boolean {
  return kind === 'PROTOCOL' || kind === 'BAD_REQUEST';
}

export const INCOMPATIBLE_TEXT =
  "Photo Cleaner no longer understands Google Photos' answers; Google may have changed something. " +
  'It stopped to be safe, and nothing in your library was changed. Check for a Photo Cleaner update, then try again.';

/** Google keeps answering with an error code Photo Cleaner doesn't know. */
export function refusedText(what: string, code: number | null): string {
  return `Google Photos keeps refusing to send your ${what}${code === null ? '' : ` (code ${code})`}. ` +
    'Nothing in your library was changed. Try again later; if it keeps happening, check for a Photo Cleaner update.';
}

export const PREVIEWS_STOPPED_TEXT =
  'Google Photos stopped sending photo previews. Nothing in your library was changed. ' +
  'Resume later; if it keeps happening, check for a Photo Cleaner update.';

/** Under a photo whose preview couldn't be loaded. */
export function previewProblemText(kind: ErrorKind | null): string {
  if (kind === 'NO_PHOTOS_TAB') return 'Preview unavailable: open Google Photos';
  if (kind === 'SESSION') return 'Preview unavailable: Google Photos is signed out';
  if (kind !== null && isIncompatible(kind)) return 'Preview unavailable: Photo Cleaner needs an update';
  return 'Preview unavailable';
}

export const NO_PHOTOS_TAB: OpError = { kind: 'NO_PHOTOS_TAB', message: 'Open photos.google.com, signed in to the account being scanned.' };

/**
 * When no Google Photos tab is signed in to the account, why: of the tabs' failed account checks, the
 * one that tells the user most. A changed answer from Google first (waiting won't help), then a
 * signed-out tab, then any other failure; "open Google Photos" only when no tab answered at all.
 */
export function tabProblem(failures: OpError[]): OpError {
  return failures.find((e) => isIncompatible(e.kind)) ?? failures.find((e) => e.kind === 'SESSION') ?? failures[0] ?? NO_PHOTOS_TAB;
}

/** Where a preview is shown: each tab's grid and its large viewer. */
export type PreviewPlace = 'Duplicates' | 'Duplicates viewer' | 'Search' | 'Search viewer' | 'Categories' | 'Categories viewer';

/**
 * A preview that couldn't be had, in [place]: logs a changed answer from Google (and anything
 * unexpected), and returns what to show for it.
 */
export function previewProblem(place: PreviewPlace, error: unknown): string {
  if (error instanceof SourceError) {
    if (isIncompatible(error.kind)) logGoogleProblem(previewWhere(place), error);
    return previewProblemText(error.kind);
  }
  console.warn(`Photo Cleaner: a preview failed (${place})`, error);
  return previewProblemText(null);
}

/**
 * Where Google changed or refused something: the words for support ([text], e.g. "scan: album list"), and the
 * fixed codes usage statistics send instead (the feature it stopped, and the stage).
 */
export interface GoogleWhere {
  text: string;
  feature: UsageFeature;
  stage: GoogleStage;
}

/** What a scan reads, as it names it (scan/session.ts). */
export type ScanRead = 'session check' | 'library' | 'favourites' | 'archive' | 'Google’s screenshots' | 'album list' | 'album contents';

const SCAN_STAGES: Record<ScanRead, GoogleStage> = {
  'session check': 'account_check',
  library: 'scan_library',
  favourites: 'scan_favourites',
  archive: 'scan_archive',
  'Google’s screenshots': 'scan_screenshots',
  'album list': 'scan_album_list',
  'album contents': 'scan_album_contents',
};
export const scanWhere = (read: ScanRead): GoogleWhere => ({ text: `scan: ${read}`, feature: 'scan', stage: SCAN_STAGES[read] });

const ANALYSIS_STAGES = { 'session check': 'account_check', library: 'analysis_library', preview: 'analysis_preview' } as const satisfies Record<string, GoogleStage>;
export const analysisWhere = (read: keyof typeof ANALYSIS_STAGES): GoogleWhere => ({ text: `analysis: ${read}`, feature: 'analysis', stage: ANALYSIS_STAGES[read] });

// The library read to check a photo left the trash for the library, not for good (googleTrash.ts), counts as the
// trash's reading too: the request (lcxiM, not the trash's zy0IHe) tells them apart.
const TRASH_STAGES = { moveToTrash: 'trash_send', restoreFromTrash: 'trash_restore', list: 'trash_list', library: 'trash_list' } as const satisfies Record<string, GoogleStage>;
export const trashWhere = (request: keyof typeof TRASH_STAGES): GoogleWhere => ({ text: `trash: ${request}`, feature: 'trash', stage: TRASH_STAGES[request] });

/** The popup's and review tab's check of which account a Google Photos tab is signed in to (background/main.ts). */
export const ACCOUNT_CHECK: GoogleWhere = { text: 'account check', feature: 'account', stage: 'account_check' };

const PREVIEW_FEATURES = {
  Duplicates: 'duplicates', 'Duplicates viewer': 'duplicates', Search: 'search', 'Search viewer': 'search', Categories: 'clutter', 'Categories viewer': 'clutter',
} as const satisfies Record<PreviewPlace, UsageFeature>;
export const previewWhere = (place: PreviewPlace): GoogleWhere => ({ text: `${place}: preview`, feature: PREVIEW_FEATURES[place], stage: 'review_preview' });

/** The fixed code for what Google did. */
export function problemKind(error: Pick<OpError, 'kind' | 'maybeGoogleChange'>): GoogleProblemKind {
  if (error.kind === 'PROTOCOL') return 'changed';
  if (error.kind === 'BAD_REQUEST') return 'refused';
  if (error.kind === 'RPC_ERROR') return 'error_code';
  if (error.kind === 'SESSION' && error.maybeGoogleChange) return 'unclear_sign_in';
  return 'other';
}

/**
 * Which request, from the page script's report: a reading one by Google's own name, when it is one of the fixed list;
 * trash_write for the request a trash or restore sent; otherwise none.
 */
export function requestOf(where: GoogleWhere, diagnostic: unknown): GoogleRequest {
  const rpcId = typeof diagnostic === 'object' && diagnostic !== null ? (diagnostic as { rpcId?: unknown }).rpcId : undefined;
  if ((GOOGLE_READ_REQUEST_IDS as readonly unknown[]).includes(rpcId)) return rpcId as GoogleRequest;
  // Only the trash request reports a diagnostic there: its name is kept out of everything but page/trashOps.ts.
  return typeof rpcId === 'string' && (where.stage === 'trash_send' || where.stage === 'trash_restore') ? 'trash_write' : 'none';
}

/** Google's error code, else the HTTP status, else 0: a number in 0–999 (anything else is 0). */
export function statusCodeOf(error: { rpcCode?: number | null; httpStatus?: number | null }): number {
  const code = error.rpcCode ?? error.httpStatus ?? 0;
  return Number.isInteger(code) && code >= 0 && code <= 999 ? code : 0;
}

/**
 * The details behind an INCOMPATIBLE_TEXT or refusedText, for whoever fixes it: saved with the job
 * that stopped, so the user can copy them into a support request. Never photo data.
 */
export interface GoogleProblem {
  /** Which request, e.g. "analysis: preview" or "scan: album list". */
  where: string;
  kind: ErrorKind;
  message: string;
  rpcCode: number | null;
  httpStatus: number | null;
}

/**
 * Logs the details of a changed or refused answer from Google, keeps them in the problem log with
 * what the page script saw of the answer (for Copy diagnostics), and returns the short version for
 * saving with the job. Usage statistics, when the user agreed to them, get only fixed codes: the
 * feature and stage ([where]), what Google did, which request and its status code. [stops]: false when the work goes
 * on without what was asked for (the scan's read of Google's screenshots); then no `feature_failed` is sent.
 */
export function logGoogleProblem(where: GoogleWhere, error: SourceError | OpError, { stops = true }: { stops?: boolean } = {}): GoogleProblem {
  if (stops) emitUsage({ name: 'feature_failed', params: { feature: where.feature, reason: googleFailureReason(error) } });
  const details = {
    feature: where.feature,
    stage: where.stage,
    problem_kind: problemKind({ kind: error.kind, maybeGoogleChange: error.maybeGoogleChange }),
    request: requestOf(where, error.diagnostic),
    status_code: statusCodeOf(error),
  };
  // Once a day for each different problem: an account check that fails is asked again every time the popup opens.
  const day = Math.floor(Date.now() / 86_400_000);
  emitUsage({ name: 'google_problem', params: details }, `google:${Object.values(details).join(':')}:${day}`);
  const problem: GoogleProblem = {
    where: where.text,
    kind: error.kind,
    message: scrubbed(error.message),
    rpcCode: error.rpcCode ?? null,
    httpStatus: error.httpStatus ?? null,
  };
  console.warn(`Photo Cleaner: unexpected answer from Google Photos (${where.text})`, problem);
  const fromSource = error instanceof SourceError;
  recordProblem({
    ...problem,
    request: fromSource ? error.request : null,
    answer: checkedDiagnostic(error.diagnostic),
    stack: null,
  });
  return problem;
}

/**
 * A sign-out that may be Google's change (OpError.maybeGoogleChange), met in [where]: logged and reported as one, while
 * the job waits as for any sign-out and the user is told both (SIGNED_OUT_OR_CHANGED_TEXT). Anything else: nothing.
 */
export function noteUnclearSignIn(where: GoogleWhere, error: SourceError): void {
  if (error.kind === 'SESSION' && error.maybeGoogleChange) logGoogleProblem(where, error);
}

/** "For support: analysis: preview · PROTOCOL · Item with an unexpected mediaKey · code 3 · HTTP 400". */
export function googleProblemLine(problem: GoogleProblem): string {
  return ['For support: ' + problem.where, problem.kind, problem.message,
    ...(problem.rpcCode !== null ? [`code ${problem.rpcCode}`] : []),
    ...(problem.httpStatus !== null ? [`HTTP ${problem.httpStatus}`] : []),
  ].join(' · ');
}
