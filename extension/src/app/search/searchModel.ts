// Search & sweep: find photos by description or by example ("more like these", "less like these"),
// select them and move them to the trash queue, with the keyboard of the Duplicates review. The
// state machine lives here, and view() works out every text the screen shows.

import { STILL_LOOKING_SEARCH_TEXT } from '../shared/stillLooking';
import { count, n } from '../shared/format';
import { emitUsage } from '../shared/usageClient';
import { reportFailure, reportModelFailure } from '../shared/failureReason';
import { durationBucket } from '../shared/usage';
import { ACTION_FAILED } from '../duplicates/reviewModel';
import type { StoredDecision } from '../duplicates/reviewStore';
import type { Blocked } from '../duplicates/rules';
import { previewProblem } from '../shared/googleProblems';
import { Thumbnails } from '../shared/thumbnails';
import { TRASH_DAYS } from '../shared/constants';
import { confirmLook, type ConfirmBarView } from '../shared/confirm';
import { markedText, markOrUnmark, toggleMark } from '../shared/marking';
import { PhotoSize, type SizeMemory, type SizeStep } from '../shared/photoSize';
import { ViewRotations } from '../shared/viewRotation';
import { clearSelection, clickAt, moveBy, newSelection, SELECT_HELP, selectAllOf, markStateOf, type GridSelection, type MarkState } from '../shared/gridSelection';
import type { ProtectionChoices } from '../shared/preferences';
import type { LocationField } from '../scan/model';
import type { Quality } from '../ai/quality';
import { rankSearch, type SearchHit } from './rules';
import type { DedupKey, MediaKey } from '../../shared/ids';

/** The result sizes − and + step through; 160 px at first. */
export const TILE_SIZES: readonly SizeStep[] = [
  { tilePx: 120, previewPx: 200 }, { tilePx: 160, previewPx: 200 }, { tilePx: 220, previewPx: 300 },
  { tilePx: 300, previewPx: 400 }, { tilePx: 400, previewPx: 600 }, { tilePx: 520, previewPx: 800 },
];
const DEFAULT_SIZE = 1;

/** What Search knows about one analysed photo of the latest library scan. */
export interface LibraryPhoto {
  mediaKey: MediaKey;
  dedupKey: DedupKey;
  takenAtMs: number;
  /** The time zone it was taken in, as an offset from UTC in milliseconds; null when unknown. */
  takenOffsetMs: number | null;
  /** Whether Google sent a location with it (never the location); null when unknown. */
  locationField: LocationField | null;
  thumbUrl: string | null;
  vector: Float32Array;
  /** What the scan measured of its preview: sharpness, brightness, near-black and near-white shares (ai/quality.ts). */
  quality: Quality;
  eligible: boolean;
  approved: boolean;
}

/** Why there is nothing to search. An old scan is not one: it is searched, only not swept. */
export type SearchBlocked = Exclude<Blocked, 'SCAN_STALE'>;

export interface SearchLibrary {
  blocked: SearchBlocked | null;
  /** The scan is out of date (latestScan.ts): its photos can be searched, but none can be trashed until it is checked again. */
  scanOutOfDate: boolean;
  photos: Map<MediaKey, LibraryPhoto>;
  /** The account's protection choices: which kinds of photo never appear. */
  protection: ProtectionChoices;
}

/** What a sweep did: the photos it queued, and those it left out (no longer eligible, or already queued). */
export interface SweepResult {
  queued: MediaKey[];
  leftOut: MediaKey[];
}

export interface SearchDeps {
  /** The latest scan's analysed photos with their protection and trash-queue state. */
  loadLibrary(): Promise<SearchLibrary>;
  /** A description's fingerprint; the first call gets the AI model ready ([onProgress] 0–1 while downloading). */
  embedQuery(text: string, onProgress: (fraction: number) => void): Promise<Float32Array>;
  /** Checks each photo again against a fresh scan and queues those still trashable; throws with the reason if it can't queue any. */
  sweep(mediaKeys: MediaKey[]): Promise<SweepResult>;
  /** Undoes the newest decision (a sweep or one made in Duplicates); null when there is none. */
  undo(): Promise<StoredDecision | null>;
  /** A preview as an image address, fetched through Google Photos; throws when it can't be had. */
  preview(thumbUrl: string, sizePx: number): Promise<string>;
  /** Where the chosen photo size is remembered. */
  sizeMemory: SizeMemory;
}

export type Tone = 'positive' | 'caution' | 'negative' | 'neutral';
export type Sort = 'best' | 'newest' | 'oldest';
export const SORTS: { id: Sort; label: string }[] = [{ id: 'best', label: 'Best match' }, { id: 'newest', label: 'Newest' }, { id: 'oldest', label: 'Oldest' }];
/** One of the order's buttons, pressed when chosen. */
export interface SortButton {
  id: Sort;
  label: string;
  selected: boolean;
}

/** The question before trashing the marked photos (D) or hiding the selected ones (H). */
export interface SearchConfirm extends ConfirmBarView {
  kind: 'trash' | 'hide';
}

export interface Notice {
  text: string;
  tone: Tone;
  sequence: number;
  visibleMs: number;
}

export interface SearchTile {
  mediaKey: MediaKey;
  imageUrl: string | null;
  /** Selected photos are the only ones outlined. */
  selected: boolean;
  /** Marked for the trash with Space: framed in red, with [note] on it. What D trashes (the user, 2026-12-07). */
  trash: boolean;
  /** "Trash" on a marked photo, drawn as a label. */
  note: string | null;
  /** Its class: selected, and marked for the trash. */
  className: string;
  /** The photo last clicked or moved to: kept in view and lifted on each click or arrow, but not outlined. */
  current: boolean;
  caption: string;
  link: string;
  /** Why the thumbnail is missing, once fetching it failed (it is tried again when it is drawn again). */
  error: string | null;
  /** Said on hover: how clicks select. */
  title: string;
}

export interface ExampleView {
  mediaKey: MediaKey;
  imageUrl: string | null;
}

export interface ViewerView {
  mediaKey: MediaKey;
  imageUrl: string | null;
  loading: boolean;
  statusText: string | null;
  infoText: string;
  selectionText: string;
  toggleText: string;
  tone: Tone;
  link: string;
  /** The photo's turn for viewing (0, 90, 180 or 270 degrees clockwise); on its side at 90 and 270. */
  rotationDeg: number;
  sideways: boolean;
  rotationText: string | null;
}

export interface SearchView {
  /** How Search works and which photos never appear (following the protection choices). */
  introText: string;
  /** The hint in the empty search field. */
  placeholderText: string;
  query: string;
  /** There is a search to clear (a description, examples or results). */
  canStartOver: boolean;
  searching: boolean;
  progressText: string | null;
  /** "300 best matches"; null before a search. How many are selected is on the Trash button. */
  resultText: string | null;
  /** "Trash marked (12)": what D trashes (the user, 2026-12-07). */
  trashButtonText: string;
  /** Space's checkbox: whether the selected photos are marked; null (not shown) while nothing is selected. */
  markState: MarkState | null;
  hiddenText: string | null;
  blockedText: string | null;
  /** While the analysis runs: a quiet note, drawn with a small spinner, that more may turn up. */
  stillLookingText: string | null;
  sort: Sort;
  sortButtons: SortButton[];
  /** How large the results are shown, and whether − and + can change it. */
  tilePx: number;
  canShrink: boolean;
  canGrow: boolean;
  more: ExampleView[];
  less: ExampleView[];
  /** How many results there are; the grid draws only those near the screen, each from [SearchModel.tileAt]. */
  count: number;
  /** The photo the keys act on, which the grid brings into view when [focusPulse] changes; null without results. */
  focusIndex: number | null;
  /** Changes with every new result list, so the screen can take keyboard focus off the search field. */
  resultsVersion: number;
  focusPulse: number;
  showMoreVisible: boolean;
  confirm: SearchConfirm | null;
  canHideSelected: boolean;
  notice: Notice | null;
  viewer: ViewerView | null;
}

const PAGE = 300;
const VIEWER_PX = 1024;

const BLOCKED_TEXT: Record<SearchBlocked, string> = {
  NOT_SCANNED: 'The library has not been scanned yet. Start a scan on the Scan tab.',
  SCAN_UNFINISHED: 'The library scan is unfinished, so no photo can be trashed. Finish it on the Scan tab.',
};

/**
 * The explanation above the search field. Which photos never appear follows the account's protection
 * choices; before the library is loaded it can't say which kinds those are.
 */
export function searchIntroText(protection: ProtectionChoices | null): string {
  const kinds = protection === null ? ['protected photos'] : [
    ...(protection.favourites ? ['favourites'] : []),
    ...(protection.albums ? ['photos in albums'] : []),
    ...(protection.archived ? ['archived photos'] : []),
    'photos you kept',
  ];
  const never = [...kinds, 'photos of unknown status'];
  const listed = never.length === 1 ? never[0] : `${never.slice(0, -1).join(', ')} and ${never.at(-1)}`;
  // How clicks select is said on each photo, and the keys are on their buttons (the user, 2026-12-07).
  return 'Describe what to search for (for example “meal prep boxes in plastic containers”, “printed documents”, “screenshots”). ' +
    `The strongest matches are shown; ${listed} never appear.`;
}

/** What a sweep did, in words: how many went to the trash queue, and how many were left out and why. */
function sweepText(queued: number, leftOut: number): string {
  const why = leftOut === 1
    ? 'it is protected now, gone from the library or already in the trash queue'
    : 'they are protected now, gone from the library or already in the trash queue';
  if (queued === 0) return `Nothing was moved to the trash: ${leftOut === 1 ? 'the selected photo changed since the search' : `the ${n(leftOut)} selected photos changed since the search`}; ${why}.`;
  const moved = `Moved ${count(queued, 'photo', 'photos')} to the trash queue. Z undoes it.`;
  return leftOut === 0 ? moved : `${moved} ${count(leftOut, 'photo was', 'photos were')} left out: ${why}.`;
}

/**
 * Where the outline at [index] of [before] goes once [gone] leave the results: the same photo when it
 * stays, otherwise the first one after it that stays (the last one when none does). After trashing
 * photos 1 to 50, that is photo 51, now first: not whichever photo slid into the old place.
 */
function indexAfterRemoving(before: SearchHit[], index: number, gone: Set<MediaKey>): number {
  const stayingBefore = before.slice(0, index).filter((hit) => !gone.has(hit.mediaKey)).length;
  const staying = before.length - before.filter((hit) => gone.has(hit.mediaKey)).length;
  return Math.min(stayingBefore, Math.max(0, staying - 1));
}

function photoDay(ms: number): string {
  if ([0, 315_532_800_000].some((d) => Math.abs(ms - d) <= 14 * 3_600_000)) return 'Date unknown';
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The current search: the words, their fingerprint, and the example photos. */
interface Query {
  text: string | null;
  textVector: Float32Array | null;
  more: MediaKey[];
  less: MediaKey[];
}

export class SearchModel {
  private usageSelectionRecorded = false;
  private usageSelectionEnabled = true;
  private readonly listeners = new Set<() => void>();
  private readonly decisionListeners = new Set<() => void>();
  private current: SearchView;

  private library: SearchLibrary | null = null;
  /** The saved data changed (a scan, an undo): the next search reads it again. The old copy stays until then, as the results on screen need it. */
  private libraryStale = false;
  private queryText = '';
  private query: Query | null = null;
  private limit = PAGE;
  private sort: Sort = 'best';
  /** Ranked strongest first; [shown] is the same in the chosen order. */
  private ranked: SearchHit[] = [];
  private shown: SearchHit[] = [];
  private hidden = { protectedOrUnknown: 0, alreadyApproved: 0, lessLike: 0 };
  /** The selection, the photo last clicked or moved to, and a Shift range's start (shared/gridSelection.ts). */
  private readonly grid: GridSelection = newSelection();
  /**
   * Marked for the trash with Space, apart from the selection, as on a Clutter page: a click elsewhere keeps them, and
   * D trashes them. Only among the results on screen.
   */
  private readonly marked = new Set<MediaKey>();
  /** Hidden only in this search, including refinements and Show more; never a saved decision. */
  private readonly hiddenResults = new Set<MediaKey>();
  private hasMore = false;
  private searching = false;
  private modelReady = false;
  /** The first text search is getting the AI model ready (it takes a while). */
  private loadingModel = false;
  private modelPercent: number | null = null;
  private confirming: 'trash' | 'hide' | null = null;
  private notice: Notice | null = null;
  private sequence = 0;
  private resultsVersion = 0;

  /** The grid's photos per row, as it measured them. */
  private columns = 1;
  private focusPulse = 0;
  private readonly size: PhotoSize;

  /** The results' and examples' thumbnails, fetched only for what the grid draws (a sharper one once the photos grow). */
  private readonly thumbs: Thumbnails;
  /** The results the grid draws now, first to last (none: last < first). */
  private drawn = { first: 0, last: -1 };
  private readonly large = new Map<MediaKey, string | null>();
  private viewerIndex: number | null = null;
  private readonly rotations = new ViewRotations();

  constructor(private readonly deps: SearchDeps) {
    this.size = new PhotoSize(TILE_SIZES, DEFAULT_SIZE, deps.sizeMemory);
    this.thumbs = new Thumbnails((thumbUrl, sizePx) => deps.preview(thumbUrl, sizePx), 'Search', () => this.publish());
    this.current = this.view();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): SearchView => this.current;

  /** [listener] hears when Search changed the saved decisions (a sweep, an undo), so Duplicates can rebuild its groups. */
  onDecisionsChanged(listener: () => void): () => void {
    this.decisionListeners.add(listener);
    return () => this.decisionListeners.delete(listener);
  }

  private decisionsChanged(): void {
    for (const l of this.decisionListeners) l();
  }

  /** The analysis is running now (the Scan tab's job): what is searched is what is analysed so far. */
  private analysing = false;

  setAnalysing(analysing: boolean): void {
    if (this.analysing === analysing) return;
    this.analysing = analysing;
    this.publish();
  }

  private publish(): void {
    if (this.usageSelectionEnabled && !this.usageSelectionRecorded && !this.searching && this.grid.selected.size > 0) {
      this.usageSelectionRecorded = true;
      emitUsage({ name: 'search_selected', params: {} });
    }
    this.current = this.view();
    for (const l of this.listeners) l();
  }

  private say(text: string, tone: Tone): void {
    this.notice = { text, tone, sequence: ++this.sequence, visibleMs: Math.min(4_000 + 70 * text.length, 15_000) };
  }

  // --- searching ---

  setQueryText(text: string): void {
    this.queryText = text;
    this.publish();
  }

  /** Enter in the search field, or the Search button: a new search by description (examples cleared). */
  searchText(): void {
    const text = this.queryText.trim();
    if (text === '') return;
    void this.run({ text, textVector: null, more: [], less: [] }, { resetHidden: true });
  }

  /** "Search more like these" from Duplicates: a new search by these example photos. */
  searchLike(mediaKeys: MediaKey[]): void {
    if (this.searching) return this.sayAndPublish('A search is still running. Try again when it has finished.', 'caution');
    this.queryText = '';
    this.say(`Searching for photos like the ${count(mediaKeys.length, 'photo', 'photos')} from the duplicate group.`, 'neutral');
    void this.run({ text: null, textVector: null, more: [...mediaKeys], less: [] }, { resetHidden: true });
  }

  /** M / L: the selected photos become examples to find more of, or fewer of; the search runs again. */
  addExamples(kind: 'more' | 'less'): void {
    if (this.grid.selected.size === 0) return this.sayAndPublish('Select a few example photos first.', 'caution');
    const base = this.query ?? { text: null, textVector: null, more: [], less: [] };
    const keys = [...this.grid.selected];
    const next: Query = kind === 'more'
      ? { ...base, more: [...new Set([...base.more, ...keys])], less: base.less.filter((k) => !this.grid.selected.has(k)) }
      : { ...base, less: [...new Set([...base.less, ...keys])], more: base.more.filter((k) => !this.grid.selected.has(k)) };
    if (next.text === null && next.more.length === 0) return this.sayAndPublish('“Less like these” needs something to search for: a description or photos to find more of.', 'caution');
    // Keep the selection for more-like refinements; the less-like examples are no longer selected.
    void this.run(next, { keepSelection: kind === 'more', usageKind: 'examples' });
  }

  /** The × on an example: it no longer counts; the search runs again (unless nothing is left to look for). */
  removeExample(mediaKey: MediaKey): void {
    if (!this.query) return;
    const next = { ...this.query, more: this.query.more.filter((k) => k !== mediaKey), less: this.query.less.filter((k) => k !== mediaKey) };
    if (next.text === null && next.more.length === 0) {
      this.query = next;
      this.ranked = [];
      this.shown = [];
      this.hasMore = false;
      this.grid.selected.clear();
      this.marked.clear();
      this.confirming = null;
      this.resetFocus();
      return this.publish();
    }
    void this.run(next);
  }

  /** Start over: no description, no examples, no results. */
  startOver(): void {
    if (this.searching) return;
    this.queryText = '';
    this.query = null;
    this.ranked = [];
    this.shown = [];
    this.hidden = { protectedOrUnknown: 0, alreadyApproved: 0, lessLike: 0 };
    this.grid.selected.clear();
    this.marked.clear();
    this.hiddenResults.clear();
    this.hasMore = false;
    this.confirming = null;
    this.resetFocus();
    this.resultsVersion++;
    this.publish();
  }

  /** The library or the decisions changed (a scan finished, a decision in Duplicates): the next search reads them again. */
  libraryChanged(): void {
    this.libraryStale = true;
  }

  private sayAndPublish(text: string, tone: Tone): void {
    this.say(text, tone);
    this.publish();
  }

  /** Runs [query]; [keepSelection]: the selected photos still among the results stay selected. */
  private async run(query: Query, { keepSelection = false, resetHidden = false, trackUsage = true, usageKind }: {
    keepSelection?: boolean; resetHidden?: boolean; trackUsage?: boolean; usageKind?: 'text' | 'like' | 'examples';
  } = {}): Promise<void> {
    if (this.searching) return;
    const startedAt = Date.now();
    const searchKind = usageKind ?? (query.text !== null ? (query.more.length || query.less.length ? 'examples' : 'text') : query.less.length ? 'examples' : 'like');
    this.usageSelectionEnabled = trackUsage;
    this.usageSelectionRecorded = false;
    if (trackUsage) emitUsage({ name: 'search_submitted', params: { search_kind: searchKind } });
    this.searching = true;
    this.notice = this.notice?.tone === 'neutral' ? this.notice : null;
    this.publish();
    try {
      if (!this.library || this.libraryStale) {
        this.library = await this.deps.loadLibrary();
        this.libraryStale = false;
      }
      if (this.library.blocked) {
        this.query = query;
        this.ranked = [];
        this.shown = [];
        this.hasMore = false;
        this.grid.selected.clear();
        this.marked.clear();
        this.confirming = null;
        if (trackUsage) emitUsage({ name: 'search_results', params: { search_kind: searchKind, state: 'blocked', duration_bucket: durationBucket(Date.now() - startedAt) } });
        return;
      }
      let textVector = query.textVector;
      if (query.text !== null && textVector === null) {
        const modelStart = Date.now();
        if (!this.modelReady) emitUsage({ name: 'model_load_started', params: { feature: 'search' } });
        this.loadingModel = !this.modelReady;
        this.publish();
        textVector = await this.deps.embedQuery(query.text, (fraction) => {
          this.modelPercent = fraction < 1 ? Math.floor(fraction * 100) : null;
          this.publish();
        });
        if (!this.modelReady) emitUsage({ name: 'model_ready', params: { feature: 'search', duration_bucket: durationBucket(Date.now() - modelStart) } });
        this.modelReady = true;
      }
      this.query = { ...query, textVector };
      if (resetHidden) this.hiddenResults.clear();
      this.limit = PAGE;
      this.rank();
      this.keepSelectedResults(keepSelection);
      this.confirming = null;
      this.resetFocus();
      this.resultsVersion++;
      this.wantDrawn();
      if (trackUsage) emitUsage({ name: 'search_results', params: { search_kind: searchKind, state: this.shown.length ? 'usable' : 'empty', duration_bucket: durationBucket(Date.now() - startedAt) } });
    } catch (error) {
      if (this.loadingModel) reportModelFailure('search', 'search: loading the AI model', error);
      else reportFailure('search', 'search: searching', error);
      this.say(error instanceof Error ? error.message : String(error), 'negative');
    } finally {
      this.searching = false;
      this.loadingModel = false;
      this.modelPercent = null;
      this.publish();
    }
  }

  /**
   * After a new search: what is selected is only ever among the results on screen, so a
   * selected photo no longer among them is no longer selected (and the user is told).
   */
  private keepSelectedResults(keep: boolean): void {
    if (!keep) {
      this.grid.selected.clear();
      this.marked.clear();
      return;
    }
    const results = new Set(this.ranked.map((h) => h.mediaKey));
    const dropped = [...this.grid.selected].filter((key) => !results.has(key));
    for (const key of dropped) this.grid.selected.delete(key);
    const unmarked = [...this.marked].filter((key) => !results.has(key));
    for (const key of unmarked) this.marked.delete(key);
    if (dropped.length > 0) {
      this.say(`${count(dropped.length, 'selected photo is', 'selected photos are')} no longer among the best matches, so ${dropped.length === 1 ? 'it is' : 'they are'} not selected now.`, 'caution');
    } else if (unmarked.length > 0) {
      this.say(`${count(unmarked.length, 'marked photo is', 'marked photos are')} no longer among the best matches, so ${unmarked.length === 1 ? 'it is' : 'they are'} not marked for the trash now.`, 'caution');
    }
  }

  /** Ranks the library for the current query, keeping the strongest [limit]. */
  private rank(): void {
    const library = this.library!;
    const query = this.query!;
    const vectorOf = (key: MediaKey) => library.photos.get(key)?.vector;
    const more = query.more.map(vectorOf).filter((v): v is Float32Array => v !== undefined);
    const less = query.less.map(vectorOf).filter((v): v is Float32Array => v !== undefined);
    if (query.textVector === null && more.length === 0) {
      throw new Error('None of the chosen photos has been analysed yet. Check for new photos on the Scan tab first.');
    }
    const candidates = [...library.photos.values()].filter((photo) => !this.hiddenResults.has(photo.mediaKey));
    const result = rankSearch(candidates, { text: query.textVector, more, less }, this.limit);
    this.ranked = result.hits;
    this.hasMore = result.hits.length >= this.limit;
    this.hidden = { protectedOrUnknown: result.protectedOrUnknownHidden, alreadyApproved: result.alreadyApprovedHidden, lessLike: result.lessLikeHidden };
    this.applySort();
  }

  private applySort(): void {
    const taken = (h: SearchHit) => this.library!.photos.get(h.mediaKey)!.takenAtMs;
    this.shown = this.sort === 'best' ? [...this.ranked]
      : [...this.ranked].sort((a, b) => (this.sort === 'newest' ? taken(b) - taken(a) : taken(a) - taken(b)));
  }

  setSort(sort: Sort): void {
    if (sort === this.sort) return;
    this.sort = sort;
    if (this.query && this.library) this.applySort();
    this.resetFocus();
    this.wantDrawn();
    this.resultsVersion++;
    this.publish();
  }

  /** Show more: the next 300 matches; the selection and the photo in focus stay. */
  showMore(): void {
    if (!this.query || !this.library || this.searching) return;
    const focusedKey = this.shown[this.grid.focus]?.mediaKey;
    this.limit += PAGE;
    try {
      this.rank();
    } catch (error) {
      this.say(error instanceof Error ? error.message : String(error), 'negative');
    }
    const index = this.shown.findIndex((h) => h.mediaKey === focusedKey);
    this.grid.focus = Math.max(0, index);
    this.grid.rangeStart = null;
    this.wantDrawn();
    this.publish();
  }

  // --- selection: one outline, as in a file manager ---

  private resetFocus(): void {
    this.grid.focus = 0;
    this.grid.rangeStart = null;
  }

  /** The grid's photos per row, so up and down move by a whole row. */
  columnsMeasured = (columns: number): void => {
    this.columns = Math.max(1, columns);
  };

  /** − and +: the results one size smaller or larger; the outlined photo stays in view. */
  resize(delta: 1 | -1): void {
    if (!this.size.change(delta)) {
      return this.sayAndPublish(delta > 0 ? 'The photos are at their largest.' : 'The photos are at their smallest.', 'caution');
    }
    // Sharper thumbnails for what is drawn; the grid reports where its rows fall at the new size too.
    this.wantDrawn();
    this.focusPulse++;
    this.publish();
  }

  /** The examples' thumbnails, for those not fetched yet. */
  loadExampleThumbs(): void {
    for (const mediaKey of this.exampleKeys()) this.want(mediaKey);
  }

  private exampleKeys(): MediaKey[] {
    return [...(this.query?.more ?? []), ...(this.query?.less ?? [])];
  }

  private resultsOrSay(): boolean {
    if (this.shown.length > 0) return true;
    this.sayAndPublish(this.query ? 'No results to act on.' : 'No results yet. Describe the photos above and press Enter.', 'caution');
    return false;
  }

  /** Arrows: the selection moves as in a file manager (shared/gridSelection.ts); Shift extends a range. */
  focusMove(dx: number, dy: number, held = false, extend = false): void {
    if (!this.resultsOrSay()) return;
    const moved = moveBy(this.grid, this.shownKeys(), this.columns, dx, dy, held, extend);
    if (moved === 'held') return;
    if (moved === 'changed') this.confirming = null;
    this.focusPulse++;
    this.publish();
  }

  private shownKeys(): MediaKey[] {
    return this.shown.map((hit) => hit.mediaKey);
  }

  /**
   * A click selects just this photo. Ctrl/Cmd-click adds or removes it without changing the others.
   * Shift selects the range from the photo last clicked; Ctrl/Cmd with Shift adds the range.
   */
  tileClicked(index: number, shift: boolean, additive = false): void {
    if (index < 0 || index >= this.shown.length) return;
    if (clickAt(this.grid, this.shownKeys(), index, shift, additive)) this.focusPulse++;
    this.confirming = null;
    this.publish();
  }

  /** A click on blank tab space clears the selection. */
  clearSelection(): void {
    if (this.grid.selected.size === 0 && this.confirming === null) return;
    clearSelection(this.grid);
    this.confirming = null;
    this.publish();
  }

  /** A: select every result; when they all are already, clear the selection. */
  selectAll(): void {
    if (!this.resultsOrSay()) return;
    selectAllOf(this.grid, this.shownKeys());
    this.confirming = null;
    this.publish();
  }

  // --- hiding results ---

  /** H / Hide from results: one selected photo at once, several only after confirmation. */
  hideSelected(): void {
    if (this.searching) return;
    if (this.grid.selected.size === 0) return this.sayAndPublish('Select photos to hide from these results first.', 'caution');
    if (this.grid.selected.size === 1) return this.hideResults([...this.grid.selected]);
    if (this.viewerIndex !== null) this.viewerClose();
    this.confirming = 'hide';
    this.publish();
  }

  /** The × on a result hides only that photo, whether selected or not. */
  hideResult(mediaKey: MediaKey): void {
    if (this.searching || !this.shown.some((hit) => hit.mediaKey === mediaKey)) return;
    this.hideResults([mediaKey], false);
  }

  private hideResults(keys: MediaKey[], focusFeedback = true): void {
    const before = this.shown;
    for (const key of keys) {
      this.hiddenResults.add(key);
      this.grid.selected.delete(key);
      this.marked.delete(key);
    }
    this.ranked = this.ranked.filter((hit) => !this.hiddenResults.has(hit.mediaKey));
    this.shown = this.shown.filter((hit) => !this.hiddenResults.has(hit.mediaKey));
    this.grid.focus = indexAfterRemoving(before, this.grid.focus, this.hiddenResults);
    if (this.viewerIndex !== null) {
      this.viewerIndex = this.shown.length === 0 ? null : indexAfterRemoving(before, this.viewerIndex, this.hiddenResults);
      if (this.viewerIndex !== null) this.loadLarge();
    }
    this.grid.rangeStart = null;
    this.confirming = null;
    this.wantDrawn();
    if (focusFeedback) this.focusPulse++;
    this.say(`Hidden ${count(keys.length, 'photo', 'photos')} from these results. Nothing was trashed. A new search shows them again.`, 'neutral');
    this.publish();
  }

  // --- the sweep ---

  /**
   * Space: marks the selected photos for the trash, or unmarks them when they all are already, as on a Clutter page
   * and as Space toggles the trash in Duplicates (the user, 2026-12-07).
   */
  markSelected(): void {
    if (this.searching) return;
    if (this.grid.selected.size === 0) return this.sayAndPublish('Select photos first, then press Space to mark them for the trash.', 'caution');
    const keys = [...this.grid.selected];
    markOrUnmark(this.marked, keys);
    this.confirming = null;
    this.publish();
  }

  /** The marked photos, in the order shown. */
  private markedKeys(): MediaKey[] {
    return this.shownKeys().filter((key) => this.marked.has(key));
  }

  /** D: asks to confirm moving the marked photos to the trash. */
  approve(): void {
    if (this.marked.size === 0) return this.sayAndPublish('Mark photos for the trash first: select them and press Space.', 'caution');
    // On a scan out of date the sweep is queued all the same; the trash queue checks for new photos before sending.
    if (this.confirming === 'trash') return this.sayAndPublish('Press Enter to move them to the trash, or Esc to cancel.', 'caution');
    this.confirming = 'trash';
    emitUsage({ name: 'trash_confirmation', params: { action: 'shown' } });
    this.publish();
  }

  /** Enter: confirms while asking; otherwise views the outlined photo large. */
  enter(): void {
    if (this.confirming === 'hide') return this.hideResults([...this.grid.selected]);
    if (this.confirming === 'trash') return void this.confirm();
    if (!this.resultsOrSay()) return;
    this.openViewer(this.grid.focus);
  }

  /** Esc: cancels the question. */
  cancel(): void {
    if (!this.confirming) return;
    if (this.confirming === 'trash') emitUsage({ name: 'trash_confirmation', params: { action: 'cancelled' } });
    this.confirming = null;
    this.publish();
  }

  private async confirm(): Promise<void> {
    const keys = this.markedKeys();
    this.confirming = null;
    let result: SweepResult;
    try {
      result = await this.deps.sweep(keys);
    } catch (error) {
      return this.sayAndPublish(error instanceof Error ? error.message : 'Moving to the trash failed.', 'negative');
    }
    const { queued, leftOut } = result;
    if (queued.length === 0) emitUsage({ name: 'feature_blocked', params: { feature: 'search', reason: 'protection' } });
    if (queued.length > 0) this.decisionsChanged();
    // The queued ones are in the trash queue now: gone from the results, and from future searches.
    for (const key of queued) {
      const photo = this.library?.photos.get(key);
      if (photo) photo.approved = true;
    }
    // The ones left out changed since the search (protected now, or queued elsewhere): they go too, and
    // the next search reads the saved data again to show them as they are.
    for (const key of leftOut) {
      const photo = this.library?.photos.get(key);
      if (photo) photo.eligible = false;
    }
    if (leftOut.length > 0) this.libraryStale = true;
    const gone = new Set(keys);
    this.grid.focus = indexAfterRemoving(this.shown, this.grid.focus, gone);
    this.ranked = this.ranked.filter((h) => !gone.has(h.mediaKey));
    this.shown = this.shown.filter((h) => !gone.has(h.mediaKey));
    this.hidden.alreadyApproved += queued.length;
    this.grid.selected.clear();
    for (const key of keys) this.marked.delete(key);
    this.grid.rangeStart = null;
    this.wantDrawn();
    // The photos above may have gone: the outlined one is brought back into view.
    this.focusPulse++;
    this.say(sweepText(queued.length, leftOut.length), leftOut.length > 0 ? 'caution' : 'positive');
    this.publish();
  }

  /** Z: undoes the newest decision (a sweep, or one made in Duplicates); the search runs again to show it. */
  undo(): void {
    void (async () => {
      const undone = await this.deps.undo();
      if (undone === null) return this.sayAndPublish('Nothing to undo.', 'caution');
      this.decisionsChanged();
      this.libraryStale = true;
      if (this.query) await this.run(this.query, { trackUsage: false });
      this.say(undone.kind === 'APPROVED' ? 'Undid the trashing: photos not yet sent are cancelled and any already trashed are restored' : 'Undid the last decision in Duplicates', 'positive');
      this.publish();
    })().catch((error: unknown) => {
      console.error('Photo Cleaner: undo failed', error);
      this.sayAndPublish(ACTION_FAILED, 'negative');
    });
  }

  // --- thumbnails and the viewer ---

  /**
   * A Google Photos tab signed in to this account answers again (the user opened Google Photos or signed in): the
   * thumbnails that failed meanwhile ("open Google Photos") are fetched again, for the results and examples still shown.
   * A tile that stays in view is not seen coming into view again, so it would not ask by itself.
   */
  photosReachable(): void {
    if (!this.thumbs.forgetErrors()) return;
    this.wantDrawn();
    this.publish();
  }

  /** The grid draws results [first] to [last]: their thumbnails are fetched, and what scrolled away no longer waits. */
  rangeShown = (first: number, last: number): void => {
    this.drawn = { first, last };
    this.wantDrawn();
  };

  /** Only the examples' and the drawn results' thumbnails wait to be fetched (or a sharper one, after the photos grew). */
  private wantDrawn(): void {
    this.thumbs.dropWaiting();
    this.loadExampleThumbs();
    const { first, last } = this.drawn;
    for (let i = Math.max(0, first); i <= last && i < this.shown.length; i++) this.want(this.shown[i]!.mediaKey);
  }

  private want(mediaKey: MediaKey): void {
    this.thumbs.want(mediaKey, this.library?.photos.get(mediaKey)?.thumbUrl ?? null, this.size.current.previewPx);
  }

  openViewer(index: number): void {
    if (index < 0 || index >= this.shown.length) return;
    this.confirming = null;
    this.viewerIndex = index;
    this.loadLarge();
    this.publish();
  }

  viewerStep(delta: number): void {
    if (this.viewerIndex === null) return;
    this.viewerIndex = Math.min(Math.max(this.viewerIndex + delta, 0), this.shown.length - 1);
    this.loadLarge();
    this.publish();
  }

  viewerClose(): void {
    if (this.viewerIndex === null) return;
    this.grid.focus = this.viewerIndex;
    this.grid.rangeStart = null;
    this.viewerIndex = null;
    this.publish();
  }

  /** Space in the viewer: the photo shown is marked for the trash or unmarked, as Space does on the grid. */
  viewerToggle(): void {
    if (this.viewerIndex === null) return;
    toggleMark(this.marked, this.shown[this.viewerIndex]!.mediaKey);
    this.confirming = null;
    this.publish();
  }

  /** R and the rotate buttons: the photo shown a quarter turn clockwise (1) or back (−1), for viewing only. */
  viewerRotate(delta: 1 | -1): void {
    if (this.viewerIndex === null) return;
    this.rotations.turn(this.shown[this.viewerIndex]!.mediaKey, delta);
    this.publish();
  }

  private loadLarge(): void {
    for (const offset of [0, 1, -1, 2]) {
      const hit = this.shown[this.viewerIndex! + offset];
      const photo = hit && this.library?.photos.get(hit.mediaKey);
      if (!photo?.thumbUrl || this.large.has(photo.mediaKey)) continue;
      this.large.set(photo.mediaKey, null);
      void this.deps.preview(photo.thumbUrl, VIEWER_PX).then(
        (url) => this.large.set(photo.mediaKey, url),
        (e: unknown) => {
          previewProblem('Search viewer', e);
          this.large.set(photo.mediaKey, 'failed');
        },
      ).finally(() => this.publish());
    }
  }

  // --- what the screen shows ---

  /** The result at [index], drawn only while it is near the screen. */
  tileAt(index: number): SearchTile {
    const h = this.shown[index]!;
    const selected = this.grid.selected.has(h.mediaKey);
    const trash = this.marked.has(h.mediaKey);
    return {
      mediaKey: h.mediaKey,
      imageUrl: this.thumbs.url(h.mediaKey),
      selected,
      trash,
      note: trash ? 'Trash' : null,
      className: ['search-tile', ...(selected ? ['selected'] : []), ...(trash ? ['trash'] : [])].join(' '),
      current: index === this.grid.focus,
      caption: this.caption(h),
      link: `https://photos.google.com/photo/${h.mediaKey}`,
      error: this.thumbs.error(h.mediaKey),
      title: SELECT_HELP,
    };
  }

  private caption(h: SearchHit): string {
    return `${photoDay(this.library!.photos.get(h.mediaKey)!.takenAtMs)} · match #${h.rank}`;
  }

  view(): SearchView {
    const hiddenParts = [
      ...(this.hiddenResults.size > 0 ? [`${count(this.hiddenResults.size, 'photo', 'photos')} hidden from these results`] : []),
      ...(this.hidden.protectedOrUnknown > 0 ? [`${count(this.hidden.protectedOrUnknown, 'protected or unknown photo', 'protected or unknown photos')} hidden`] : []),
      ...(this.hidden.alreadyApproved > 0 ? [`${n(this.hidden.alreadyApproved)} already in the trash queue hidden`] : []),
      ...(this.hidden.lessLike > 0 ? [`${n(this.hidden.lessLike)} more like the unwanted examples hidden`] : []),
    ];
    const example = (mediaKey: MediaKey): ExampleView => ({ mediaKey, imageUrl: this.thumbs.url(mediaKey) });
    return {
      introText: searchIntroText(this.library?.protection ?? null),
      placeholderText: 'What would you like to search for?',
      query: this.queryText,
      canStartOver: this.query !== null || this.queryText !== '',
      searching: this.searching,
      progressText: !this.searching ? null
        : this.modelPercent !== null ? `Searching… downloading the AI model (once): ${this.modelPercent}%`
          : this.loadingModel ? 'Searching… the first search also gets the AI model ready on the graphics card (about 10–20 s).'
            : 'Searching…',
      resultText: this.query && !this.library?.blocked ? count(this.shown.length, 'best match', 'best matches') : null,
      trashButtonText: `Trash marked (${n(this.marked.size)})`,
      markState: this.grid.selected.size === 0 ? null : markStateOf([...this.grid.selected], this.marked),
      hiddenText: this.query && hiddenParts.length > 0 ? hiddenParts.join(' · ') : null,
      blockedText: this.library?.blocked ? BLOCKED_TEXT[this.library.blocked] : null,
      stillLookingText: this.analysing && !this.library?.blocked ? STILL_LOOKING_SEARCH_TEXT : null,
      sort: this.sort,
      sortButtons: SORTS.map((s) => ({ ...s, selected: s.id === this.sort })),
      tilePx: this.size.current.tilePx,
      canShrink: this.size.canShrink,
      canGrow: this.size.canGrow,
      more: (this.query?.more ?? []).map(example),
      less: (this.query?.less ?? []).map(example),
      count: this.shown.length,
      focusIndex: this.shown.length === 0 ? null : this.grid.focus,
      resultsVersion: this.resultsVersion,
      focusPulse: this.focusPulse,
      showMoreVisible: this.hasMore,
      canHideSelected: this.grid.selected.size > 0 && !this.searching,
      confirm: this.confirmView(),
      notice: this.notice,
      viewer: this.viewerIndex === null ? null : this.viewerView(this.viewerIndex),
    };
  }

  private confirmView(): SearchConfirm | null {
    if (this.confirming === 'hide') {
      return {
        kind: 'hide',
        title: 'Hide from results?',
        lines: [`Hide ${count(this.grid.selected.size, 'selected photo', 'selected photos')} from these results? Nothing will be trashed. A new search will show them again.`],
        buttonText: 'Hide from results',
        ...confirmLook(false),
      };
    }
    if (this.confirming === 'trash') {
      return {
        kind: 'trash',
        title: 'Move to the trash?',
        lines: [`Move ${count(this.marked.size, 'photo', 'photos')} to the trash? They go to Google Photos' trash, where they stay for ${TRASH_DAYS} days.`],
        buttonText: 'Move to trash',
        ...confirmLook(true),
      };
    }
    return null;
  }

  private viewerView(index: number): ViewerView {
    const hit = this.shown[index]!;
    const large = this.large.get(hit.mediaKey);
    const failed = large === 'failed';
    const marked = this.marked.has(hit.mediaKey);
    return {
      mediaKey: hit.mediaKey,
      imageUrl: (large && !failed ? large : null) ?? this.thumbs.url(hit.mediaKey),
      loading: large === null || large === undefined,
      statusText: failed ? 'The large preview could not be loaded; showing the thumbnail.' : large ? null : 'Loading the large preview…',
      infoText: `${index + 1} of ${n(this.shown.length)} · ${this.caption(hit)}`,
      selectionText: markedText(marked),
      toggleText: 'Toggle trash',
      tone: marked ? 'negative' : 'neutral',
      link: `https://photos.google.com/photo/${hit.mediaKey}`,
      ...this.rotations.of(hit.mediaKey),
    };
  }
}
