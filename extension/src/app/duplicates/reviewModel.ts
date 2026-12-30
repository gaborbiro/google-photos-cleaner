// The Duplicates review: one group at a time, decided with the keyboard. The state machine (focus, selection, decisions, undo, previews,
// viewer) lives here, and view() works out every text and colour the screen shows.

import { STILL_LOOKING_TEXT } from '../shared/stillLooking';
import { count, n } from '../shared/format';
import { INCOMPATIBLE_TEXT, previewProblem, previewProblemText } from '../shared/googleProblems';
import { PhotoSize, type SizeMemory, type SizeStep } from '../shared/photoSize';
import { ViewRotations } from '../shared/viewRotation';
import { markStateOf, type MarkState } from '../shared/gridSelection';
import type { StoredDecision, TrashedGroup } from './reviewStore';
import { photosOf, placeText, restorable, trashedMonth, trashHistoryView, type HistoryState, type RestoreKey, type TrashHistoryView } from './trashHistory';
import { goalText, isFactoryDate, monthOf, MonthProgress, type DoneMemory, type Milestone, type MilestoneView, type MonthKey, type ProgressView } from './monthProgress';
import { decisionItems, type Blocked, type DecisionKind, type DuplicateGroup, type GroupMember, type ReviewQueue } from './rules';
import type { TrashQueueStatus } from './trash';
import type { SimilarityBreaks } from '../ai/model';
import type { KeptBy } from '../shared/kept';

/** When saving or reading the decisions failed (details in the log). */
import { emitUsage } from '../shared/usageClient';
import { reportFailure } from '../shared/failureReason';
import type { DedupKey, MediaKey } from '../../shared/ids';

export const ACTION_FAILED = "That didn't work: Photo Cleaner couldn't read or save its data. Try again.";

export type Tone = 'positive' | 'caution' | 'negative' | 'neutral';

/** Feedback for the last key press or click; [sequence] changes with every message, so a repeat shows again. */
export interface Notice {
  text: string;
  tone: Tone;
  sequence: number;
  /** How long it stays: time to read it at a relaxed pace (4 s plus 70 ms a character), up to 15 s. */
  visibleMs: number;
}

/** The review queue as the review reads it. An old scan is not a reason to block: it is read as it was when it finished. */
export interface LoadedQueue extends Omit<ReviewQueue, 'blocked'> {
  blocked: Exclude<Blocked, 'SCAN_STALE'> | null;
  /** Built from a scan more than a day old: its groups can be reviewed, but nothing approved for the trash until it is checked again. */
  scanOutOfDate: boolean;
  /** Where the words for how close a photo is to its keeper change, at the detail the library was analysed at. */
  similarityBreaks: SimilarityBreaks;
  /** The photos the user kept, with why (shared/kept.ts): the groups have them protected (KEPT_BY_YOU). */
  kept: ReadonlyMap<MediaKey, KeptBy>;
}

export interface ReviewDeps {
  /**
   * The groups still to review, built from the saved scan, analysis and decisions. [reuseAnalysis]: only decisions or
   * kept photos changed since the last build, so the fingerprints read then are used again: reading a large library's
   * takes seconds and froze the review tab at every trashing in Clutter or Search (2026-12-18).
   */
  loadQueue(reuseAnalysis?: boolean): Promise<LoadedQueue>;
  /** Saves a decision (and, for an approval, queues its photos for the trash). */
  record(group: DuplicateGroup, kind: DecisionKind, items: { mediaKey: MediaKey; dedupKey: DedupKey }[]): Promise<void>;
  /** Undoes the newest decision; null when there is none. */
  undo(): Promise<StoredDecision | null>;
  /** Every group trashed here and not undone, for the history behind the clock. */
  trashedGroups(): Promise<TrashedGroup[]>;
  /** Undoes exactly these decisions, together; returns those that were still active. */
  restore(decisionIds: number[]): Promise<StoredDecision[]>;
  now(): number;
  /** Stop keeping: [mediaKey], shown in group [groupId], is no longer kept, so it can be selected for the trash again. */
  stopKeeping(groupId: string, mediaKey: MediaKey): Promise<void>;
  /** A preview as an image address, fetched through Google Photos; throws (a SourceError saying why) when it can't be had. */
  preview(thumbUrl: string, sizePx: number): Promise<string>;
  /** How many groups are left to review now (skipped ones included), for the popup to say. */
  groupsLeft(count: number): Promise<void>;
  /** Where the chosen photo size is remembered. */
  sizeMemory: SizeMemory;
  /** How many groups of each month were reviewed, remembered after their photos have left the library. */
  doneMemory: DoneMemory;
}

/** The photo sizes − and + step through; 300 px at first. */
export const TILE_SIZES: readonly SizeStep[] = [
  { tilePx: 200, previewPx: 400 }, { tilePx: 300, previewPx: 400 }, { tilePx: 400, previewPx: 600 },
  { tilePx: 520, previewPx: 800 }, { tilePx: 680, previewPx: 1024 }, { tilePx: 880, previewPx: 1024 },
];
const DEFAULT_SIZE = 1;
/** The space between photos in a row, as `.tiles` in app.css lays them out (var(--space-6)). */
export const TILE_GAP_PX = 24;
/** Previews kept beyond those of the groups on screen and next. */
const PREVIEW_CACHE = 60;
/** Previews asked for at once: a long run of shots can be hundreds of photos. */
const PREVIEWS_AT_ONCE = 24;
/** Of each of the next two groups, how many photos are fetched ahead. */
const FETCHED_AHEAD = 12;
const VIEWER_PX = 1024;
const VIEWER_CACHE = 12;

export interface TileView {
  mediaKey: MediaKey;
  imageUrl: string | null;
  /** Why there is no image; null while loading. */
  error: string | null;
  label: string;
  tone: Tone;
  selectable: boolean;
  focused: boolean;
  /** The one photo the keys act on (not while several are outlined): kept scrolled into view. */
  current: boolean;
  /** A photo new to a moment decided before. */
  newBadge: boolean;
  /** How close it is to the keeper, in words ("Very close"); null for the keeper. */
  similarityText: string | null;
  /** The exact similarity ("96.2% similar"), shown small and grey beside the words; null for the keeper. */
  similarityPercentText: string | null;
  reasons: string[];
  caption: string;
  link: string;
}

export interface GroupView {
  /** Changes when another group comes on. */
  id: string;
  /** Changes with every focus action (arrow, click, A), so the outlined photos bounce again. */
  focusPulse: number;
  selectionText: string;
  /** On a line of its own under the bar, kept there while empty, so the buttons never move when it comes and goes. */
  warningText: string | null;
  tiles: TileView[];
}

export interface ViewerView {
  mediaKey: MediaKey;
  imageUrl: string | null;
  loading: boolean;
  statusText: string | null;
  infoText: string;
  selectionText: string;
  tone: Tone;
  link: string;
  /** How close it is to the keeper, in words ("Very close to the keeper"); null for the keeper. */
  detailText: string | null;
  /** The exact similarity, small and grey after [detailText]; null for the keeper. */
  detailNote: string | null;
  /** The photo's turn for viewing (0, 90, 180 or 270 degrees clockwise); on its side at 90 and 270. */
  rotationDeg: number;
  sideways: boolean;
  rotationText: string | null;
}

export interface DuplicatesView {
  loadingText: string | null;
  /** Space's checkbox: whether the outlined photos that can go are selected for the trash; null (not shown) with no group. */
  markState: MarkState | null;
  /** Shown with a spinner while something takes a moment ("Undoing…"); null otherwise. */
  workingText: string | null;
  ruleText: string | null;
  /** Photos the AI has not analysed yet are in no group, so a moment already decided can come back with one. */
  notAnalysedText: string | null;
  /** While the analysis still runs: a quiet note, drawn with a small spinner, that more may turn up (in place of [notAnalysedText]). */
  stillLookingText: string | null;
  blockedText: string | null;
  emptyText: string | null;
  problemText: string | null;
  queueText: string | null;
  /** Why the queue waits; null once it stopped or while it checks for new photos first (the banner above the tabs says so: queueProblems.ts). */
  queueWaitingText: string | null;
  /** How large the photos are shown, and whether − and + can change it. */
  tilePx: number;
  canShrink: boolean;
  canGrow: boolean;
  /** The month being reviewed, and the map of every month with what is left in it; null while there is nothing to say yet. */
  progress: ProgressView | null;
  /** The map of months is open over the photos; the keys then only close it (Esc). */
  monthsOpen: boolean;
  /** What was trashed here and can be restored, by month, behind the clock; null when nothing can. Open, the keys only close it. */
  history: TrashHistoryView | null;
  /** A month or a year was just finished: shown in place of the next group until the user carries on. */
  milestone: MilestoneView | null;
  group: GroupView | null;
  notice: Notice | null;
  viewer: ViewerView | null;
  /** A kept photo was clicked: why it can't be selected, with Stop keeping; null otherwise. */
  keptNote: KeptNoteView | null;
}

export interface KeptNoteView {
  text: string;
  buttonText: string;
}

const BLOCKED_TEXT: Record<NonNullable<LoadedQueue['blocked']>, string> = {
  NOT_SCANNED: 'The library has not been scanned yet. Start a scan from the Scan tab.',
  SCAN_UNFINISHED: 'The library scan is unfinished, so no photo can be proposed. Finish it on the Scan tab.',
};
/** Why Duplicates is blocked, in the usage statistics' words (shared/usage.ts). */
const USAGE_BLOCKED_REASON = { NOT_SCANNED: 'not_scanned', SCAN_UNFINISHED: 'unfinished_scan' } as const satisfies Record<NonNullable<LoadedQueue['blocked']>, string>;

const PROTECTION_WORDS = { FAVOURITE: 'favourite', IN_ALBUM: 'in an album', ARCHIVED: 'archived', KEPT_BY_YOU: 'kept by you' } as const;
const PROTECTION_PHRASES = { FAVOURITE: 'a favourite', IN_ALBUM: 'in an album', ARCHIVED: 'archived', KEPT_BY_YOU: 'kept by you' } as const;

/** Stop keeping, on the note shown for a kept photo (here and in Clutter). */
export const STOP_KEEPING = 'Stop keeping';
export const KEPT_NOTE = 'You kept this photo, so it is never trashed.';
/** Added to [KEPT_NOTE] for the copy kept when the others of its moment were trashed. */
export const LAST_COPY_NOTE = 'It’s the last copy left of this moment.';

/** Made once: making one for every photo at every redraw took most of the time of showing a long run of shots. */
const PHOTO_TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function photoTime(ms: number): string {
  if (isFactoryDate(ms)) return 'Date unknown';
  return PHOTO_TIME.format(ms);
}

const percent = (fraction: number) => `${(fraction * 100).toFixed(1)}%`;

export const PRACTICALLY_IDENTICAL = 'Practically identical';
export const VERY_CLOSE = 'Very close';
export const SIMILAR_CHECK_IT = 'Similar, check it';

/**
 * How close a photo is to its keeper, in words: every one is at least the threshold similar, so the lowest word starts there.
 * Read from the number as shown (one decimal of a percent), so the words always agree with the "% similar" beside them.
 */
export function similarityWords(similarity: number, breaks: SimilarityBreaks): string {
  const shown = Math.round(similarity * 1000) / 1000;
  if (shown >= breaks.practicallyIdentical) return PRACTICALLY_IDENTICAL;
  if (shown >= breaks.veryClose) return VERY_CLOSE;
  return SIMILAR_CHECK_IT;
}

/** "protected (favourite, in an album)" or "status unknown": why a photo can never be selected. */
function keepReasonLabel(m: GroupMember): string {
  if (m.protectionReasons.includes('KEPT_BY_YOU')) return 'kept by you';
  return m.eligibility === 'PROTECTED' ? `protected (${m.protectionReasons.map((r) => PROTECTION_WORDS[r]).join(', ')})` : 'status unknown';
}

/** "is a favourite and in an album" or "has an unknown status (…)". */
function whyKept(m: GroupMember): string {
  return m.eligibility === 'PROTECTED'
    ? `is ${m.protectionReasons.map((r) => PROTECTION_PHRASES[r]).join(' and ')}`
    : 'has an unknown status (the scan is missing some of its details)';
}

export class DuplicatesReview {
  private usageActive = false;
  private usageReady: string | null = null;
  private usageDecisions = 0;
  setUsageActive(active: boolean): void {
    this.usageActive = active;
    if (!active) this.usageReady = null;
    else this.reportUsageReady();
  }
  private reportUsageReady(): void {
    if (!this.usageActive || !this.loaded) return;
    const state = this.blocked ? 'blocked' : this.pending.length > 0 ? 'usable' : 'empty';
    const blockedReason = this.blocked === null ? 'none' : USAGE_BLOCKED_REASON[this.blocked];
    // Again when only the reason changes: a scan started meanwhile turns "not scanned" into "unfinished".
    const ready = `${state}:${blockedReason}`;
    if (ready === this.usageReady) return;
    this.usageReady = ready;
    emitUsage({ name: 'duplicates_ready', params: { state, blocked_reason: blockedReason } });
  }
  private readonly listeners = new Set<() => void>();
  private readonly decisionListeners = new Set<() => void>();
  private current: DuplicatesView;

  private pending: DuplicateGroup[] = [];
  private deferredIds = new Set<string>();
  private totalGroups = 0;
  /** Which months are reviewed, and in what order the groups come (monthProgress.ts). */
  private readonly months: MonthProgress;
  private milestone: Milestone | null = null;
  /** The map of months is open, to choose another one. */
  private mapOpen = false;
  private trashed: readonly TrashedGroup[] = [];
  /** The latest read of [trashed]: an older one that comes later is dropped. */
  private trashedRead = 0;
  private history: HistoryState = { open: false, years: new Map(), asking: null };
  private blocked: LoadedQueue['blocked'] = null;
  private problem: string | null = null;
  private loaded = false;
  private busy = false;
  private working: string | null = null;
  /** This session's decisions, newest last, with their groups: undone without rebuilding everything. */
  private decided: { group: DuplicateGroup; kind: DecisionKind; wasDeferred: boolean }[] = [];
  private refreshAgain = false;
  /**
   * The analysed photos may have changed since the groups were last built (the tab opened, a scan or analysis
   * finished): the next build reads their fingerprints too. Decisions alone leave it false.
   */
  private analysisChanged = true;
  private settings: ReviewQueue['settings'] | null = null;
  private similarityBreaks: SimilarityBreaks | null = null;
  private notAnalysed = 0;
  /** The analysis is running: photos not analysed yet are being looked at, not forgotten. */
  private analysing = false;
  private notice: Notice | null = null;
  private sequence = 0;
  private kept: ReadonlyMap<MediaKey, KeptBy> = new Map();
  /** The kept photo whose note shows (clicked, or Space on it), in the group it showed in. */
  private keptNote: { groupId: string; mediaKey: MediaKey } | null = null;
  private queue: TrashQueueStatus | null = null;
  private queueStopped = false;
  private readonly selections = new Map<string, Set<MediaKey>>();
  /** Each photo's preview, with the size it was fetched at (a larger photo size fetches a sharper one). */
  private readonly previews = new Map<string, { url: string; px: number }>();
  private readonly previewErrors = new Map<string, string>();
  private readonly loading = new Set<string>();
  private readonly large = new Map<string, string | null>();
  private viewerIndex: number | null = null;
  private readonly rotations = new ViewRotations();

  // Focus in the group grid, outlined in white as Search's selection is: at least one photo, the first when a group comes on.
  /** The photo last clicked or moved to with the arrows: where a Shift-click range starts and what Enter opens. */
  private focusedIndex = 0;
  /** The photos Space acts on, outlined by a click, Ctrl/Cmd-click, Shift-click, A or the arrows. */
  private outlined = new Set<number>([0]);
  /** After Shift-click or Shift+Arrow: where the outlined range starts; it ends at [focusedIndex]. */
  private rangeStart: number | null = null;
  private columns = 1;
  private focusPulse = 0;
  /** The width the grid last measured; the columns follow it and the photo size. */
  private gridWidthPx = 0;
  private readonly size: PhotoSize;

  constructor(private readonly deps: ReviewDeps) {
    this.size = new PhotoSize(TILE_SIZES, DEFAULT_SIZE, deps.sizeMemory);
    this.months = new MonthProgress(deps.doneMemory);
    this.current = this.view();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The screen's state; the same object until something changes. */
  getView = (): DuplicatesView => this.current;

  /** [listener] hears when Duplicates changed the saved decisions (a decision, an undo), so Search can read them again. */
  onDecisionsChanged(listener: () => void): () => void {
    this.decisionListeners.add(listener);
    return () => this.decisionListeners.delete(listener);
  }

  private decisionsChanged(): void {
    for (const l of this.decisionListeners) l();
  }

  private publish(): void {
    this.current = this.view();
    for (const l of this.listeners) l();
  }

  private say(text: string, tone: Tone): void {
    this.notice = { text, tone, sequence: ++this.sequence, visibleMs: Math.min(4_000 + 70 * text.length, 15_000) };
  }

  // --- loading ---

  /** The tab was opened, or a scan or analysis finished: groups are built again. */
  show(): void {
    this.analysisChanged = true;
    this.rebuild();
  }

  /** How many groups are known (decided ones too): none before the first build. */
  groupsFound(): number {
    return this.totalGroups;
  }

  /**
   * The Duplicates tab hasn't appeared yet, and the analysis went on: finds out whether there is a group to show it for. The
   * first time it builds, after that as [analysisGrew] does.
   */
  /** Whether the analysis is running now (the Scan tab's job), which changes what is said of photos not analysed yet. */
  setAnalysing(analysing: boolean): void {
    if (this.analysing === analysing) return;
    this.analysing = analysing;
    this.publish();
  }

  buildForReveal(): void {
    if (this.loaded) this.analysisGrew();
    else this.show();
  }

  /**
   * The analysis went on since the groups were built, while this tab is open: they are built again, quietly (no
   * "Updating the groups…"), so the newest photos' duplicates show before the analysis ends (the user, 2026-12-27).
   * Months run newest first, as the analysis does, so the new ones mostly join the end; the one on screen stays. Before
   * the tab first builds there is nothing to rebuild: its own first build reads what is analysed by then.
   */
  analysisGrew(): void {
    if (!this.loaded) return;
    this.analysisChanged = true;
    this.rebuild(true);
  }

  private rebuild(quiet = false): void {
    if (this.busy) {
      this.refreshAgain = true;
      return;
    }
    this.busy = true;
    if (this.loaded && !quiet) this.working = 'Updating the groups…';
    this.publish();
    void this.run(() => this.reload());
  }

  /**
   * Decisions were made elsewhere (a sweep or an undo in Search): the groups are built again, without
   * the photos now in the trash queue. Before the tab first opens there is nothing to rebuild.
   */
  decisionsChangedElsewhere(): void {
    if (this.loaded || this.busy) this.rebuild();
  }

  private async run(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      console.error('Photo Cleaner: a Duplicates action failed', error);
      this.say(ACTION_FAILED, 'negative');
    } finally {
      this.busy = false;
      this.working = null;
      if (this.refreshAgain) {
        this.refreshAgain = false;
        this.rebuild();
      }
      this.publish();
    }
  }

  /** Reads again what was trashed here. A failure only leaves the history as it was. */
  private async readTrashed(): Promise<void> {
    const read = ++this.trashedRead;
    try {
      const trashed = await this.deps.trashedGroups();
      if (read !== this.trashedRead) return;
      this.trashed = trashed;
      this.publish();
    } catch (error) {
      console.warn('Photo Cleaner: could not read what was trashed from Duplicates', error);
    }
  }

  private async reload(): Promise<void> {
    void this.readTrashed();
    const before = this.pending[0] ?? null;
    let queue: LoadedQueue;
    const reuseAnalysis = !this.analysisChanged;
    this.analysisChanged = false;
    try {
      queue = await this.deps.loadQueue(reuseAnalysis);
    } catch (error) {
      // What was read may be partly new: the next build reads everything.
      this.analysisChanged = true;
      console.error('Photo Cleaner: could not build the duplicate groups', error);
      reportFailure('duplicates', 'duplicates: building the groups', error);
      this.problem = 'The duplicate groups could not be built. Reload this tab to try again.';
      return;
    }
    this.problem = null;
    this.deferredIds = new Set(queue.deferredIds);
    this.months.loaded(queue);
    // The month being reviewed goes on, with the group on screen first, also when it gained or lost a photo meanwhile.
    this.pending = this.months.inOrder(queue.pending, this.deferredIds, before && monthOf(before.takenAtMs));
    if (before) {
      const keys = new Set(before.members.map((m) => m.mediaKey));
      const same = this.pending.findIndex((g) => g.id === before.id);
      this.bringFirst(same >= 0 ? same : this.pending.findIndex((g) => g.members.some((m) => keys.has(m.mediaKey))));
    }
    // New duplicates may have turned up in what was just finished.
    if (this.milestone && (queue.blocked || !this.months.stands(this.milestone, this.pending))) this.milestone = null;
    // The groups in memory may have changed (e.g. a new photo joined one): undo goes through the saved data now.
    this.decided = [];
    // Coming back to the same group (e.g. returning to the tab) keeps the place in it.
    if (this.pending[0]?.id !== before?.id) this.resetFocus();
    const last = Math.max(0, (this.pending[0]?.members.length ?? 1) - 1);
    this.focusedIndex = Math.min(this.focusedIndex, last);
    for (const index of this.outlined) if (index > last) this.outlined.delete(index);
    if (this.outlined.size === 0) this.outlineOnly(this.focusedIndex);
    this.totalGroups = queue.totalGroups;
    this.blocked = queue.blocked;
    this.settings = queue.settings;
    this.similarityBreaks = queue.similarityBreaks;
    this.kept = queue.kept;
    if (this.keptNote && !this.kept.has(this.keptNote.mediaKey)) this.keptNote = null;
    this.notAnalysed = queue.photosNotAnalysed;
    this.loaded = true;
    this.reportUsageReady();
    if (!queue.blocked) this.reportGroupsLeft();
    this.publish();
    this.preload();
  }

  /** The group at [index] of those waiting comes first; nothing changes for -1. */
  private bringFirst(index: number): void {
    if (index > 0) this.pending.unshift(...this.pending.splice(index, 1));
  }

  private reportGroupsLeft(): void {
    this.deps.groupsLeft(this.pending.length).catch((error: unknown) => console.warn('Photo Cleaner: could not save how many groups are left', error));
  }

  /**
   * The trash queue's saved state, read again whenever it changes (useTrashQueueStatus). [stopped]: the queue
   * stopped at an answer from Google it can't use. What went wrong is in the banner above the tabs
   * (queueProblems.ts); when the state can't be read, the counts last read stay, and the banner says so.
   */
  setQueueStatus(status: TrashQueueStatus, stopped = false): void {
    this.queue = status;
    this.queueStopped = stopped;
    this.publish();
  }

  /**
   * A Google Photos tab signed in to this account answers again (the user opened Google Photos or signed in): the
   * previews that failed meanwhile ("open Google Photos") are tried again. A failed preview is otherwise not asked for twice.
   */
  photosReachable(): void {
    if (this.previewErrors.size === 0) return;
    this.previewErrors.clear();
    this.publish();
    this.preload();
  }

  /** The photos to have previews of: the current group's, and the first of the next two, so deciding never waits on the network. */
  private wantedPreviews(): GroupMember[] {
    return this.pending.slice(0, 3).flatMap((group, i) => (i === 0 ? group.members : group.members.slice(0, FETCHED_AHEAD)));
  }

  /** Fetches the wanted previews not here yet, in order and only so many at once; each that comes makes room for the next. */
  private preload(): void {
    for (const m of this.wantedPreviews()) {
      if (this.loading.size >= PREVIEWS_AT_ONCE) return;
      void this.loadPreview(m);
    }
  }

  /** Fetches [m]'s preview, or a sharper one when the photos were made larger; the one shown stays until it comes. */
  private async loadPreview(m: GroupMember): Promise<void> {
    const px = this.size.current.previewPx;
    if ((this.previews.get(m.mediaKey)?.px ?? 0) >= px || this.previewErrors.has(m.mediaKey) || this.loading.has(m.mediaKey)) return;
    if (m.thumbUrl === null) {
      this.previewErrors.set(m.mediaKey, previewProblemText(null));
      return this.publish();
    }
    this.loading.add(m.mediaKey);
    try {
      const url = await this.deps.preview(m.thumbUrl, px);
      this.previews.delete(m.mediaKey);
      this.previews.set(m.mediaKey, { url, px });
      if (this.previews.size > PREVIEW_CACHE) {
        const wanted = new Set(this.wantedPreviews().map((w) => w.mediaKey));
        // The oldest go first, never one still wanted.
        for (const key of [...this.previews.keys()]) if (this.previews.size > PREVIEW_CACHE && !wanted.has(key as MediaKey)) this.previews.delete(key);
      }
    } catch (e) {
      this.previewErrors.set(m.mediaKey, previewProblem('Duplicates', e));
    } finally {
      this.loading.delete(m.mediaKey);
      this.publish();
    }
    // The next one; or this one again, sharper, when the photos were made larger while it was on its way.
    this.preload();
  }

  // --- focus and selection ---

  private resetFocus(): void {
    this.focusedIndex = 0;
    this.outlineOnly(0);
  }

  private outlineOnly(index: number): void {
    this.outlined = new Set([index]);
    this.rangeStart = null;
  }

  /** The grid reports its width so up and down can move by a whole row. */
  gridWidthMeasured(widthPx: number): void {
    this.gridWidthPx = widthPx;
    this.measureColumns();
  }

  private measureColumns(): void {
    this.columns = Math.max(1, Math.floor((this.gridWidthPx + TILE_GAP_PX) / (this.size.current.tilePx + TILE_GAP_PX)));
  }

  /** − and +: the photos one size smaller or larger; the outlined photo stays in view. */
  resize(delta: 1 | -1): void {
    if (!this.size.change(delta)) {
      return this.sayAndPublish(delta > 0 ? 'The photos are at their largest.' : 'The photos are at their smallest.', 'caution');
    }
    this.measureColumns();
    this.focusPulse++;
    this.publish();
    if (delta > 0) this.preload();
  }

  private sayAndPublish(text: string, tone: Tone): void {
    this.say(text, tone);
    this.publish();
  }

  /** The group on screen: none while a milestone is in its place. */
  private shown(): DuplicateGroup | null {
    return this.milestone ? null : this.pending[0] ?? null;
  }

  // --- months ---

  /** Enter, Space or the button on a milestone: on to the next group. True when there was a milestone to leave. */
  carryOn(): boolean {
    if (!this.milestone) return false;
    if (this.pending.length > 0) {
      this.milestone = null;
      this.notice = null;
      this.publish();
    }
    return true;
  }

  /** A month was clicked: its groups come next, its skipped ones when nothing else is left in it. */
  openMonth(month: MonthKey): void {
    if (this.busy || !this.pending.some((g) => monthOf(g.takenAtMs) === month)) return;
    this.mapOpen = false;
    // The month being reviewed: the group on screen stays.
    const group = this.shown();
    if (group && monthOf(group.takenAtMs) === month) return this.publish();
    this.pending = this.months.inOrder(this.pending, this.deferredIds, month);
    this.milestone = null;
    this.keptNote = null;
    this.notice = null;
    this.resetFocus();
    this.publish();
    this.preload();
  }

  /** The month button, a click beside the map, or Esc: opens or closes the map. */
  showMonths(open: boolean): void {
    if (this.mapOpen === open) return;
    this.mapOpen = open;
    this.publish();
  }

  // --- what was trashed here ---

  /** The clock, a click beside its list, or Esc: opens or closes what was trashed here. */
  showHistory(open: boolean): void {
    if (this.history.open === open) return;
    this.history = { open, years: new Map(), asking: null };
    this.publish();
  }

  toggleHistoryYear(year: string): void {
    const shown = this.current.history?.years.find((y) => y.key === year);
    if (!shown) return;
    this.history = { ...this.history, years: new Map(this.history.years).set(year, !shown.open) };
    this.publish();
  }

  /** Restore on a month or a year: asks first. What is asked about is what is restored, whatever changes meanwhile. */
  askRestore(key: RestoreKey): void {
    const groups = restorable(this.trashed, key, this.deps.now());
    if (groups.length === 0) return;
    this.history = { ...this.history, asking: { key, groups } };
    this.publish();
  }

  cancelRestore(): void {
    if (!this.history.asking) return;
    this.history = { ...this.history, asking: null };
    this.publish();
  }

  confirmRestore(): void {
    const asking = this.history.asking;
    if (!asking || this.busy) return;
    this.busy = true;
    this.working = 'Restoring…';
    this.history = { open: false, years: new Map(), asking: null };
    this.publish();
    void this.run(async () => {
      const undone = await this.deps.restore(asking.groups.map((g) => g.decisionId));
      if (undone.length === 0) {
        this.say('Those photos were restored already.', 'caution');
        return this.readTrashed();
      }
      this.decisionsChanged();
      const ids = new Set(undone.map((d) => d.id));
      const restored = asking.groups.filter((g) => ids.has(g.decisionId));
      for (const g of restored) this.months.undoneIn(trashedMonth(g));
      for (const d of undone) this.selections.delete(d.groupId);
      // What it says is finished no longer is.
      this.milestone = null;
      await this.reload();
      // Once the library was read without them, the photos are in no group until it is read again.
      const waiting = new Set(this.pending.flatMap((g) => g.members.map((m) => m.mediaKey)));
      const allBack = undone.every((d) => d.items.every((i) => waiting.has(i.mediaKey)));
      this.say(`Restoring ${count(photosOf(restored), 'photo', 'photos')} from ${placeText(asking.key)}. ` +
        (allBack ? 'Their groups are back to review.' : 'Their groups come back to review after the next check for new photos.'), 'positive');
    });
  }

  /** The group on screen; when there is none, says why, so a key press is not met with silence. */
  private currentOrSay(): DuplicateGroup | null {
    const group = this.shown();
    if (group === null && this.milestone && this.pending[0]) {
      // Pressing D quickly must not decide on a group not seen yet.
      this.sayAndPublish(`Press Enter to carry on with ${goalText(monthOf(this.pending[0].takenAtMs))}.`, 'neutral');
    } else if (group === null) {
      this.say(!this.loaded ? 'The duplicate groups are still loading.' : this.blocked ? BLOCKED_TEXT[this.blocked] : 'No groups left to review.', 'caution');
      this.publish();
    }
    return group;
  }

  /** Starts with the proposals, except photos decided on in an earlier version of this moment. */
  private selectionOf(group: DuplicateGroup): Set<MediaKey> {
    let selected = this.selections.get(group.id);
    if (!selected) {
      selected = new Set(group.defaultSelection);
      this.selections.set(group.id, selected);
    }
    return selected;
  }

  /**
   * Arrows: left and right within the row, up and down within the column; at an edge (or with no
   * photo directly below on a short last row) the outline stays put. A fresh tap there bounces it,
   * so the eye finds it; a slide that runs into the edge ([held]: the repeats of a held arrow) just
   * stops. With several photos outlined (A, Ctrl/Cmd- or Shift-click), the first unshifted press
   * returns to the single outline on the photo last clicked. Shift+Arrow extends or shrinks a range
   * from that photo without changing any trash marks.
   */
  focusMove(dx: number, dy: number, held = false, extend = false): void {
    const group = this.currentOrSay();
    if (!group) return;
    if (!extend && (this.outlined.size !== 1 || !this.outlined.has(this.focusedIndex))) {
      this.outlineOnly(this.focusedIndex);
    } else {
      const last = group.members.length - 1;
      const column = this.focusedIndex % this.columns;
      const target = this.focusedIndex + dx + dy * this.columns;
      const inRow = column + dx >= 0 && column + dx < this.columns;
      if (!inRow || target < 0 || target > last) {
        if (held) return;
        this.focusPulse++;
        return this.publish();
      }
      const start = extend ? this.rangeStart ?? this.focusedIndex : null;
      this.focusedIndex = target;
      if (start === null) this.outlineOnly(target);
      else {
        this.outlined.clear();
        for (let i = Math.min(start, target); i <= Math.max(start, target); i++) this.outlined.add(i);
        this.rangeStart = start;
      }
    }
    this.focusPulse++;
    this.publish();
  }

  /**
   * A plain click outlines just this photo and switches it between keep and trash. Ctrl/Cmd-click
   * adds or removes it from the outline without changing any trash marks (the last outlined photo
   * stays). Shift outlines the range from the photo last clicked; Ctrl/Cmd with Shift adds the
   * range, again without changing trash marks.
   */
  tileClicked(mediaKey: MediaKey, shift = false, additive = false): void {
    const group = this.shown();
    if (!group) return;
    const index = group.members.findIndex((m) => m.mediaKey === mediaKey);
    if (index < 0) return;
    // Only a click that changes the outline bounces; clicking the one outlined photo does nothing.
    const alone = this.outlined.size === 1 && this.outlined.has(index);
    if (!alone || shift || additive) this.focusPulse++;
    if (shift) {
      const start = this.rangeStart ?? this.focusedIndex;
      if (!additive) this.outlined.clear();
      for (let i = Math.min(start, index); i <= Math.max(start, index); i++) this.outlined.add(i);
      this.rangeStart = start;
    } else {
      if (!additive) this.outlined.clear();
      if (additive && this.outlined.has(index)) {
        if (this.outlined.size > 1) this.outlined.delete(index);
      } else {
        this.outlined.add(index);
      }
      this.rangeStart = null;
    }
    this.focusedIndex = index;
    if (!shift && !additive) return this.toggleOrExplain(mediaKey);
    this.publish();
  }

  /** A click on blank tab space removes the outline without changing trash marks. */
  clearOutline(): void {
    if (this.outlined.size === 0) return;
    this.outlined.clear();
    this.rangeStart = null;
    this.publish();
  }

  private toggle(group: DuplicateGroup, mediaKey: MediaKey): void {
    const selected = this.selectionOf(group);
    if (selected.has(mediaKey)) selected.delete(mediaKey);
    else selected.add(mediaKey);
  }

  private toggleOrExplain(mediaKey: MediaKey): void {
    const group = this.shown();
    if (!group) return;
    const member = group.members.find((m) => m.mediaKey === mediaKey)!;
    this.keptNote = null;
    if (member.selectable) this.toggle(group, mediaKey);
    else if (member.protectionReasons.includes('KEPT_BY_YOU')) this.keptNote = { groupId: group.id, mediaKey };
    else this.say(`This photo ${whyKept(member)}, so it is always kept.`, 'caution');
    this.publish();
  }

  /**
   * Space: switch the outlined photo between keep and trash. With several outlined, mark every one
   * of them that can go, or, when they all are already, keep them all.
   */
  toggleFocused(): void {
    if (this.carryOn()) return;
    const group = this.currentOrSay();
    if (!group) return;
    const members = group.members.filter((_, index) => this.outlined.has(index));
    if (members.length === 0) return this.sayAndPublish('Select photos to toggle between keep and trash first.', 'caution');
    if (members.length === 1) return this.toggleOrExplain(members[0]!.mediaKey);
    const selectable = members.filter((m) => m.selectable).map((m) => m.mediaKey);
    if (selectable.length === 0) return this.sayAndPublish('These photos are always kept: each is protected or has an unknown status.', 'caution');
    const selected = this.selectionOf(group);
    const all = selectable.every((k) => selected.has(k));
    for (const k of selectable) {
      if (all) selected.delete(k);
      else selected.add(k);
    }
    this.publish();
  }

  /**
   * A: outline the whole group without marking anything; Space then marks or unmarks them all.
   * A again goes back to the single outline; what is marked for the trash stays as it is.
   */
  focusAll(): void {
    const group = this.currentOrSay();
    if (!group) return;
    if (this.outlined.size === group.members.length) this.outlineOnly(this.focusedIndex);
    else {
      this.outlined = new Set(group.members.map((_, index) => index));
      this.rangeStart = null;
    }
    this.focusPulse++;
    this.publish();
  }

  /** "Search more like these": every photo of the group on screen (or why there is none). */
  groupKeysOrSay(): MediaKey[] | null {
    return this.currentOrSay()?.members.map((m) => m.mediaKey) ?? null;
  }

  // --- decisions ---

  approve(): void {
    const group = this.currentOrSay();
    if (!group) return;
    // On a scan out of date the approval is queued all the same: the trash queue checks for new photos first and
    // sends only what the fresh scan still calls trashable (duplicates/trash.ts).
    const selected = this.selectionOf(group);
    if (selected.size === 0) {
      this.say('Nothing is selected for the trash. Press K to keep these photos.', 'caution');
      return this.publish();
    }
    this.decide(group, 'APPROVED', selected);
  }

  keep(): void {
    const group = this.currentOrSay();
    if (group) this.decide(group, 'KEPT', new Set());
  }

  defer(): void {
    const group = this.currentOrSay();
    if (group) this.decide(group, 'DEFERRED', new Set());
  }

  private decide(group: DuplicateGroup, kind: DecisionKind, selected: ReadonlySet<MediaKey>): void {
    if (this.busy) return;
    this.busy = true;
    this.keptNote = null;
    void this.run(async () => {
      try {
        await this.deps.record(group, kind, decisionItems(group, kind, selected));
        this.usageDecisions++;
        if ([1, 10, 50].includes(this.usageDecisions)) emitUsage({ name: 'review_progress', params: { milestone: String(this.usageDecisions) as '1' | '10' | '50', decision: kind === 'APPROVED' ? 'approve' : kind === 'KEPT' ? 'keep' : 'later' } });
      } catch (error) {
        this.say(error instanceof Error ? error.message : 'The decision was refused.', 'negative');
        return;
      }
      this.decisionsChanged();
      this.pending.shift();
      this.resetFocus();
      this.decided.push({ group, kind, wasDeferred: this.deferredIds.has(group.id) });
      if (kind === 'DEFERRED') {
        this.pending.push(group);
        this.deferredIds.add(group.id);
      } else {
        this.months.decided(group);
        this.milestone = this.months.finishedBy(group, this.pending);
        if (kind === 'APPROVED') void this.readTrashed();
      }
      // The next group appearing is the feedback; a message about the old one would mislead.
      this.notice = null;
      this.reportGroupsLeft();
      this.preload();
    });
  }

  /**
   * Z: undoes the newest decision; its group comes first again with its previous selection. A
   * decision made since the groups were built is put back from memory, at once; an older one
   * means building the groups again.
   */
  undo(): void {
    if (this.busy) return;
    this.busy = true;
    this.working = 'Undoing…';
    this.publish();
    void this.run(async () => {
      const undone = await this.deps.undo();
      if (undone === null) {
        this.say('Nothing to undo.', 'caution');
        return;
      }
      this.decisionsChanged();
      const local = this.decided.at(-1);
      if (local && local.group.id === undone.groupId && local.kind === undone.kind) {
        this.decided.pop();
        if (undone.kind === 'DEFERRED') {
          const at = this.pending.lastIndexOf(local.group);
          if (at >= 0) this.pending.splice(at, 1);
          if (!local.wasDeferred) this.deferredIds.delete(local.group.id);
        } else {
          this.months.undone(local.group);
        }
        this.pending.unshift(local.group);
        this.reportGroupsLeft();
        if (undone.kind === 'APPROVED') void this.readTrashed();
      } else {
        await this.reload();
        const index = this.pending.findIndex((g) => g.id === undone.groupId);
        this.bringFirst(index);
        if (index >= 0 && undone.kind !== 'DEFERRED') this.months.undone(this.pending[0]!);
      }
      this.milestone = null;
      if (undone.kind === 'APPROVED') this.selections.set(undone.groupId, new Set(undone.items.map((i) => i.mediaKey)));
      this.resetFocus();
      const texts: Record<DecisionKind, string> = {
        APPROVED: 'Undid the trashing: photos not yet sent are cancelled and any already trashed are restored',
        KEPT: 'Undid “keep”',
        DEFERRED: 'Undid “skip for now”',
      };
      this.say(texts[undone.kind], 'positive');
      this.preload();
    });
  }

  /**
   * Stop keeping, on a kept photo's note: it is no longer kept, in every tab, so it can be selected for the trash here
   * again (the user, 2026-12-08: a keep must be undoable where it is seen). The groups are built again.
   */
  stopKeeping(): void {
    const note = this.keptNote;
    if (!note || this.busy) return;
    this.busy = true;
    this.working = 'Updating the groups…';
    this.publish();
    void this.run(async () => {
      await this.deps.stopKeeping(note.groupId, note.mediaKey);
      this.keptNote = null;
      this.decisionsChanged();
      await this.reload();
      this.say('You no longer keep this photo: it can be selected for the trash.', 'neutral');
    });
  }

  /** OK on a kept photo's note: it goes, and the photo stays kept. */
  dismissKeptNote(): void {
    if (!this.keptNote) return;
    this.keptNote = null;
    this.publish();
  }

  // --- the viewer ---

  /** Enter: view the focused photo large. */
  openFocused(): void {
    if (this.carryOn()) return;
    const group = this.currentOrSay();
    const member = group?.members[this.focusedIndex];
    if (member) this.openViewer(member.mediaKey);
  }

  openViewer(mediaKey: MediaKey): void {
    const group = this.shown();
    const index = group?.members.findIndex((m) => m.mediaKey === mediaKey) ?? -1;
    if (!group || index < 0) return;
    this.viewerIndex = index;
    this.loadLarge(group);
    this.publish();
  }

  viewerStep(delta: number): void {
    const group = this.shown();
    if (!group || this.viewerIndex === null) return;
    this.viewerIndex = Math.min(Math.max(this.viewerIndex + delta, 0), group.members.length - 1);
    this.loadLarge(group);
    this.publish();
  }

  /** Closing leaves the grid focus on the photo last shown. */
  viewerClose(): void {
    if (this.viewerIndex === null) return;
    this.focusedIndex = this.viewerIndex;
    this.outlineOnly(this.viewerIndex);
    this.viewerIndex = null;
    this.publish();
  }

  viewerToggle(): void {
    const member = this.viewerIndex === null ? undefined : this.shown()?.members[this.viewerIndex];
    if (member) this.toggleOrExplain(member.mediaKey);
  }

  /** R and the rotate buttons: the photo shown a quarter turn clockwise (1) or back (−1), for viewing only. */
  viewerRotate(delta: 1 | -1): void {
    const member = this.viewerIndex === null ? undefined : this.shown()?.members[this.viewerIndex];
    if (!member) return;
    this.rotations.turn(member.mediaKey, delta);
    this.publish();
  }

  /** The photo shown and its neighbours, large; kept for the last few. */
  private loadLarge(group: DuplicateGroup): void {
    for (const offset of [0, 1, -1, 2]) {
      const m = group.members[this.viewerIndex! + offset];
      if (!m || m.thumbUrl === null || this.large.has(m.mediaKey)) continue;
      this.large.set(m.mediaKey, null);
      void this.deps.preview(m.thumbUrl, VIEWER_PX).then(
        (url) => {
          this.large.set(m.mediaKey, url);
          while (this.large.size > VIEWER_CACHE) this.large.delete(this.large.keys().next().value!);
          this.publish();
        },
        (e: unknown) => {
          previewProblem('Duplicates viewer', e);
          this.large.set(m.mediaKey, 'failed');
          this.publish();
        },
      );
    }
  }

  // --- what the screen shows ---

  view(): DuplicatesView {
    const group = this.shown();
    const loaded = this.loaded;
    return {
      // From the moment the tab opens (also while the saved jobs are still being read) until the first groups are ready.
      loadingText: !loaded && this.problem === null ? 'Finding duplicate groups…' : null,
      workingText: this.working,
      // What counts as a duplicate, and what each photo's words mean, in the same terms as its "% similar".
      ruleText: loaded && this.blocked === null && this.settings && this.similarityBreaks
        ? `Photos count as duplicates when they are at least ${percent(this.settings.threshold)} similar and taken within ${this.settings.windowMs / 60_000} minutes of each other. ` +
          'A run of such photos is one group, however long, and may have more than one to keep. ' +
          `Each says how close it is to the keeper: ${PRACTICALLY_IDENTICAL.toLowerCase()} from ${percent(this.similarityBreaks.practicallyIdentical)}, ` +
          `${VERY_CLOSE.toLowerCase()} from ${percent(this.similarityBreaks.veryClose)}, otherwise ${SIMILAR_CHECK_IT.toLowerCase()}. ` +
          'Nothing is trashed without your approval.'
        : null,
      stillLookingText: loaded && this.blocked === null && this.analysing ? STILL_LOOKING_TEXT : null,
      notAnalysedText: loaded && this.blocked === null && this.notAnalysed > 0 && !this.analysing
        ? `${count(this.notAnalysed, 'photo is', 'photos are')} not analysed yet, so a moment you have decided on may come back with a photo you haven’t seen. ` +
          'Resume the scan from the Scan tab whenever you like.'
        : null,
      blockedText: this.blocked ? BLOCKED_TEXT[this.blocked] : null,
      emptyText: loaded && this.blocked === null && group === null && this.milestone === null ? 'No groups left to review.' : null,
      problemText: this.problem,
      queueText: this.queueText(),
      // A stopped queue says why among its problems, in the shared words for Google's changed answers.
      // Checking for new photos first is said in the banner too (checkingFirstText), with how many wait, as is a pause for everyone.
      queueWaitingText: this.queueStopped || this.queue?.checkingFirst || this.queue?.paused ? null : this.queue?.waitingReason ?? null,
      tilePx: this.size.current.tilePx,
      canShrink: this.size.canShrink,
      canGrow: this.size.canGrow,
      progress: loaded && this.blocked === null ? this.months.view(this.pending, this.deferredIds, this.milestone ? null : group) : null,
      monthsOpen: this.mapOpen,
      history: trashHistoryView(this.trashed, this.history, this.deps.now()),
      milestone: this.milestone ? this.months.milestoneView(this.milestone, this.pending) : null,
      group: group ? this.groupView(group) : null,
      markState: group ? markStateOf(group.members.filter((m, index) => this.outlined.has(index) && m.selectable).map((m) => m.mediaKey), this.selectionOf(group)) : null,
      notice: this.notice,
      viewer: group && this.viewerIndex !== null ? this.viewerView(group, this.viewerIndex) : null,
      keptNote: this.keptNoteView(group),
    };
  }

  private keptNoteView(group: DuplicateGroup | null): KeptNoteView | null {
    const note = this.keptNote;
    if (!note || group?.id !== note.groupId) return null;
    const lastCopy = this.kept.get(note.mediaKey) === 'leftBehind';
    return { text: lastCopy ? `${KEPT_NOTE} ${LAST_COPY_NOTE}` : KEPT_NOTE, buttonText: STOP_KEEPING };
  }

  private groupView(group: DuplicateGroup): GroupView {
    const selected = this.selectionOf(group);
    // A group decided before that gained photos: the new ones carry a badge.
    const returning = group.members.some((m) => m.previouslyReviewed);
    const newCount = group.members.filter((m) => !m.previouslyReviewed).length;
    return {
      id: group.id,
      focusPulse: this.focusPulse,
      selectionText: `${n(selected.size)} of ${count(group.members.length, 'photo', 'photos')} selected for the trash` +
        (returning ? ` · ${n(newCount)} new since your last decision` : '') +
        (this.deferredIds.has(group.id) ? ' · skipped earlier' : ''),
      warningText: selected.size === group.members.length ? 'No photo of this moment will be kept.' : null,
      // The photo the keys act on is kept in view only while it is the one outlined (A, which outlines every photo, scrolls nothing).
      tiles: group.members.map((m, index) => this.tileView(m, selected.has(m.mediaKey), this.outlined.has(index), this.outlined.size === 1 && this.outlined.has(index), returning && !m.previouslyReviewed)),
    };
  }

  private tileView(m: GroupMember, selected: boolean, focused: boolean, current: boolean, newBadge: boolean): TileView {
    const [label, tone]: [string, Tone] =
      !m.selectable ? [`KEEP · ${keepReasonLabel(m)}`, 'neutral']
        : m.role === 'KEEPER' && selected ? ['TRASH (was the recommended keeper)', 'negative']
          : m.role === 'KEEPER' ? ['KEEP (recommended)', 'positive']
            : selected ? ['TRASH', 'negative']
              : m.previouslyReviewed ? ['KEEP (you kept it before)', 'positive']
                // Colour says what will happen: green is kept, whoever decided it.
                : ['KEEP (your choice)', 'positive'];
    return {
      mediaKey: m.mediaKey,
      imageUrl: this.previews.get(m.mediaKey)?.url ?? null,
      error: this.previewErrors.get(m.mediaKey) ?? null,
      label,
      tone,
      selectable: m.selectable,
      focused,
      current,
      newBadge,
      similarityText: m.role === 'KEEPER' ? null : this.similarityWordsOf(m),
      similarityPercentText: m.role === 'KEEPER' ? null : `${percent(m.similarity)} similar`,
      reasons: m.reasons,
      caption: photoTime(m.takenAtMs) + (m.pixels !== null ? ` · ${(m.pixels / 1e6).toFixed(1)} MP` : ''),
      link: `https://photos.google.com/photo/${m.mediaKey}`,
    };
  }

  private viewerView(group: DuplicateGroup, index: number): ViewerView {
    const m = group.members[index]!;
    const large = this.large.get(m.mediaKey);
    const failed = large === 'failed';
    const role = m.role === 'KEEPER' ? 'Recommended keeper' : m.role === 'PROPOSED' ? 'Proposed for the trash' : `Always kept: ${keepReasonLabel(m)}`;
    const [selectionText, tone]: [string, Tone] = this.selectionOf(group).has(m.mediaKey)
      ? ['Selected for the trash', 'negative']
      : m.selectable ? ['Kept (not selected)', 'positive'] : ['Always kept', 'neutral'];
    return {
      mediaKey: m.mediaKey,
      imageUrl: (large && !failed ? large : null) ?? this.previews.get(m.mediaKey)?.url ?? null,
      loading: large === null || large === undefined,
      statusText: failed ? 'The large preview could not be loaded; showing the thumbnail.' : large ? null : 'Loading the large preview…',
      infoText: `${index + 1} of ${group.members.length} · ${role} · ${photoTime(m.takenAtMs)}`,
      selectionText,
      tone,
      link: `https://photos.google.com/photo/${m.mediaKey}`,
      detailText: m.role === 'KEEPER' ? null : `${this.similarityWordsOf(m)} to the keeper`,
      detailNote: m.role === 'KEEPER' ? null : `${percent(m.similarity)} similar`,
      ...this.rotations.of(m.mediaKey),
    };
  }

  /** Only asked while a group shows, which comes with the breaks. */
  private similarityWordsOf(m: GroupMember): string {
    const breaks = this.similarityBreaks;
    if (breaks === null) throw new Error('A group shows before the similarity breaks were loaded.');
    return similarityWords(m.similarity, breaks);
  }

  private queueText(): string | null {
    const status = this.queue;
    if (!status) return null;
    const c = (s: keyof TrashQueueStatus['counts']) => status.counts[s] ?? 0;
    return `Trash queue: ${n(c('QUEUED') + c('SENDING') + c('UNCERTAIN'))} queued · ${n(c('COMPLETED'))} in trash · ${n(c('BLOCKED'))} blocked · ` +
      `${n(c('FAILED'))} failed · ${n(c('CANCELLED'))} cancelled · ${n(c('RESTORED') + c('RESTORE_REQUESTED'))} restored` +
      // Undone, but Google Photos' trash had been emptied: said only when there are some, as it is rare.
      (c('DELETED_FOR_GOOD') > 0 ? ` · ${n(c('DELETED_FOR_GOOD'))} deleted for good, can't be restored` : '');
  }
}
