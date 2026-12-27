// Optional usage statistics. Only this closed vocabulary may leave the computer.
import { GOOGLE_READ_REQUEST_IDS } from '../../shared/protocol';
import type { Job } from './job';

// The Clutter tab is called "categories" in the code; usage says clutter, as users see it (since 0.6.17.4).
/** 'panel' was Chrome's side panel, removed after 0.6.21.10: kept, as GA has received it, but no longer sent. */
const surfaces = ['popup', 'panel', 'review', 'scan', 'duplicates', 'clutter', 'search', 'settings'] as const;
/** 'account': the popup's and panel's check of which account Google Photos is signed in to. */
const features = ['scan', 'analysis', 'duplicates', 'clutter', 'search', 'trash', 'engine', 'account'] as const;
const sources = ['duplicates', 'search', 'clutter'] as const;
/**
 * The ids of the categories and tags the Categories tab shows (search/clutterAxes.ts' AXIS_LIST without its
 * counter-forms, and Hard to say): our own words, never the user's. test/app/categories.test.ts checks they are what
 * the tab shows, so a list change must change them too.
 */
export const CATEGORY_IDS = [
  'receipts', 'documents', 'cards', 'whiteboards', 'notes', 'parking', 'signs', 'menus', 'tickets', 'products', 'homeitems', 'rooms', 'groceries', 'parcels',
  'codes', 'readings', 'repairs', 'memes', 'people', 'children', 'celebrations', 'animals', 'journeys', 'views', 'landmarks', 'hobbies', 'memories',
  'food', 'plants', 'vehicles', 'clothes', 'health', 'medical', 'buildings', 'custom-architecture-and-interiors', 'carparks', 'shops', 'eating',
  'transport', 'travel', 'heritage', 'nature', 'occasions', 'adventures', 'home', 'streets', 'work', 'hospitals', 'closeup', 'screenshots',
  'accidental', 'hard-to-say',
] as const;
/**
 * Why a feature failed (feature_failed): the complete fixed list, worked out by shared/failureReason.ts from the
 * error's type and, on the computer only, its message. Each says something different to look at; 'other' is only
 * what fits none of them. A failure that keeps coming up as 'other' gets a reason of its own: add it here, in
 * failureReason.ts and in docs/usage-events.md ("Failure reasons"). Before 0.6.17.5 'other' was 'unknown'.
 */
export const FAILURE_REASONS = [
  // Google Photos (the page script's ErrorKind)
  'photos_closed', 'signed_out', 'unclear_sign_in', 'rate_limit', 'google_error', 'google_changed', 'preview_unavailable',
  // Photo Cleaner's access to photos.google.com was taken away (shared/siteAccess.ts; since 0.6.19.3)
  'no_site_access',
  // The connection
  'network', 'timeout',
  // The browser
  'storage', 'storage_full', 'out_of_memory', 'too_big', 'extension_updated', 'messaging', 'aborted',
  // The AI model or the graphics card
  'model',
  // The browser has no WebGPU at all, or has it but offers no graphics card (ai/graphics.ts; since 0.6.22.3). Before, 'model'.
  'no_webgpu', 'no_graphics_card',
  // Photo Cleaner itself: one of its checks refused the data, a mistake in its code, its background page didn't start
  'check_failed', 'code_error', 'not_started',
  'other',
] as const;
/**
 * The operating system family (graphics_unavailable), as ai/graphics.ts' osCode names it from what the browser says its
 * platform is: a fixed list, never the version or the device. `unknown`: the browser didn't say.
 */
export const OS_CODES = ['linux', 'win', 'mac', 'cros', 'android', 'other', 'unknown'] as const;
/** Why a scan or analysis paused (job_paused): the person, or what stopped it. */
export const PAUSE_REASONS = ['user', 'other_account', 'not_scanned', ...FAILURE_REASONS] as const;
/** Why a feature can't go on (feature_blocked): a state the person can change. */
const BLOCKED_REASONS = ['user', 'photos_closed', 'signed_out', 'stale_scan', 'unfinished_scan', 'not_scanned', 'protection', 'gentle', 'launch'] as const;
const durations = ['under_10s', '10s_1m', '1m_5m', '5m_30m', '30m_2h', '2h_8h', '8h_plus', 'unknown'] as const;
/**
 * Where Google changed or refused something (shared/googleProblems.ts): the scan's listings, the analysis's library
 * and previews, previews in the review tabs, the trash's sending, restoring and listing, and the account check.
 */
export const GOOGLE_STAGES = [
  'scan_library', 'scan_favourites', 'scan_archive', 'scan_screenshots', 'scan_album_list', 'scan_album_contents',
  'analysis_library', 'analysis_preview', 'review_preview', 'trash_send', 'trash_restore', 'trash_list', 'account_check',
] as const;
/**
 * What Google did: `changed` an answer's shape (PROTOCOL), `refused` a request that no longer fits (BAD_REQUEST),
 * answered with an `error_code` Photo Cleaner doesn't know (RPC_ERROR); `unclear_sign_in`: its page lost the session
 * values and nothing else on it says whether it is signed in (page/rpc.ts); `other` for anything else.
 */
export const GOOGLE_PROBLEM_KINDS = ['changed', 'refused', 'error_code', 'unclear_sign_in', 'other'] as const;
/**
 * Which request: Google's own name for a reading one ([GOOGLE_READ_REQUEST_IDS]), trash_write for trashing or restoring
 * (its name stays in page/trashOps.ts alone), or none (a preview, the page's session values).
 */
const googleRequests = [...GOOGLE_READ_REQUEST_IDS, 'trash_write', 'none'] as const;
/** Where a page froze: the popup, the panel, the review tab's tab (as surface_view names it) or the background page. */
export const FREEZE_SURFACES = [...surfaces, 'engine'] as const;
/**
 * How long a freeze lasted (page_froze): a page is frozen from 1 s. closed_frozen: the page went away while frozen
 * (Exit page, or closed), so how long it would have lasted is unknown.
 */
export const FREEZE_DURATIONS = ['1s_5s', '5s_30s', '30s_plus', 'closed_frozen'] as const;
/** Who saw the freeze: the page itself once it could run again (its long frames), or the service worker (its beats stopped). */
export const FREEZE_SEEN_BY = ['page', 'service_worker'] as const;
/**
 * What ran during a freeze the page saw: `ours`, Photo Cleaner's own script in that page; `none`, no script of that
 * page (layout, garbage collection, or another page of the extension sharing its process, such as the background
 * page); `unknown` when the browser can't say (no Long Animation Frames, or the service worker's heartbeat).
 */
export const FREEZE_SCRIPTS = ['ours', 'none', 'unknown'] as const;
/** The tabs that show previews of photos (preview_speed). */
export const PREVIEW_SURFACES = ['duplicates', 'clutter', 'search'] as const;
/** How long a preview took, from asking Google Photos for it to having it. */
export const PREVIEW_SPEEDS = ['under_250ms', '250ms_1s', '1s_3s', '3s_10s', '10s_plus'] as const;
/** The most previews being fetched at once, in the whole review tab. */
export const PREVIEWS_AT_ONCE = ['1', '2_6', '7_20', '21_plus'] as const;
/** A whole number in this range: the only kind of number a parameter may carry. */
interface Code { readonly min: number; readonly max: number }
/** An HTTP status or Google's error code; 0 when there is neither. */
const statusCode: Code = { min: 0, max: 999 };
const schema = {
  usage_enabled: {},
  surface_view: { surface: surfaces },
  surface_engagement: { surface: surfaces },
  surface_ready: { surface: ['panel', 'review'] },
  surface_open_requested: { source_surface: surfaces, target_surface: ['panel', 'review'] },
  surface_open_result: { source_surface: surfaces, target_surface: ['panel', 'review'], result: ['accepted', 'failed'] },
  scan_requested: { attempt_kind: ['initial', 'refresh'] },
  scan_started: {},
  scan_finished: { duration_bucket: durations },
  analysis_started: { work_kind: ['new_work', 'no_work'] },
  model_load_started: { feature: ['analysis', 'search'] },
  model_ready: { feature: ['analysis', 'search'], duration_bucket: durations },
  analysis_progress: { milestone: ['first', '25', '50', '75'] },
  analysis_finished: { result: ['complete', 'with_skips', 'no_work'], duration_bucket: durations },
  /** The AI failed after real progress and the analysis started afresh on its own (ai/analysis.ts): not a feature_failed. */
  analysis_restarted: {},
  /** Duplicates, shown, has built its queue; `blocked_reason` says why it is blocked, `none` when it isn't. */
  duplicates_ready: { state: ['usable', 'empty', 'blocked'], blocked_reason: ['none', 'not_scanned', 'unfinished_scan'] },
  /** The Clutter tab, shown, has sorted the photos: usable when a "Probably clutter" category has photos. */
  clutter_ready: { state: ['usable', 'empty', 'blocked'] },
  review_progress: { milestone: ['1', '10', '50'], decision: ['approve', 'keep', 'later'] },
  search_submitted: { search_kind: ['text', 'like', 'examples'] },
  search_results: { search_kind: ['text', 'like', 'examples'], state: ['usable', 'empty', 'blocked'], duration_bucket: durations },
  search_selected: {},
  trash_confirmation: { action: ['shown', 'cancelled'] },
  trash_approved: { source: sources },
  trash_result: { source: sources, result: ['confirmed', 'failed', 'uncertain', 'blocked', 'cancelled', 'restored', 'deleted_for_good'] },
  undo_used: { source: sources },
  /** The request to rate Photo Cleaner on the Chrome Web Store (ratingCardModel.ts): shown once per page, then answered. */
  rating_prompt: { action: ['shown', 'rated', 'declined'] },
  /**
   * A category's or tag's review page was closed (its tab's ×; docs/categories-tab.md, "Feedback to the developer"): its size, how
   * many were kept on this visit (K; named set_aside from before Keep replaced Doesn't belong) and where they sat in the Best order (the top tenth, the least sure tenth, or
   * between), whether any were trashed, and how the "least sure" question was answered.
   */
  category_reviewed: {
    category: CATEGORY_IDS,
    verdict: ['clutter', 'keep', 'neutral', 'tag'],
    size_bucket: ['1_19', '20_99', '100_999', '1000_plus'],
    set_aside: ['none', '1', '2_9', '10_plus'],
    set_aside_place: ['none', 'top', 'middle', 'least_sure', 'mixed'],
    trashed: ['none', 'some'],
    least_sure_question: ['not_asked', 'show_them', 'trash_anyway', 'cancelled'],
  },
  job_paused: { feature: features, reason: PAUSE_REASONS, actor: ['user', 'automatic'] },
  job_resumed: { feature: features, actor: ['user', 'automatic'] },
  feature_failed: { feature: features, reason: FAILURE_REASONS },
  feature_blocked: { feature: features, reason: BLOCKED_REASONS },
  /**
   * The AI model couldn't start because the browser has no WebGPU (`no_webgpu`) or offers no graphics card
   * (`no_graphics_card`), beside the feature_failed with the same reason (shared/failureReason.ts): on which system.
   * Fixed codes only: never the graphics card's name, the browser's version or anything else about the computer.
   */
  graphics_unavailable: { feature: ['analysis', 'search'], reason: ['no_webgpu', 'no_graphics_card'], os: OS_CODES },
  /**
   * Google changed or refused something (shared/googleProblems.ts, logGoogleProblem), in fixed codes only: never the
   * message, the answer or anything about photos or the account. Once a day per install for each different problem.
   */
  google_problem: { feature: features, stage: GOOGLE_STAGES, problem_kind: GOOGLE_PROBLEM_KINDS, request: googleRequests, status_code: statusCode },
  /**
   * A page froze for a second or more (shared/pageWatch.ts, background/freezeWatch.ts): one per freeze, at most
   * [MAX_FREEZES_SENT] per page from the page itself; the details stay in the problem log (Copy diagnostics).
   */
  page_froze: { surface: FREEZE_SURFACES, duration_bucket: FREEZE_DURATIONS, seen_by: FREEZE_SEEN_BY, script: FREEZE_SCRIPTS },
  /**
   * How fast previews came, per batch of previews in one tab (shared/previewTiming.ts): the typical (median) and
   * the slowest tenth's (90th percentile) time, the most fetched at once, and whether any failed.
   */
  preview_speed: { surface: PREVIEW_SURFACES, typical_bucket: PREVIEW_SPEEDS, slow_bucket: PREVIEW_SPEEDS, at_once_bucket: PREVIEWS_AT_ONCE, failed: ['none', 'some', 'most'] },
} as const;

/** The most page_froze events one page sends of the freezes it sees itself; beyond them only the problem log keeps them. */
export const MAX_FREEZES_SENT = 50;

type ParamValue<F> = F extends readonly string[] ? F[number] : F extends Code ? number : never;
export type UsageEvent = { [N in keyof typeof schema]: { name: N; params: { [P in keyof typeof schema[N]]: ParamValue<typeof schema[N][P]> } } }[keyof typeof schema];
export type UsageSurface = typeof surfaces[number];
export type UsageFeature = typeof features[number];
export type FailureReason = typeof FAILURE_REASONS[number];
export type OsCode = typeof OS_CODES[number];
export type PauseReason = typeof PAUSE_REASONS[number];
export type GoogleStage = typeof GOOGLE_STAGES[number];
export type GoogleProblemKind = typeof GOOGLE_PROBLEM_KINDS[number];
export type GoogleRequest = typeof googleRequests[number];
export type FreezeSurface = typeof FREEZE_SURFACES[number];
export type FreezeDuration = typeof FREEZE_DURATIONS[number];
export type FreezeScript = typeof FREEZE_SCRIPTS[number];
export type PreviewSurface = typeof PREVIEW_SURFACES[number];
export type PreviewSpeed = typeof PREVIEW_SPEEDS[number];
export type PreviewsAtOnce = typeof PREVIEWS_AT_ONCE[number];
export type UsageAnswer = 'yes' | 'no' | 'unknown';
export interface UsageConfig { measurementId: string; apiSecret: string; debug: boolean }
declare const __PHOTO_CLEANER_USAGE__: UsageConfig | null;
export const USAGE_CONFIG: UsageConfig | null = typeof __PHOTO_CLEANER_USAGE__ === 'undefined' ? null : __PHOTO_CLEANER_USAGE__;
export const USAGE_POLICY = 'https://photocleaner.org/privacy.html#usage';

/** Rebuilds only exact approved fields; never spreads untrusted payloads into a request. */
export function checkedUsage(value: unknown): UsageEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (Object.keys(event).sort().join(',') !== 'name,params' || typeof event.name !== 'string' || !Object.hasOwn(schema, event.name)) return null;
  const fields = schema[event.name as keyof typeof schema] as Record<string, readonly string[] | Code>;
  if (!event.params || typeof event.params !== 'object' || Array.isArray(event.params)) return null;
  const params = event.params as Record<string, unknown>;
  if (Object.keys(params).sort().join(',') !== Object.keys(fields).sort().join(',')) return null;
  const clean: Record<string, string | number> = {};
  for (const [key, allowed] of Object.entries(fields)) {
    const value = params[key];
    if (isCodeField(allowed) ? !isCode(value, allowed) : typeof value !== 'string' || !allowed.includes(value)) return null;
    clean[key] = value as string | number;
  }
  return { name: event.name, params: clean } as UsageEvent;
}

const isCodeField = (field: readonly string[] | Code): field is Code => !Array.isArray(field);
const isCode = (value: unknown, range: Code): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max;

export function durationBucket(ms: number): typeof durations[number] {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  return durations[[10_000, 60_000, 300_000, 1_800_000, 7_200_000, 28_800_000].findIndex((edge) => ms < edge)] ?? '8h_plus';
}

/** A freeze of [ms] (1 s or more); [closed] when the page went away while frozen. */
export function freezeBucket(ms: number, closed = false): FreezeDuration {
  if (closed) return 'closed_frozen';
  return ms < 5_000 ? '1s_5s' : ms < 30_000 ? '5s_30s' : '30s_plus';
}

/** A preview that took [ms]. */
export function previewSpeedBucket(ms: number): PreviewSpeed {
  return PREVIEW_SPEEDS[[250, 1_000, 3_000, 10_000].findIndex((edge) => ms < edge)] ?? '10s_plus';
}

/** [count] previews fetched at once (at least one). */
export function previewsAtOnceBucket(count: number): PreviewsAtOnce {
  return count <= 1 ? '1' : count <= 6 ? '2_6' : count <= 20 ? '7_20' : '21_plus';
}

/**
 * Whether the person answering set Photo Cleaner up after the reporting began: new when nothing was
 * scanned yet, or when the first kept event (see [UsageSender]) came before every scan started.
 */
export function setupStateOf(jobStartsMs: number[], firstKeptAtMs: number | null): 'new' | 'existing' {
  if (jobStartsMs.length === 0) return 'new';
  return firstKeptAtMs !== null && firstKeptAtMs <= Math.min(...jobStartsMs) ? 'new' : 'existing';
}

/**
 * Where the usage card is. `setting`: the review tab's Settings, always there. `surface`: the popup and
 * the panel, asking once a scan has finished, then keeping the checkbox as a quiet second chance.
 * `question`: the review tab's Scan tab, only asking, once a scan has finished.
 */
export type UsagePlace = 'setting' | 'surface' | 'question';

/** Whether a library scan has finished for any account: the moment to ask, after the app has shown what it does. */
export function anyScanFinished(jobs: Job[]): boolean {
  return jobs.some((j) => j.kind === 'library-scan' && j.status === 'finished');
}

export function usageView(answer: UsageAnswer, configured: boolean, place: UsagePlace = 'setting', scanFinished = true) {
  return {
    shown: place === 'setting' || (answer === 'unknown' ? scanFinished : place === 'surface'),
    ask: answer === 'unknown',
    enabled: answer === 'yes',
    title: 'Help improve Photo Cleaner?',
    description: 'Photo Cleaner is made by one person, and Google changes Google Photos without warning. Usage statistics show me quickly when something stops working for you: if you agree, Google Analytics gets which features you use, how far you get and whether they work. Never your photos, searches, albums or Google account.',
    setting: 'Send optional usage statistics',
    status: configured ? 'You can change this at any time.' : 'Reporting is not configured in this build; nothing will be sent.',
  };
}
