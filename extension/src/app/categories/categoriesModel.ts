// The Categories tab (docs/categories-tab.md): the list of categories, each category's or tag's review page, Keep
// (shared with the other tabs), the confirm with its Undo, and each fold's "Trashed from here" with Restore. The state machine lives here,
// and view() works out every text the screen shows; the screen (review/Categories.tsx) only draws it.

import { STILL_LOOKING_TEXT } from '../shared/stillLooking';
import { count, n } from '../shared/format';
import { emitUsage } from '../shared/usageClient';
import { reportFailure } from '../shared/failureReason';
import type { UsageEvent } from '../shared/usage';
import { PhotoSize, type SizeMemory } from '../shared/photoSize';
import { ViewRotations } from '../shared/viewRotation';
import { clearSelection, clickAt, moveBy, newSelection, SELECT_HELP, selectAllOf, selectOnly, markStateOf, type GridSelection, type MarkState } from '../shared/gridSelection';
import { Thumbnails } from '../shared/thumbnails';
import { previewProblem } from '../shared/googleProblems';
import { TRASH_DAYS } from '../shared/constants';
import { confirmLook, type ConfirmBarView } from '../shared/confirm';
import { markedText, markOrUnmark, toggleMark } from '../shared/marking';
import type { ProtectionChoices } from '../shared/preferences';
import { ACTION_FAILED, KEPT_NOTE, LAST_COPY_NOTE, STOP_KEEPING } from '../duplicates/reviewModel';
import { TILE_SIZES, type SearchBlocked } from '../search/searchModel';
import type { NewChoice } from './choices';
import type { KeptBy } from '../shared/kept';
import { HARD_TO_SAY, type Place } from './places';
import { BIG_CATEGORY_PHOTOS, sortingDue } from './milestones';
import type { Face } from '../ai/faces';
import type { Quality } from '../ai/quality';
import { historyView, recentBatches, restorableFrom, type HistoryView } from './history';
import type { DedupKey, MediaKey } from '../../shared/ids';

/** How a category is offered: clutter is suggested for the trash; keep and neutral are not; a tag is like clutter; Hard to say is apart. */
/** What the status bar says of Clutter's sorting ([CategoriesModel.workStatus]). */
export interface ClutterWork {
  /** A sorting runs that nobody asked for by opening the tab; `first`: the first one. */
  sorting: 'first' | 'later' | null;
  /**
   * The last sorting found this many new clutter photos; null when none. The first sorting after the page opened finds nothing: it
   * counts the clutter there was already, which was announced again at every reload before (2026-12-31).
   */
  found: { photos: number } | null;
}

export type PlaceKind = 'clutter' | 'keep' | 'neutral' | 'tag' | 'hard';

/** A category or tag the tab can show, in the shipped list's order (Hard to say last). */
export interface PlaceInfo {
  id: string;
  label: string;
  about: string;
  kind: PlaceKind;
}

export type ProtectionReason = 'FAVOURITE' | 'IN_ALBUM' | 'ARCHIVED' | 'KEPT_BY_YOU';
export type PhotoStatus = 'trashable' | 'protected' | 'unknown';

/** What the tab knows about one analysed photo of the latest library scan. */
export interface CategoriesPhoto {
  mediaKey: MediaKey;
  dedupKey: DedupKey;
  takenAtMs: number;
  takenOffsetMs: number | null;
  thumbUrl: string | null;
  vector: Float32Array;
  /** The faces the analysis found in it (none: looked at, no face). */
  faces: readonly Face[];
  /** As the protection settings now say: may be trashed, protected, or of unknown status (never trashed). */
  status: PhotoStatus;
  /** Why it is protected now. */
  protectedBy: ProtectionReason[];
  /** For a photo that may be trashed: what would protect it with every protection on (album protection is off…). */
  unprotected: ProtectionReason[];
  /** In the trash queue already. */
  approved: boolean;
  /** In Google's own screenshot album, as the latest scan read it: in the Screenshots tag whatever the AI says. */
  googleScreenshot: boolean;
  /** As the analysis measured it beside the fingerprint: sorting's sharpness check reads it. */
  quality: Quality;
}

export interface CategoriesLibrary {
  blocked: SearchBlocked | null;
  /** Out of date (duplicates/latestScan.ts): categories show, but nothing is trashed until it is checked again. */
  scanOutOfDate: boolean;
  /** The analysed photos, with a fingerprint and their faces looked for (videos and photos not analysed yet are not sorted). */
  photos: Map<MediaKey, CategoriesPhoto>;
  /** Every photo in the library scan, analysed or not. */
  photosInLibrary: number;
  protection: ProtectionChoices;
  /** The photos the user kept, in any tab, with why (shared/kept.ts): never offered for the trash. */
  kept: ReadonlyMap<MediaKey, KeptBy>;
}

/** One trashing from a category or a tag, as "Trashed from here" lists it. */
export interface Batch {
  decisionId: number;
  place: string;
  /** The category's name when it was trashed from. */
  label: string;
  photos: number;
  atMs: number;
  undone: boolean;
  /** Photos waiting to be restored, and restored (found back in the library). */
  restoring: number;
  restored: number;
  /** Photos that couldn't be restored: deleted for good, as Google Photos' trash was emptied. */
  deletedForGood: number;
  /** Photos taken back by an undo before they were sent: they never left the library. */
  cancelled: number;
}

export interface CategoryTrashResult {
  queued: MediaKey[];
  leftOut: MediaKey[];
  /** The batch's decision, for its Undo; null when nothing was queued. */
  decisionId: number | null;
}

export interface CategoriesDeps {
  /** Every category and tag the tab can show, in order, Hard to say last. */
  places: PlaceInfo[];
  /** The shipped list's version, kept with each choice. */
  listVersion: string;
  /**
   * The library as the latest scan, the decisions and the kept photos have it. [reuseAnalysis]: only decisions or kept
   * photos changed since the last read, so its fingerprints and faces are used again: reading a large library's takes
   * seconds and froze the review tab at every decision (a 48,000-photo library on Linux, 2026-12-18).
   */
  loadLibrary(reuseAnalysis?: boolean): Promise<CategoriesLibrary>;
  /** Each photo's category and tags ([sortLibrary]); [say] tells what it is doing. */
  sort(photos: CategoriesPhoto[], say: (text: string) => void): Promise<Place[]>;
  /**
   * The library's moments of near-duplicates, by the shared grouping rules (duplicates/session.ts' duplicateMoments):
   * a page shows each moment's photos together, not spread over it (the user, 2026-12-18).
   */
  moments(): Promise<MediaKey[][]>;
  /** Saves Keep and Stop keeping (the choices store), which every tab reads as the kept photos. */
  recordChoices(choices: NewChoice[]): Promise<void>;
  /** Checks each photo again against a fresh scan and queues those still trashable, as one batch of [place]; throws with the reason if it can't. */
  trash(place: PlaceInfo, mediaKeys: MediaKey[]): Promise<CategoryTrashResult>;
  /** Undoes a batch: cancels what wasn't sent, restores what was; false when it was undone already. */
  undoBatch(decisionId: number): Promise<boolean>;
  batches(): Promise<Batch[]>;
  /** A description's fingerprint, for the Like box; the first call gets the AI model ready. */
  embedQuery(text: string, onProgress: (fraction: number) => void): Promise<Float32Array>;
  preview(thumbUrl: string, sizePx: number): Promise<string>;
  sizeMemory: SizeMemory;
  now(): number;
  /** A random number in [0, 1), for Hard to say's sample. */
  random(): number;
}

export type Tone = 'positive' | 'caution' | 'negative' | 'neutral';

export interface Notice {
  text: string;
  tone: Tone;
  sequence: number;
  visibleMs: number;
}

/** Categories with fewer photos than this go under "A few more". */
export const FEW = 20;
/** How many of a fold's surest and least sure photos it shows. */
export const SUREST_SHOWN = 8;
export const LEAST_SURE_SHOWN = 10;
/** Hard to say has no surest or least sure worth showing, only what it holds: this many of its photos at random. */
export const SAMPLE_SHOWN = 20;
/** The history of every trashing still in Google Photos' trash, behind the list's history icon. */
export const RECENTLY_TRASHED = 'recently-trashed';
/** The id of a category's or tag's "Trashed from here", behind its review page's history icon. */
export const trashedFromHereId = (placeId: string): string => `trashed:${placeId}`;
/**
 * K's button and its question's: keep these, never offer them for the trash again, in any tab (the user, 2026-12-08:
 * most people don't want to correct the categories, they want never to be offered a photo again). It was "Doesn’t
 * belong", which hid a photo from one category; those photos are kept now (shared/kept.ts).
 */
export const KEEP = 'Keep';
/** A kept photo's label, on its tile. */
export const KEPT_BY_YOU = 'Kept by you';
const KEPT_TITLE = 'Kept by you: never offered for the trash, in any tab. Select it and press K to stop keeping it.';
/** "3 kept", in a fold's and a page's counts. */
const keptCount = (k: number): string => `${n(k)} kept`;
const VIEWER_PX = 1024;

export type Sort = 'best' | 'least' | 'newest' | 'oldest' | 'like';
export interface SortButton {
  id: Exclude<Sort, 'like'>;
  label: string;
  selected: boolean;
}
export const SORTS: { id: Exclude<Sort, 'like'>; label: string }[] = [
  { id: 'best', label: 'Best' }, { id: 'least', label: 'Least sure' }, { id: 'newest', label: 'Newest' }, { id: 'oldest', label: 'Oldest' },
];

export interface PreviewTile {
  mediaKey: MediaKey;
  imageUrl: string | null;
  error: string | null;
  /** Kept by the user: drawn with the lock, like other protected photos, and "Kept by you". */
  kept: boolean;
  /** "Kept by you" on a kept photo, drawn as a label. */
  note: string | null;
  status: PhotoStatus;
  /** Drawn with a lock: protected. */
  locked: boolean;
  /** Its class: kept, and dimmed when it can't be trashed. */
  className: string;
  title: string;
}

/** A row of a fold's preview photos under its label. */
export interface PreviewRowView {
  label: string;
  tiles: PreviewTile[];
}

export interface FoldView {
  id: string;
  name: string;
  about: string;
  countText: string;
  open: boolean;
  focused: boolean;
  /** Its class: open, and outlined while the arrows are on it. */
  className: string;
  /** Only a category or tag has a review page; "A few more" holds folds instead. */
  canReview: boolean;
  /** Surest and least sure; for Hard to say, a random sample. Rows without photos left out. */
  previews: PreviewRowView[];
  /** "A few more": its smaller categories, folds of their own. */
  folds: FoldView[];
}

export interface SectionView {
  title: string;
  intro: string;
  folds: FoldView[];
}

export interface ChipView {
  id: string;
  text: string;
}

export interface ConfirmView extends ConfirmBarView {
  /** Trashing (D), or keeping several photos (K). */
  kind: 'trash' | 'keep';
  /** The least sure photos were never on screen: [Show them] and [Trash anyway] instead of Trash. */
  leastSureUnseen: boolean;
}

export interface ReviewTile {
  mediaKey: MediaKey;
  imageUrl: string | null;
  error: string | null;
  selected: boolean;
  /**
   * Marked for the trash with Space, so D trashes it: framed in red with "Trash" on it (the user, 2026-12-07). The
   * selection is only the plain outline, and a photo can be both.
   */
  trash: boolean;
  /** Kept by the user: drawn with the lock, like other protected photos. */
  kept: boolean;
  /** "Kept by you" on a kept photo, or "Trash" on one D would trash, drawn as a label. */
  note: string | null;
  status: PhotoStatus;
  /** Drawn with a lock: protected. */
  locked: boolean;
  /** Its class: selected, marked for the trash, kept, and dimmed when it can't be trashed. */
  className: string;
  caption: string;
  badges: string[];
  /** Said on hover: why it is protected, or what clicking does. */
  title: string;
  link: string;
}

export interface ReviewPageView {
  id: string;
  title: string;
  about: string;
  /** For keep and neutral categories: these are not suggestions. */
  kindNote: string | null;
  /** How many photos and how many are protected or kept; how many are selected is on the Trash button. */
  barText: string;
  /** "Trash marked (2)": the photos D would trash (the user, 2026-12-07). */
  trashButtonText: string;
  /** Space's checkbox: whether the selected photos that can be trashed from here are marked; null (not shown) while nothing is selected. */
  markState: MarkState | null;
  sort: Sort;
  /** The order's buttons, the one chosen pressed (none while the Like box orders the photos). */
  sortButtons: SortButton[];
  /** The Like box is open in place of the order's buttons (the magnifier, 2026-12-05). */
  likeOpen: boolean;
  likeText: string;
  likeStatus: string | null;
  count: number;
  /** The photo the arrows start from, which the grid keeps on screen; null while the page has no photos. */
  focusIndex: number | null;
  focusPulse: number;
  /** "Kept: 12", before "Show", while the photos kept before the page opened are left out; null otherwise. */
  keptText: string | null;
  /** Show was pressed: the kept photos are on the page, first. */
  showingKept: boolean;
  confirm: ConfirmView | null;
  /** After trashing: what was moved, with Undo while it can be undone. */
  trashed: { text: string; canUndo: boolean } | null;
  /** "Trashed from here", behind the page's history icon; null while nothing was. */
  history: HistoryView | null;
}

/** The tab of a category open for review, in the main tab row after "Clutter ›" (the Categories tab, named so for users 2026-12-06); each has a ×. */
export interface PageTabView {
  id: string;
  text: string;
  selected: boolean;
  /** Which opening of a page this tab is, counted up: a page closed and opened again is a new tab (0: the list). */
  opening: number;
}

export interface ViewerView {
  mediaKey: MediaKey;
  imageUrl: string | null;
  loading: boolean;
  statusText: string | null;
  detailText: string | null;
  infoText: string;
  selectionText: string;
  toggleText: string;
  tone: Tone;
  link: string;
  rotationDeg: number;
  sideways: boolean;
  rotationText: string | null;
}

export interface CategoriesView {
  /** What the tab is doing (sorting the photos); null when it is done. */
  workingText: string | null;
  failureText: string | null;
  blockedText: string | null;
  /** "3,000 photos aren’t sorted yet…", when the analysis isn't running and isn't done. */
  coverageText: string | null;
  /** While the analysis runs: a quiet note, drawn with a small spinner, that more may turn up (in place of [coverageText]). */
  stillLookingText: string | null;
  /** Null while nothing was trashed from here in the last [TRASH_DAYS] days. */
  recentlyTrashed: HistoryView | null;
  /** "Probably clutter"; null when no clutter category has photos. */
  clutter: SectionView | null;
  /** "You also have a lot of these": keep, neutral and Hard to say; null when none has photos. */
  other: SectionView | null;
  chips: ChipView[];
  chipsText: string | null;
  /** Nothing to show yet: no photo has been sorted. */
  emptyText: string | null;
  /** The tabs of the categories open for review (the list itself is the Categories tab, 2026-12-06); none until one is. */
  pageTabs: PageTabView[];
  /** Whether the row of [pageTabs] shows: it folds away into the Clutter tab when the last page closes. */
  pageTabsShown: boolean;
  /** The [PageTabView.opening] of the tab showing: 0 on the list. */
  shownOpening: number;
  /** The category page showing; null on the list. */
  page: ReviewPageView | null;
  tilePx: number;
  canShrink: boolean;
  canGrow: boolean;
  /** A protected photo was clicked: why, and how to change it (Open Settings, or Stop keeping for a kept one). */
  protectedNote: { text: string; settings: boolean; stopKeeping: string | null } | null;
  notice: Notice | null;
  viewer: ViewerView | null;
  /** Changes with every publish, so the grid draws its tiles again ([tileAt]). */
  version: number;
}

const BLOCKED_TEXT: Record<SearchBlocked, string> = {
  NOT_SCANNED: 'The library has not been scanned yet. Start a scan on the Scan tab; the categories follow once its photos are analysed.',
  SCAN_UNFINISHED: 'The library scan is unfinished. Finish it on the Scan tab; the categories follow.',
};

const REASON_WORDS: Record<ProtectionReason, { why: string; short: string; setting: string; photo: string; photos: string }> = {
  FAVOURITE: { why: 'it’s a favourite', short: 'favourite', setting: 'favourite protection', photo: 'favourite', photos: 'favourites' },
  IN_ALBUM: { why: 'it’s in an album', short: 'in an album', setting: 'album protection', photo: 'photo in an album', photos: 'photos in albums' },
  ARCHIVED: { why: 'it’s archived', short: 'archived', setting: 'archive protection', photo: 'archived photo', photos: 'archived photos' },
  KEPT_BY_YOU: { why: 'you kept it', short: 'kept by you', setting: 'keeping', photo: 'kept photo', photos: 'kept photos' },
};

/** "Protected: in an album, favourite". */
const protectedTitle = (reasons: readonly ProtectionReason[]) => `Protected: ${reasons.map((r) => REASON_WORDS[r].short).join(', ')}`;

function photoDay(ms: number): string {
  if ([0, 315_532_800_000].some((d) => Math.abs(ms - d) <= 14 * 3_600_000)) return 'Date unknown';
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** [base] and each of [flags] that is on, as a class attribute: `classes('fold', { open: true, focused: false })` is "fold open". */
function classes(base: string, flags: Record<string, boolean>): string {
  return [base, ...Object.keys(flags).filter((name) => flags[name])].join(' ');
}

/** A photo in a category or tag, with how sure it is there. */
interface Entry {
  mediaKey: MediaKey;
  sureness: number;
  closest: string;
}

/** A category's or tag's photos (not in the trash queue), surest first, and its counts. */
interface Group {
  info: PlaceInfo;
  entries: Entry[];
  /** Not kept. */
  shown: number;
  protectedShown: number;
  kept: number;
}

/** A review page while it is open. */
interface Page {
  info: PlaceInfo;
  /** Clutter and tags offer their photos for the trash: trashing the least sure ones unseen asks to look first. */
  suggests: boolean;
  /** Its photos as they were when it opened (surest first): kept ones only when [showKept]. */
  base: Entry[];
  /** [base] in the chosen order, without those trashed since; with [showKept], [keptFirst] first. */
  order: Entry[];
  showKept: boolean;
  /** The kept photos Show brought in, which the page shows together, first (the user, 2026-12-08: not scattered). */
  keptFirst: Set<MediaKey>;
  /** Kept before the page opened. */
  keptEarlier: number;
  sort: Sort;
  likeOpen: boolean;
  /** The order to go back to when the Like box closes. */
  sortBeforeLike: Exclude<Sort, 'like'>;
  likeText: string;
  likeVector: Float32Array | null;
  likeLoading: boolean;
  likePercent: number | null;
  /** Counts the Like box's runs, so one closed while the AI model was still working changes nothing when it ends. */
  likeRun: number;
  /**
   * What the user selected, as in Search (shared/gridSelection.ts): every page opens with nothing selected (the user,
   * 2026-12-07; clutter and tags opened with every photo selected before). Protected and kept photos may be selected,
   * for K. Space marks the selected photos for the trash ([marked]); D trashes those.
   */
  grid: GridSelection;
  /**
   * Marked for the trash with Space, apart from the selection (the user, 2026-12-07: a click elsewhere must not lose
   * them, and the selection can be built in several stretches): what D trashes. Only photos that can be trashed from
   * here are marked; one kept since is unmarked. Remembered while the page is open.
   */
  marked: Set<MediaKey>;
  /** The least sure trashable photos (smallest leads), and those of them that have been on screen. */
  leastSure: Set<MediaKey>;
  seen: Set<MediaKey>;
  /**
   * The places in [order] the grid draws now (none: last < first). Kept so a new order (Like, a sort, a trashing)
   * fetches the thumbnails of the photos it brings there: the grid reports only when it scrolls or resizes.
   */
  shown: { first: number; last: number };
  confirming: ConfirmView | null;
  trashed: { decisionId: number | null; text: string; undone: boolean } | null;
  // For the usage event when the page is left: its size as it opened, and where in the Best order each photo kept
  // on this visit sat when it was (trashings since move the rest).
  openedSize: number;
  keptHere: Map<MediaKey, 'top' | 'middle' | 'least_sure'>;
  trashedAny: boolean;
  question: 'not_asked' | 'show_them' | 'trash_anyway' | 'cancelled';
  /** Its [PageTabView.opening]. */
  opening: number;
}

/** The large view of a review page's photos (a fold's preview doesn't open it: Review is where photos are looked at). */
interface Viewer {
  keys: MediaKey[];
  index: number;
  /** The category or tag whose page it was opened from. */
  place: string;
}

/**
 * [order] with the photos of each moment of near-duplicates ([momentOf]) together, where the first of them in [order]
 * is, and in [order] among themselves: 16 shots of one receipt are looked at once, not spread over the page (the user,
 * 2026-12-18). It only moves photos: none is added or left out.
 */
export function momentsTogether<T extends { mediaKey: MediaKey }>(order: readonly T[], momentOf: ReadonlyMap<MediaKey, number>): T[] {
  const members = new Map<number, T[]>();
  for (const e of order) {
    const moment = momentOf.get(e.mediaKey);
    if (moment === undefined) continue;
    const list = members.get(moment);
    if (list) list.push(e);
    else members.set(moment, [e]);
  }
  return order.flatMap((e) => {
    const moment = momentOf.get(e.mediaKey);
    if (moment === undefined) return [e];
    const list = members.get(moment);
    members.delete(moment);
    return list ?? [];
  });
}

export class CategoriesModel {
  private readonly listeners = new Set<() => void>();
  private readonly decisionListeners = new Set<() => void>();
  private current: CategoriesView;
  private version = 0;

  private library: CategoriesLibrary | null = null;
  private places = new Map<string, Place>();
  /** Each photo in a moment of near-duplicates, with its moment's number ([CategoriesDeps.moments]): read with the places. */
  private momentOf = new Map<MediaKey, number>();
  /** The photo keys the categories were last worked out for: they are worked out again when these change. */
  private sortedFor: string | null = null;
  /** How many photos the last sorting covered (0 before the first), for [analysisProgress]'s milestones. */
  private sortedCount = 0;
  /** The first clutter category to reach [BIG_CATEGORY_PHOTOS] photos, as it was then: what [bigCategoryText] says. */
  private bigFound: { label: string; photos: number } | null = null;
  /** How many photos were analysed when a milestone last started a sorting. */
  private triedAt = 0;
  /** The next sorting was asked for by opening the tab ([start]): the tab shows its own progress, so the status bar says nothing of it. */
  private userSort = false;
  /** What the status bar says of the sorting now: null when none runs, or when opening the tab started it. */
  private sortingStatus: ClutterWork['sorting'] = null;
  /** The last sorting's find, for the status bar: a new object each time, so it is said once. */
  private foundStatus: ClutterWork['found'] = null;
  private work: ClutterWork = { sorting: null, found: null };
  /** The photos kept now, in any tab: as read with the library, and changed at once by K here. */
  private kept = new Set<MediaKey>();
  private batchList: Batch[] = [];
  private groups = new Map<string, Group>();
  private started = false;
  /** The user opened the tab: from then on it follows every change at once, as it always did. */
  private openedByUser = false;
  /** No library scan or analysis runs, or is about to, in the background page ([backgroundIdle]). */
  private idle = false;
  /** The analysis is running: photos not analysed yet are being looked at, not forgotten. */
  private analysing = false;
  /** A change came while the background page was busy and the tab had not been opened: read once it is idle. */
  private heldBack = false;
  private loadingText: string | null = null;
  private failure: string | null = null;
  private reloadWanted = false;
  private loadingNow = false;
  /**
   * The analysed photos may have changed since the library was last read (a scan or an analysis finished, other
   * protection choices): the next read reads their fingerprints and faces too. A decision alone leaves it false.
   */
  private analysisChanged = true;
  private batchesLoading = false;
  private batchesWanted = false;

  private readonly openFolds = new Set<string>();
  /** Hard to say's random sample, drawn when its fold opens and kept until it closes. */
  private readonly samples = new Map<string, MediaKey[]>();
  private listFocus = 0;
  /** The category pages open in the second row of tabs, in the order they were opened. */
  private pages: Page[] = [];
  /** How many pages were opened, for [PageTabView.opening]. */
  private openings = 0;
  /** The one showing; null: the list. */
  private activeId: string | null = null;
  private viewer: Viewer | null = null;
  private columns = 1;
  private focusPulse = 0;
  private protectedNote: { text: string; settings: boolean; stopKeeping: string | null } | null = null;
  /** The kept photo [protectedNote] is about, for its Stop keeping. */
  private protectedNoteKey: MediaKey | null = null;
  private notice: Notice | null = null;
  private sequence = 0;

  private readonly size: PhotoSize;
  private readonly thumbs: Thumbnails;
  private readonly large = new Map<MediaKey, string | null>();
  private readonly rotations = new ViewRotations();
  private readonly infoById: Map<string, PlaceInfo>;

  constructor(private readonly deps: CategoriesDeps) {
    this.size = new PhotoSize(TILE_SIZES, 1, deps.sizeMemory);
    this.thumbs = new Thumbnails(deps.preview, 'Categories', () => this.publish());
    this.infoById = new Map(deps.places.map((p) => [p.id, p]));
    this.current = this.view();
  }

  /** The category page showing, which the keys and buttons act on; null on the list. */
  private get page(): Page | null {
    return this.pages.find((p) => p.info.id === this.activeId) ?? null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): CategoriesView => this.current;

  /** [listener] hears when the tab changed the saved decisions (a trashing, an undo, a restore), so the other tabs follow. */
  onDecisionsChanged(listener: () => void): () => void {
    this.decisionListeners.add(listener);
    return () => this.decisionListeners.delete(listener);
  }

  private decisionsChanged(): void {
    for (const l of this.decisionListeners) l();
  }

  private publish(): void {
    this.version++;
    this.current = this.view();
    this.reportUsageReady();
    for (const l of this.listeners) l();
  }

  private usageActive = false;
  private usageReady: 'usable' | 'empty' | 'blocked' | null = null;
  /** The Clutter tab is shown ([active]) or hidden: while shown, [reportUsageReady] says what it offers, as Duplicates does. */
  setUsageActive(active: boolean): void {
    this.usageActive = active;
    if (!active) this.usageReady = null;
    else this.reportUsageReady();
  }

  /**
   * Once per showing of the tab, and again when it changes: whether it suggests something to clean (a "Probably
   * clutter" category with photos), nothing, or can't sort the photos yet (no finished scan). Nothing while it is
   * still reading or sorting.
   */
  private reportUsageReady(): void {
    const library = this.library;
    if (!this.usageActive || library === null || this.loadingText !== null) return;
    const state = library.blocked ? 'blocked' : this.sortedFor === null ? null : this.listed('clutter').some((g) => g.shown > 0) ? 'usable' : 'empty';
    if (state === null || state === this.usageReady) return;
    this.usageReady = state;
    emitUsage({ name: 'clutter_ready', params: { state } });
  }

  private say(text: string, tone: Tone): void {
    this.notice = { text, tone, sequence: ++this.sequence, visibleMs: Math.min(4_000 + 70 * text.length, 15_000) };
  }

  private sayAndPublish(text: string, tone: Tone): void {
    this.say(text, tone);
    this.publish();
  }

  // --- loading ---

  /**
   * The tab was opened: the library is read and its photos sorted into categories, once, whatever runs in the
   * background page; a change held back meanwhile ([libraryChanged]) is read now.
   */
  start(): void {
    this.openedByUser = true;
    this.userSort = true;
    this.beginOrCatchUp();
  }

  /**
   * The review tab is open, on whichever tab, and [idle] says whether the background page is free: no library scan or
   * analysis running or about to start. While it is, the categories are worked out without waiting for a click on
   * the tab, so they are ready when it is first opened (the user, 2026-12-07: "they shouldn't wait to have to click on
   * clutter to get started"). Never while it is busy: sorting a large library takes the processor for many seconds,
   * and Chrome runs the extension's pages, the background page with its analysis included, in one process.
   */
  /** Whether the analysis is running now, which changes what is said of photos not sorted yet. */
  setAnalysing(analysing: boolean): void {
    if (this.analysing === analysing) return;
    this.analysing = analysing;
    this.publish();
  }

  /**
   * [analysed] photos are analysed now, while the analysis runs. At a milestone ([sortingDue]: a tenth of the library,
   * never under 1,000 photos, since the last sorting) the categories are worked out again, tab opened or not, so Clutter
   * grows with the analysis. Not while a read is on, which takes what is analysed by then.
   */
  analysisProgress(analysed: number): void {
    if (!this.analysing || this.loadingNow) return;
    // Counted from the last try too, so a failing sorting is tried again at the next milestone, not at every batch.
    if (!sortingDue(analysed, Math.max(this.sortedCount, this.triedAt), this.library?.photosInLibrary ?? 0)) return;
    this.triedAt = analysed;
    this.started = true;
    this.analysisChanged = true;
    void this.reload();
  }

  /** The largest clutter category's photos (not kept, not in the trash queue); 0 before the first sorting. */
  biggestClutterPhotos(): number {
    return this.listed('clutter')[0]?.shown ?? 0;
  }

  /** Said while the Clutter tab is new: its first big category, as found. Null until there is one. */
  bigCategoryText(): string | null {
    return this.bigFound === null ? null : `Clutter found its first big category: ${this.bigFound.label}, ${count(this.bigFound.photos, 'photo', 'photos')} so far.`;
  }

  /**
   * What the status bar says of the sorting: that it runs (not when opening the tab started it) and what the last one found.
   * The same object until either changes.
   */
  workStatus(): ClutterWork {
    return this.work;
  }

  private setWork(sorting: ClutterWork['sorting'], found: ClutterWork['found']): void {
    this.sortingStatus = sorting;
    this.foundStatus = found;
    if (this.work.sorting !== sorting || this.work.found !== found) this.work = { sorting, found };
  }

  /** Photos in the clutter categories, without those kept or in the trash queue: what the status bar counts finds in. */
  private clutterPhotos(): number {
    return this.listed('clutter').reduce((sum, g) => sum + g.shown, 0);
  }

  backgroundIdle(idle: boolean): void {
    this.idle = idle;
    if (idle) this.beginOrCatchUp();
  }

  private beginOrCatchUp(): void {
    if (!this.started) {
      this.started = true;
      void this.reload();
    } else if (this.heldBack) {
      this.heldBack = false;
      void this.reload();
    }
  }

  /**
   * The library, the analysis or the decisions changed (a scan, photos analysed, a trashing or restore in another
   * tab): read them again. The categories are worked out again only when the analysed photos changed; an open review
   * page keeps its photos, without those trashed since. Before the tab was ever opened, this waits while the background
   * page is busy ([backgroundIdle]).
   */
  libraryChanged(): void {
    this.analysisChanged = true;
    this.changed();
  }

  /**
   * Decisions were made in another tab (a trashing, Keep or Skip in Duplicates, a sweep in Search): the photos now in the
   * trash queue or kept are read again, without reading the analysed photos again ([CategoriesDeps.loadLibrary]).
   */
  decisionsChangedElsewhere(): void {
    this.changed();
  }

  private changed(): void {
    if (!this.started) return;
    if (!this.openedByUser && !this.idle) {
      this.heldBack = true;
      return;
    }
    void this.reload();
  }

  /**
   * The trash queue moved on (photos sent to the trash, restored): only the trashings in "Trashed from here" are read
   * again, one read at a time however often it is called.
   */
  queueChanged(): void {
    if (!this.started) return;
    if (this.batchesLoading) {
      this.batchesWanted = true;
      return;
    }
    this.batchesLoading = true;
    void (async () => {
      try {
        do {
          this.batchesWanted = false;
          this.batchList = await this.deps.batches();
        } while (this.batchesWanted);
        this.publish();
      } catch (error) {
        console.error('Photo Cleaner: the Categories tab could not read its trashings again', error);
      } finally {
        this.batchesLoading = false;
      }
    })();
  }

  private async reload(): Promise<void> {
    if (this.loadingNow) {
      this.reloadWanted = true;
      return;
    }
    this.loadingNow = true;
    try {
      do {
        this.reloadWanted = false;
        await this.loadOnce();
      } while (this.reloadWanted);
    } finally {
      this.loadingNow = false;
    }
  }

  private async loadOnce(): Promise<void> {
    const reuseAnalysis = !this.analysisChanged;
    this.analysisChanged = false;
    try {
      const [library, batches] = await Promise.all([this.deps.loadLibrary(reuseAnalysis), this.deps.batches()]);
      this.library = library;
      this.kept = new Set(library.kept.keys());
      this.batchList = batches;
      // Every open page shows the new library's photos at once: it is drawn at the "Sorting…" step below, before the
      // sorting is done, and a photo that left the library since the page was built must not still be on it.
      this.regroup();
      this.refreshPages();
      if (!library.blocked) {
        // Sorted again when the photos change, or which of them are in Google's screenshot album (a new scan).
        const keys = [...library.photos.values()].map((p) => `${p.mediaKey}${p.googleScreenshot ? ' google' : ''}`).sort().join('\n');
        if (keys !== this.sortedFor) {
          const first = this.sortedFor === null;
          const clutterBefore = this.clutterPhotos();
          const byUser = this.userSort;
          this.userSort = false;
          this.setWork(byUser ? null : first ? 'first' : 'later', this.foundStatus);
          this.loadingText = 'Sorting your photos into categories…';
          this.publish();
          const places = await this.deps.sort([...library.photos.values()], (text) => {
            this.loadingText = text;
            this.publish();
          });
          const moments = await this.deps.moments();
          this.places = new Map(places.map((p) => [p.mediaKey, p]));
          this.momentOf = new Map(moments.flatMap((keys, i) => keys.map((k) => [k, i] as const)));
          this.sortedFor = keys;
          this.sortedCount = library.photos.size;
          this.regroup();
          const found = this.clutterPhotos() - clutterBefore;
          this.setWork(null, !first && found > 0 ? { photos: found } : null);
        }
      }
      this.failure = null;
      this.regroup();
      this.refreshPages();
    } catch (error) {
      // What was read last may be partly new: the next read reads everything.
      this.analysisChanged = true;
      console.error('Photo Cleaner: the categories could not be worked out', error);
      reportFailure('clutter', 'clutter: sorting', error);
      this.failure = `The categories could not be worked out: ${error instanceof Error ? error.message : String(error)}`;
      this.setWork(null, this.foundStatus);
    } finally {
      this.userSort = false;
      this.loadingText = null;
      this.publish();
    }
  }

  /** Every category's and tag's photos from the places, without those in the trash queue, surest first. */
  private regroup(): void {
    const entries = new Map<string, Entry[]>(this.deps.places.map((p) => [p.id, []]));
    const photos = this.library?.photos;
    for (const place of this.places.values()) {
      const photo = photos?.get(place.mediaKey);
      if (!photo || photo.approved) continue;
      for (const m of [place.category, ...place.tags]) entries.get(m.id)?.push({ mediaKey: place.mediaKey, sureness: m.sureness, closest: m.closest });
    }
    this.groups = new Map();
    for (const info of this.deps.places) {
      const list = entries.get(info.id)!.sort((a, b) => b.sureness - a.sureness || (a.mediaKey < b.mediaKey ? -1 : 1));
      const shown = list.filter((e) => !this.kept.has(e.mediaKey));
      this.groups.set(info.id, {
        info,
        entries: list,
        shown: shown.length,
        protectedShown: shown.filter((e) => !this.trashable(e.mediaKey)).length,
        kept: list.length - shown.length,
      });
    }
    const biggest = this.listed('clutter')[0];
    if (this.bigFound === null && biggest !== undefined && biggest.shown >= BIG_CATEGORY_PHOTOS) this.bigFound = { label: biggest.info.label, photos: biggest.shown };
  }

  // --- the list page ---

  /**
   * The folds the arrows step through, in order: each section's, "A few more" and, while it is open, its own. Not
   * Recently trashed: a quiet fold, opened with a click (the user, 2026-12-06: it shouldn't look like a category).
   */
  private foldOrder(): string[] {
    return this.sectionFolds().flatMap((s) => s.flatMap((id) => (id.startsWith('few:') && this.openFolds.has(id) ? [id, ...this.fewOf(id)] : [id])));
  }

  /** Each section's fold ids: categories shown, largest first; the small ones under "A few more"; Hard to say last. */
  private sectionFolds(): string[][] {
    return (['clutter', 'other'] as const).map((section) => {
      const big = this.listed(section).filter((g) => g.shown >= FEW || g.info.kind === 'hard');
      const few = this.listed(section).filter((g) => g.shown < FEW && g.info.kind !== 'hard');
      const ordered = big.filter((g) => g.info.kind !== 'hard').map((g) => g.info.id);
      if (few.length > 0) ordered.push(`few:${section}`);
      if (big.some((g) => g.info.kind === 'hard')) ordered.push(HARD_TO_SAY);
      return ordered;
    });
  }

  /** A section's categories that have photos (or kept ones), largest first. One trashed empty leaves: its trashings are in Recently trashed. */
  private listed(section: 'clutter' | 'other'): Group[] {
    const kinds: PlaceKind[] = section === 'clutter' ? ['clutter'] : ['keep', 'neutral', 'hard'];
    return [...this.groups.values()].filter((g) => kinds.includes(g.info.kind) && g.entries.length > 0).sort((a, b) => b.shown - a.shown);
  }

  private fewOf(fewId: string): string[] {
    const section = fewId === 'few:clutter' ? 'clutter' : 'other';
    return this.listed(section).filter((g) => g.shown < FEW && g.info.kind !== 'hard').map((g) => g.info.id);
  }

  /** ↑ and ↓: the next fold. */
  listMove(delta: 1 | -1): void {
    const order = this.foldOrder();
    if (order.length === 0) return;
    this.listFocus = Math.min(Math.max(this.listFocus + delta, 0), order.length - 1);
    this.publish();
  }

  /** Enter and →: opens the focused fold. */
  listOpen(): void {
    const id = this.foldOrder()[this.listFocus];
    if (id) this.setFold(id, true);
  }

  /** ←: closes the focused fold, or the "A few more" it is in. */
  listClose(): void {
    const order = this.foldOrder();
    const id = order[this.listFocus];
    if (!id) return;
    if (this.openFolds.has(id)) return this.setFold(id, false);
    const few = order.slice(0, this.listFocus).reverse().find((f) => f.startsWith('few:'));
    if (few && this.fewOf(few).includes(id)) {
      this.listFocus = order.indexOf(few);
      this.setFold(few, false);
    }
  }

  /** A click on a fold's heading opens or closes it, and focuses it. */
  toggleFold(id: string): void {
    const at = this.foldOrder().indexOf(id);
    if (at >= 0) this.listFocus = at;
    this.setFold(id, !this.openFolds.has(id));
  }

  /** A click on a history icon ([RECENTLY_TRASHED] or [trashedFromHereId]) opens or closes its list of trashings. */
  toggleHistory(id: string): void {
    this.setFold(id, !this.openFolds.has(id));
  }

  private setFold(id: string, open: boolean): void {
    if (open) this.openFolds.add(id);
    else {
      this.openFolds.delete(id);
      this.samples.delete(id);
    }
    const at = this.foldOrder().indexOf(id);
    if (at >= 0) this.listFocus = at;
    if (open) this.wantFold(id);
    this.publish();
  }

  /** The thumbnails of an open fold's previews. Only a category's or tag's fold has previews: not "A few more" nor a fold of trashings. */
  private wantFold(id: string): void {
    if (!this.groups.has(id)) return;
    for (const key of this.previewKeys(id)) this.thumbs.want(key, this.library?.photos.get(key)?.thumbUrl ?? null, this.size.current.previewPx);
  }

  /**
   * A Google Photos tab signed in to this account answers again (the user opened Google Photos or signed in): the
   * thumbnails that failed meanwhile ("open Google Photos") are fetched again where they are shown.
   */
  photosReachable(): void {
    if (!this.thumbs.forgetErrors()) return;
    // An open page covers the list, and asking for its thumbnails drops the others waiting.
    if (this.page) this.wantShown(this.page);
    else for (const id of this.openFolds) this.wantFold(id);
    this.publish();
  }

  /**
   * A fold's preview rows, kept ones left out: its surest photos, then its least sure. Hard to say's photos are
   * there because nothing fitted them, so how sure it is says nothing: a random sample instead (the user, 2026-12-06).
   */
  private preview(id: string): { label: string; entries: Entry[] }[] {
    const group = this.groups.get(id);
    if (!group) return [];
    const shown = group.entries.filter((e) => !this.kept.has(e.mediaKey));
    const rows = group.info.kind === 'hard'
      ? [{ label: 'A random sample', entries: this.sample(id, shown) }]
      : [
        { label: 'Surest', entries: shown.slice(0, SUREST_SHOWN) },
        { label: 'Least sure, worth a look', entries: shown.slice(SUREST_SHOWN).slice(-LEAST_SURE_SHOWN).reverse() },
      ];
    return rows.filter((r) => r.entries.length > 0);
  }

  /** [SAMPLE_SHOWN] of [shown] at random, the same ones while the fold stays open; those trashed or kept since drop out. */
  private sample(id: string, shown: Entry[]): Entry[] {
    let keys = this.samples.get(id);
    if (!keys) {
      const pool = shown.map((e) => e.mediaKey);
      for (let i = 0; i < Math.min(SAMPLE_SHOWN, pool.length); i++) {
        const j = i + Math.floor(this.deps.random() * (pool.length - i));
        [pool[i], pool[j]] = [pool[j]!, pool[i]!];
      }
      keys = pool.slice(0, SAMPLE_SHOWN);
      this.samples.set(id, keys);
    }
    const byKey = new Map(shown.map((e) => [e.mediaKey, e]));
    return keys.flatMap((k) => byKey.get(k) ?? []);
  }

  private previewKeys(id: string): MediaKey[] {
    return this.preview(id).flatMap((r) => r.entries.map((e) => e.mediaKey));
  }

  // --- a review page ---

  /**
   * Review (or a chip): the category's or tag's photos, every one of them, in a tab of its own in the second row; one
   * already open comes to the front as it was left.
   */
  openReview(id: string): void {
    if (this.pages.some((p) => p.info.id === id)) return this.showPage(id);
    const group = this.groups.get(id);
    if (!group) return;
    const page: Page = {
      info: group.info,
      suggests: group.info.kind === 'clutter' || group.info.kind === 'tag',
      base: [],
      order: [],
      showKept: false,
      keptFirst: new Set(),
      keptEarlier: group.kept,
      sort: 'best',
      likeOpen: false,
      sortBeforeLike: 'best',
      likeText: '',
      likeVector: null,
      likeLoading: false,
      likePercent: null,
      likeRun: 0,
      grid: newSelection(),
      marked: new Set(),
      leastSure: new Set(),
      seen: new Set(),
      shown: { first: 0, last: -1 },
      confirming: null,
      trashed: null,
      openedSize: 0,
      keptHere: new Map(),
      trashedAny: false,
      question: 'not_asked',
      opening: ++this.openings,
    };
    this.fillPage(page);
    page.openedSize = page.base.length;
    this.pages.push(page);
    this.showPage(id);
  }

  /** A category's tab: that category's page, as it was left. */
  showPage(id: string): void {
    if (!this.pages.some((p) => p.info.id === id)) return;
    this.leaving();
    this.activeId = id;
    this.focusPulse++;
    this.publish();
  }

  /**
   * Esc on a page: cancels the question if one is asked, or else closes the Like box if it is open (the user,
   * 2026-12-05: Esc ends the word sort first, even with the cursor out of the box), or else the trashings behind the
   * history icon. It never leaves the page: the Clutter tab shows the list (the user, 2026-12-07).
   */
  escape(): void {
    const page = this.page;
    if (!page) return;
    if (page.confirming) return this.cancel();
    if (page.likeOpen) return this.closeLike();
    const history = trashedFromHereId(page.info.id);
    if (this.openFolds.has(history)) this.setFold(history, false);
  }

  /** The Clutter tab: the list again, with its counts as they are now; the pages stay open. */
  showList(): void {
    const page = this.page;
    this.leaving();
    this.activeId = null;
    this.regroup();
    // The open folds' thumbnails that were dropped while a page showed, or failed meanwhile, are fetched again.
    for (const id of this.openFolds) this.wantFold(id);
    const at = page ? this.foldOrder().indexOf(page.info.id) : -1;
    if (at >= 0) this.listFocus = at;
    this.publish();
  }

  /** A tab's ×: the page closes (what it kept stays kept), and the list or the tab before it shows. */
  closePage(id: string): void {
    const at = this.pages.findIndex((p) => p.info.id === id);
    if (at < 0) return;
    const [page] = this.pages.splice(at, 1);
    this.emitReviewed(page!);
    if (this.activeId !== id) return this.publish();
    this.activeId = null;
    const before = this.pages[at - 1];
    if (before) return this.showPage(before.info.id);
    this.showList();
  }

  /** What one tab leaves behind when another shows: its question, the viewer, the note, the thumbnails still waiting. */
  private leaving(): void {
    if (this.page?.confirming) this.cancel();
    this.viewer = null;
    this.protectedNote = null;
    this.protectedNoteKey = null;
    this.thumbs.dropWaiting();
  }

  /** The page's photos from its group, as the page opened (or with the kept ones, after "Show"). */
  private fillPage(page: Page): void {
    const group = this.groups.get(page.info.id)!;
    page.base = page.showKept ? [...group.entries] : group.entries.filter((e) => !this.kept.has(e.mediaKey));
    const trashable = page.base.filter((e) => this.trashable(e.mediaKey));
    page.leastSure = page.suggests ?new Set(trashable.slice(-LEAST_SURE_SHOWN).map((e) => e.mediaKey)) : new Set();
    page.seen = new Set([...page.seen].filter((k) => page.leastSure.has(k)));
    this.applyOrder(page);
  }

  private applyOrder(page: Page): void {
    const photo = (e: Entry) => this.library!.photos.get(e.mediaKey)!;
    const base = page.base.filter((e) => this.library?.photos.has(e.mediaKey));
    if (page.sort === 'best') page.order = base;
    else if (page.sort === 'least') page.order = [...base].reverse();
    else if (page.sort === 'newest') page.order = [...base].sort((a, b) => photo(b).takenAtMs - photo(a).takenAtMs);
    else if (page.sort === 'oldest') page.order = [...base].sort((a, b) => photo(a).takenAtMs - photo(b).takenAtMs);
    else {
      const like = page.likeVector!;
      const score = new Map(base.map((e) => [e.mediaKey, dot(photo(e).vector, like)]));
      page.order = [...base].sort((a, b) => score.get(b.mediaKey)! - score.get(a.mediaKey)!);
    }
    page.order = momentsTogether(page.order, this.momentOf);
    // After Show, the kept photos it brought are together, first, in the chosen order among themselves.
    if (page.showKept) page.order = [...page.order.filter((e) => page.keptFirst.has(e.mediaKey)), ...page.order.filter((e) => !page.keptFirst.has(e.mediaKey))];
    page.grid.focus = Math.min(page.grid.focus, Math.max(0, page.order.length - 1));
    // A Shift range counts places in the order, which has just changed.
    page.grid.rangeStart = null;
    // Other photos now sit where the grid draws: their thumbnails, without waiting for a scroll.
    if (page === this.page) this.wantShown(page);
  }

  private emitReviewed(page: Page): void {
    const size = page.openedSize;
    const bucket = (x: number, edges: [number, string][], last: string) => edges.find(([edge]) => x < edge)?.[1] ?? last;
    const where = new Set(page.keptHere.values());
    const event = {
      name: 'category_reviewed',
      params: {
        category: page.info.id,
        verdict: page.info.kind === 'hard' ? 'neutral' : page.info.kind,
        size_bucket: bucket(size, [[20, '1_19'], [100, '20_99'], [1000, '100_999']], '1000_plus'),
        // Named before Keep replaced Doesn't belong (2026-12-08): the photos kept on this visit.
        set_aside: bucket(page.keptHere.size, [[1, 'none'], [2, '1'], [10, '2_9']], '10_plus'),
        set_aside_place: where.size === 0 ? 'none' : where.size > 1 ? 'mixed' : [...where][0],
        trashed: page.trashedAny ? 'some' : 'none',
        least_sure_question: page.question,
      },
    } as UsageEvent;
    emitUsage(event);
  }

  setSort(sort: Exclude<Sort, 'like'>): void {
    const page = this.page;
    if (!page || page.sort === sort) return;
    page.sort = sort;
    page.grid.focus = 0;
    this.applyOrder(page);
    this.focusPulse++;
    this.publish();
  }

  setLikeText(text: string): void {
    if (!this.page) return;
    this.page.likeText = text;
    this.publish();
  }

  /** The magnifier after the order's buttons: the Like box opens in their place. */
  openLike(): void {
    const page = this.page;
    if (!page || page.likeOpen) return;
    page.likeOpen = true;
    if (page.sort !== 'like') page.sortBeforeLike = page.sort;
    this.publish();
  }

  /** The Like box's × (or Esc in it): it closes, emptied, and the order is what it was before. */
  closeLike(): void {
    const page = this.page;
    if (!page || !page.likeOpen) return;
    page.likeOpen = false;
    page.likeText = '';
    page.likeVector = null;
    page.likeRun++;
    page.likeLoading = false;
    page.likePercent = null;
    if (page.sort === 'like') {
      page.sort = page.sortBeforeLike;
      page.grid.focus = 0;
      this.applyOrder(page);
      this.focusPulse++;
    }
    this.publish();
  }

  /** The Like box: the photos most like the description first. A sort, not a filter: nothing is hidden. */
  sortLike(): void {
    const page = this.page;
    if (!page || page.likeLoading) return;
    const text = page.likeText.trim();
    if (text === '') return this.closeLike();
    if (!page.likeOpen) {
      page.likeOpen = true;
      if (page.sort !== 'like') page.sortBeforeLike = page.sort;
    }
    page.likeLoading = true;
    const run = ++page.likeRun;
    this.publish();
    void this.deps.embedQuery(text, (fraction) => {
      if (page.likeRun !== run) return;
      page.likePercent = fraction < 1 ? Math.floor(fraction * 100) : null;
      this.publish();
    }).then(
      (vector) => {
        if (page.likeRun !== run) return;
        page.likeVector = vector;
        page.sort = 'like';
        page.grid.focus = 0;
        this.applyOrder(page);
        this.focusPulse++;
      },
      (error: unknown) => {
        if (page.likeRun !== run) return;
        console.error('Photo Cleaner: the Like box could not describe its text', error);
        this.say('Sorting by description failed: the AI model could not be loaded.', 'negative');
      },
    ).finally(() => {
      if (page.likeRun !== run) return;
      page.likeLoading = false;
      page.likePercent = null;
      this.publish();
    });
  }

  /**
   * "Show" after "Kept: 12": the photos kept before the page opened join it, together at the top, locked and labelled
   * (the user, 2026-12-08: put back among the rest, one couldn't be found again), so they can be checked or un-kept.
   */
  showKept(): void {
    const page = this.page;
    if (!page || page.showKept) return;
    page.showKept = true;
    page.keptFirst = new Set(this.groups.get(page.info.id)!.entries.filter((e) => this.kept.has(e.mediaKey) && !page.keptHere.has(e.mediaKey)).map((e) => e.mediaKey));
    this.fillPage(page);
    page.grid.focus = 0;
    this.focusPulse++;
    this.publish();
  }

  /** The grid's photos per row, so ↑ and ↓ move by a whole row. */
  columnsMeasured = (columns: number): void => {
    this.columns = Math.max(1, columns);
  };

  /** The grid draws photos [first] to [last]: their thumbnails are fetched, and the least sure among them count as seen. */
  rangeShown = (first: number, last: number): void => {
    const page = this.page;
    if (!page) return;
    page.shown = { first, last };
    this.wantShown(page);
  };

  /** The thumbnails of the photos in [page]'s shown places, in its order as it is now. */
  private wantShown(page: Page): void {
    const { first, last } = page.shown;
    this.thumbs.dropWaiting();
    let seenMore = false;
    for (let i = Math.max(0, first); i <= last && i < page.order.length; i++) {
      const key = page.order[i]!.mediaKey;
      this.thumbs.want(key, this.library?.photos.get(key)?.thumbUrl ?? null, this.size.current.previewPx);
      if (page.leastSure.has(key) && !page.seen.has(key)) {
        page.seen.add(key);
        seenMore = true;
      }
    }
    if (seenMore && page.confirming?.kind === 'trash') {
      page.confirming = this.confirmView(page, 'trash');
      this.publish();
    }
  }

  private trashable(key: MediaKey): boolean {
    const photo = this.library?.photos.get(key);
    return photo !== undefined && this.statusOf(photo) === 'trashable' && !photo.approved;
  }

  /**
   * What protects [photo] now: as the library was read, with a keep made or lifted here since (the library is read
   * again after each, and until then the tab must not wait for it).
   */
  private reasonsOf(photo: CategoriesPhoto): ProtectionReason[] {
    const others = photo.protectedBy.filter((r) => r !== 'KEPT_BY_YOU');
    return this.kept.has(photo.mediaKey) ? [...others, 'KEPT_BY_YOU'] : others;
  }

  /** [photo]'s status now: a kept one is protected at once; one just un-kept, with nothing else protecting it, is unknown (never trashed) until the library is read again. */
  private statusOf(photo: CategoriesPhoto): PhotoStatus {
    if (this.kept.has(photo.mediaKey)) return 'protected';
    if (photo.status === 'protected' && this.reasonsOf(photo).length === 0) return 'unknown';
    return photo.status;
  }

  private isKept(key: MediaKey): boolean {
    return this.kept.has(key);
  }

  /** Whether D trashes [key] when it is selected: it can be trashed (not protected, not kept). */
  private trashableHere(_page: Page, key: MediaKey): boolean {
    return this.trashable(key);
  }

  private orderKeys(page: Page): MediaKey[] {
    return page.order.map((e) => e.mediaKey);
  }

  /** The selected photos, in the page's order. */
  private selectedKeys(page: Page): MediaKey[] {
    return page.order.filter((e) => page.grid.selected.has(e.mediaKey)).map((e) => e.mediaKey);
  }

  /** The photos D would trash: the marked ones that can still be trashed from here, in the page's order. */
  private keysToTrash(page: Page): MediaKey[] {
    return page.order.filter((e) => page.marked.has(e.mediaKey) && this.trashableHere(page, e.mediaKey)).map((e) => e.mediaKey);
  }

  /**
   * Space: marks the selected photos for the trash, or unmarks them when they all are already, as Space toggles the
   * trash in Duplicates (the user, 2026-12-07). Those that can't be trashed from here are left as they are.
   */
  markSelected(): void {
    const page = this.page;
    if (!page || !this.hasPhotos(page)) return;
    const selected = this.selectedKeys(page);
    if (selected.length === 0) return this.sayAndPublish('Select photos first, then press Space to mark them for the trash.', 'caution');
    const markable = selected.filter((key) => this.trashableHere(page, key));
    if (markable.length === 0) return this.sayAndPublish('None of the selected photos can be trashed: they are protected or kept.', 'caution');
    markOrUnmark(page.marked, markable);
    page.confirming = null;
    this.publish();
  }

  /**
   * A click on a photo, as in Search: it selects just this photo; Ctrl/Cmd-click adds or removes it, Shift-click
   * selects the range from the photo last clicked. A protected photo clicked into the selection says why it is protected.
   */
  tileClicked(index: number, shift = false, additive = false): void {
    const page = this.page;
    const key = page?.order[index]?.mediaKey;
    if (!page || key === undefined) return;
    if (clickAt(page.grid, this.orderKeys(page), index, shift, additive)) this.focusPulse++;
    page.confirming = null;
    if (!shift && page.grid.selected.has(key) && !this.trashable(key)) this.explainProtected(key);
    else {
      this.protectedNote = null;
      this.protectedNoteKey = null;
    }
    this.publish();
  }

  /** A click on blank page space clears the selection. */
  clearSelection(): void {
    const page = this.page;
    if (!page || (page.grid.selected.size === 0 && page.confirming === null)) return;
    clearSelection(page.grid);
    page.confirming = null;
    this.publish();
  }

  private explainProtected(key: MediaKey): void {
    const photo = this.library?.photos.get(key);
    this.protectedNoteKey = null;
    const reasons = photo ? this.reasonsOf(photo) : [];
    if (photo && this.isKept(key)) {
      // Kept: said first, with a way back (the user, 2026-12-08: the user may override a keep where it is seen).
      const lastCopy = this.library?.kept.get(key) === 'leftBehind' ? ` ${LAST_COPY_NOTE}` : '';
      this.protectedNote = { text: `${KEPT_NOTE}${lastCopy} To trash it, press Stop keeping (or K).`, settings: false, stopKeeping: STOP_KEEPING };
      this.protectedNoteKey = key;
    } else if (photo && this.statusOf(photo) === 'protected' && reasons.length > 0) {
      const reason = REASON_WORDS[reasons[0]!];
      this.protectedNote = { text: `This photo is protected because ${reason.why}. To trash it, turn off ${reason.setting} in Settings.`, settings: true, stopKeeping: null };
    } else if (photo?.approved) {
      this.protectedNote = { text: 'This photo is in the trash queue already.', settings: false, stopKeeping: null };
    } else {
      this.protectedNote = { text: 'Photo Cleaner can’t tell whether this photo is protected (the library scan doesn’t say), so it is never trashed. Checking for new photos on the Scan tab may settle it.', settings: false, stopKeeping: null };
    }
  }

  /** Stop keeping, on a kept photo's note: it is no longer kept, in every tab. */
  stopKeepingNoted(): void {
    const key = this.protectedNoteKey;
    const page = this.page;
    if (key === null || !page) return;
    this.protectedNote = null;
    this.protectedNoteKey = null;
    this.markKept(page.info.id, [key], 'unkeep', 'review');
  }

  /**
   * K: the selected photos are kept (protected ones too): never offered for the trash again, in any tab. When every one
   * of them is kept already, they are no longer kept. One photo at once, several only after confirmation, as Search's Hide.
   */
  keepSelected(): void {
    const page = this.page;
    if (!page || !this.hasPhotos(page)) return;
    const keys = this.selectedKeys(page);
    if (keys.length === 0) return this.sayAndPublish('Select the photos to keep first.', 'caution');
    const notYet = keys.filter((key) => !this.isKept(key));
    if (notYet.length === 0 || notYet.length === 1) {
      page.confirming = null;
      return notYet.length === 0 ? this.markKept(page.info.id, keys, 'unkeep', 'review') : this.markKept(page.info.id, notYet, 'keep', 'review');
    }
    this.viewer = null;
    page.confirming = this.confirmView(page, 'keep');
    this.publish();
  }

  private hasPhotos(page: Page): boolean {
    if (page.order.length > 0) return true;
    this.sayAndPublish('No photos here.', 'caution');
    return false;
  }

  /**
   * Where [key] sits in [place]'s Best order: its surest tenth, its least sure tenth, or between. Null when it has
   * left the category since (queued for the trash in another tab while the viewer showed it).
   */
  private bestPlace(place: string, key: string): 'top' | 'middle' | 'least_sure' | null {
    const entries = this.groups.get(place)?.entries ?? [];
    const at = entries.findIndex((e) => e.mediaKey === key);
    if (at < 0) return null;
    return at < entries.length * 0.1 ? 'top' : at >= entries.length * 0.9 ? 'least_sure' : 'middle';
  }

  /** Keeps [key], or stops keeping it (K in the viewer opened from [place]'s page). */
  private flipKept(place: string, key: MediaKey): void {
    this.markKept(place, [key], this.isKept(key) ? 'unkeep' : 'keep', 'viewer');
  }

  /**
   * Keeps [keys] (chosen on [place]'s page) or stops keeping them: remembered (the choices store, one save), and shown at
   * once. Kept photos leave the selection and the marks, as photos hidden from Search's results do; they stay on screen,
   * locked, with their label. Saved, the other tabs follow (a kept photo is protected there too), and the library is
   * read again here.
   */
  private markKept(place: string, keys: MediaKey[], kind: 'keep' | 'unkeep', where: 'review' | 'viewer'): void {
    for (const key of keys) {
      if (kind === 'keep') this.kept.add(key);
      else this.kept.delete(key);
    }
    // Its page, if open.
    const page = this.pages.find((p) => p.info.id === place);
    if (page) {
      for (const key of keys) {
        if (kind === 'keep') {
          const at = this.bestPlace(place, key);
          if (at) page.keptHere.set(key, at);
          page.grid.selected.delete(key);
          page.marked.delete(key);
        } else page.keptHere.delete(key);
      }
      if (page.confirming) page.confirming = this.confirmView(page, page.confirming.kind);
    }
    if (this.protectedNoteKey !== null && keys.includes(this.protectedNoteKey)) {
      this.protectedNote = null;
      this.protectedNoteKey = null;
    }
    if (keys.length > 1) this.say(kind === 'keep' ? `${count(keys.length, 'photo', 'photos')} kept: they won’t be offered for the trash again. Nothing was trashed.` : `${count(keys.length, 'photo is', 'photos are')} no longer kept.`, 'neutral');
    this.publish();
    const atMs = this.deps.now();
    const choices: NewChoice[] = keys.map((mediaKey) => ({ mediaKey, kind, atMs, context: { tab: 'clutter', place, list: this.deps.listVersion, where } }));
    this.deps.recordChoices(choices).then(
      () => {
        this.decisionsChanged();
        void this.reload();
      },
      (error: unknown) => {
        console.error('Photo Cleaner: a keep could not be saved', error);
        for (const key of keys) {
          if (kind === 'keep') this.kept.delete(key);
          else this.kept.add(key);
        }
        this.sayAndPublish('That could not be saved, so nothing changed. Try again.', 'negative');
      },
    );
  }

  /** A: every photo that can be trashed from here, or none when all of them are selected already. */
  selectAll(): void {
    const page = this.page;
    if (!page || !this.hasPhotos(page)) return;
    selectAllOf(page.grid, this.orderKeys(page).filter((key) => this.trashableHere(page, key)));
    page.confirming = null;
    this.protectedNote = null;
    this.publish();
  }

  /** Arrows: the selection moves as in Search (shared/gridSelection.ts); Shift extends a range. */
  focusMove(dx: number, dy: number, held = false, extend = false): void {
    const page = this.page;
    if (!page || !this.hasPhotos(page)) return;
    const moved = moveBy(page.grid, this.orderKeys(page), this.columns, dx, dy, held, extend);
    if (moved === 'held') return;
    if (moved === 'changed') page.confirming = null;
    this.focusPulse++;
    this.publish();
  }

  /** Home and End: the first or the last photo (the least sure, in the Best order) is selected. */
  focusEdge(edge: 'first' | 'last'): void {
    const page = this.page;
    if (!page || !this.hasPhotos(page)) return;
    selectOnly(page.grid, this.orderKeys(page), edge === 'first' ? 0 : page.order.length - 1);
    page.confirming = null;
    this.focusPulse++;
    this.publish();
  }

  // --- trashing ---

  /** D: asks to confirm trashing the marked photos that can still be trashed from here. */
  approve(): void {
    const page = this.page;
    if (!page) return;
    if (this.keysToTrash(page).length === 0) return this.sayAndPublish('Mark photos for the trash first: select them and press Space.', 'caution');
    // On a scan out of date they are queued all the same; the trash queue checks for new photos before sending.
    if (page.confirming?.kind === 'trash') return this.sayAndPublish('Press Enter to trash them, or Esc to cancel.', 'caution');
    page.confirming = this.confirmView(page, 'trash');
    this.viewer = null;
    emitUsage({ name: 'trash_confirmation', params: { action: 'shown' } });
    this.publish();
  }

  private confirmView(page: Page, kind: ConfirmView['kind']): ConfirmView {
    if (kind === 'keep') {
      const keys = this.selectedKeys(page).filter((key) => !this.isKept(key));
      return {
        kind,
        title: 'Keep these photos?',
        lines: [`Keep ${count(keys.length, 'photo', 'photos')}? They won’t be offered for the trash again, in any tab. Nothing is trashed.`],
        leastSureUnseen: false,
        buttonText: KEEP,
        ...confirmLook(false),
      };
    }
    const keys = this.keysToTrash(page);
    const unseen = page.suggests && [...page.leastSure].some((k) => keys.includes(k) && !page.seen.has(k));
    const lines = [`Trash ${count(keys.length, 'photo', 'photos')} from ${page.info.label}? They stay in Google Photos’ trash for ${TRASH_DAYS} days, and you can restore them from here.`];
    // Marked, then protected since (in Settings, or in Google Photos): never trashed.
    const staying = page.order.filter((e) => page.marked.has(e.mediaKey)).length - keys.length;
    if (staying > 0) lines.push(`${count(staying, 'marked photo stays', 'marked photos stay')}: ${staying === 1 ? 'it is' : 'they are'} protected now.`);
    if (unseen) lines.push('You haven’t looked at the least sure ones yet.');
    if (page.info.kind === 'keep') lines.push('Most people keep photos like these: check them before you trash them.');
    if (page.info.kind === 'neutral' || page.info.kind === 'hard') lines.push('These aren’t suggestions: most people don’t trash photos like these.');
    for (const reason of ['IN_ALBUM', 'FAVOURITE', 'ARCHIVED'] as const) {
      const with_ = keys.filter((k) => this.library!.photos.get(k)!.unprotected.includes(reason)).length;
      if (with_ > 0) lines.push(`Includes ${count(with_, REASON_WORDS[reason].photo, REASON_WORDS[reason].photos)} (${REASON_WORDS[reason].setting} is off).`);
    }
    return { kind, title: 'Move to the trash?', lines, leastSureUnseen: unseen, buttonText: unseen ? 'Trash anyway' : 'Trash', ...confirmLook(true) };
  }

  /** Enter: confirms while asking; otherwise views the photo last selected large. */
  enter(): void {
    const page = this.page;
    if (!page) return;
    if (page.confirming?.kind === 'keep') {
      page.confirming = null;
      return this.markKept(page.info.id, this.selectedKeys(page).filter((key) => !this.isKept(key)), 'keep', 'review');
    }
    if (page.confirming) return void this.confirm(page);
    if (!this.hasPhotos(page)) return;
    this.openViewer(page.grid.focus);
  }

  /** Esc while asking: nothing is trashed or kept. */
  cancel(): void {
    const page = this.page;
    if (!page?.confirming) return;
    const kind = page.confirming.kind;
    if (page.confirming.leastSureUnseen) page.question = 'cancelled';
    page.confirming = null;
    if (kind === 'trash') emitUsage({ name: 'trash_confirmation', params: { action: 'cancelled' } });
    this.publish();
  }

  /** [Show them]: the least sure photos, at the end of the Best order. */
  showLeastSure(): void {
    const page = this.page;
    if (!page) return;
    page.question = 'show_them';
    page.confirming = null;
    if (page.sort !== 'best') {
      page.sort = 'best';
      this.applyOrder(page);
    }
    page.grid.focus = Math.max(0, page.order.length - 1);
    this.focusPulse++;
    this.publish();
  }

  private async confirm(page: Page): Promise<void> {
    const keys = this.keysToTrash(page);
    if (page.confirming?.leastSureUnseen) page.question = 'trash_anyway';
    page.confirming = null;
    this.publish();
    let result: CategoryTrashResult;
    try {
      result = await this.deps.trash(page.info, keys);
    } catch (error) {
      return this.sayAndPublish(error instanceof Error ? error.message : 'Trashing failed.', 'negative');
    }
    const { queued, leftOut } = result;
    if (queued.length === 0) emitUsage({ name: 'feature_blocked', params: { feature: 'clutter', reason: 'protection' } });
    for (const key of queued) {
      const photo = this.library?.photos.get(key);
      if (photo) photo.approved = true;
    }
    if (queued.length > 0) {
      page.trashedAny = true;
      this.decisionsChanged();
    }
    const gone = new Set(queued);
    const focusKey = page.order.slice(page.grid.focus).find((e) => !gone.has(e.mediaKey))?.mediaKey;
    page.base = page.base.filter((e) => !gone.has(e.mediaKey));
    this.applyOrder(page);
    page.grid.focus = Math.max(0, focusKey ? page.order.findIndex((e) => e.mediaKey === focusKey) : page.order.length - 1);
    // As after Search's sweep: nothing is selected or marked afterwards; those left out are no longer trashable.
    clearSelection(page.grid);
    for (const key of keys) page.marked.delete(key);
    page.trashed = { decisionId: result.decisionId, text: trashedText(page.info.label, queued.length, leftOut.length), undone: false };
    this.focusPulse++;
    // Left out: changed since the page opened (protected now, or queued elsewhere); read again.
    if (leftOut.length > 0 || queued.length > 0) void this.reload();
    this.publish();
  }

  /** Undo, after trashing: cancels what wasn't sent, restores what was. */
  undoTrash(): void {
    const page = this.page;
    const id = page?.trashed?.decisionId;
    if (!page?.trashed || id === null || id === undefined || page.trashed.undone) return;
    const trashed = page.trashed;
    void this.undoBatch(id).then((undone) => {
      if (!undone) return;
      trashed.undone = true;
      trashed.text = 'Undone: the photos are back here, and any already in Google Photos’ trash are being restored.';
      this.publish();
    });
  }

  /** The × on the banner after trashing: the banner goes; the batch can still be restored from the history. */
  dismissTrashed(): void {
    const page = this.page;
    if (!page?.trashed) return;
    page.trashed = null;
    this.publish();
  }

  /** Restore, in a fold's "Trashed from here": the whole batch comes back. */
  restore(decisionId: number): void {
    void this.undoBatch(decisionId).then((undone) => {
      if (undone) this.sayAndPublish('Restored: the photos are back in their categories, and any already in Google Photos’ trash are being restored.', 'positive');
    });
  }

  private async undoBatch(decisionId: number): Promise<boolean> {
    try {
      const undone = await this.deps.undoBatch(decisionId);
      if (!undone) {
        this.sayAndPublish('That trashing was undone already.', 'caution');
        return false;
      }
      this.decisionsChanged();
      void this.reload();
      return true;
    } catch (error) {
      console.error('Photo Cleaner: undoing a trashing failed', error);
      this.sayAndPublish(ACTION_FAILED, 'negative');
      return false;
    }
  }

  /**
   * After a reload, every open page shows its photos as they are now: those queued for the trash since (from any page
   * or tab) leave, and those whose trashing was undone or restored come back (the user, 2026-12-06: before, an undone
   * trashing never came back to its page). Photos kept while the page is open stay on it, locked; those kept before
   * it opened, or in another tab since, stay out unless "Show" asked for them.
   */
  private refreshPages(): void {
    for (const page of this.pages) {
      const focusKey = page.order[page.grid.focus]?.mediaKey;
      page.base = this.groups.get(page.info.id)!.entries.filter((e) => page.showKept || !this.kept.has(e.mediaKey) || page.keptHere.has(e.mediaKey));
      this.applyOrder(page);
      const at = focusKey ? page.order.findIndex((e) => e.mediaKey === focusKey) : -1;
      if (at >= 0) page.grid.focus = at;
      if (page.trashed && !page.trashed.undone && page.trashed.decisionId !== null) {
        const batch = this.batchList.find((b) => b.decisionId === page.trashed!.decisionId);
        if (batch?.undone) page.trashed.undone = true;
      }
    }
  }

  // --- size, the viewer and thumbnails ---

  /** − and +: the photos one size smaller or larger. */
  resize(delta: 1 | -1): void {
    if (!this.size.change(delta)) return this.sayAndPublish(delta > 0 ? 'The photos are at their largest.' : 'The photos are at their smallest.', 'caution');
    this.focusPulse++;
    this.publish();
  }

  openViewer(index: number): void {
    const page = this.page;
    if (!page || index < 0 || index >= page.order.length) return;
    page.grid.focus = index;
    this.viewer = { keys: page.order.map((e) => e.mediaKey), index, place: page.info.id };
    this.loadLarge();
    this.publish();
  }

  viewerStep(delta: number): void {
    if (!this.viewer) return;
    this.viewer.index = Math.min(Math.max(this.viewer.index + delta, 0), this.viewer.keys.length - 1);
    this.loadLarge();
    this.publish();
  }

  viewerClose(): void {
    const viewer = this.viewer;
    if (!viewer) return;
    if (this.page) {
      const at = this.page.order.findIndex((e) => e.mediaKey === viewer.keys[viewer.index]);
      if (at >= 0) this.page.grid.focus = at;
      this.page.grid.rangeStart = null;
      this.focusPulse++;
    }
    this.viewer = null;
    this.publish();
  }

  /** Space in the viewer: the photo shown is marked for the trash or unmarked, as Space does on the page. */
  viewerToggle(): void {
    const viewer = this.viewer;
    const page = this.page;
    if (!viewer || !page) return;
    const key = viewer.keys[viewer.index]!;
    if (!this.trashableHere(page, key)) return this.sayAndPublish('This photo can’t be trashed: it is protected or kept.', 'caution');
    toggleMark(page.marked, key);
    page.confirming = null;
    this.publish();
  }

  /** K in the viewer: keeps the photo, or stops keeping it. */
  viewerKeep(): void {
    const viewer = this.viewer;
    if (!viewer) return;
    this.flipKept(viewer.place, viewer.keys[viewer.index]!);
  }

  viewerRotate(delta: 1 | -1): void {
    const viewer = this.viewer;
    if (!viewer) return;
    this.rotations.turn(viewer.keys[viewer.index]!, delta);
    this.publish();
  }

  private loadLarge(): void {
    const viewer = this.viewer!;
    for (const offset of [0, 1, -1, 2]) {
      const key = viewer.keys[viewer.index + offset];
      const photo = key === undefined ? undefined : this.library?.photos.get(key);
      if (!photo?.thumbUrl || this.large.has(photo.mediaKey)) continue;
      this.large.set(photo.mediaKey, null);
      void this.deps.preview(photo.thumbUrl, VIEWER_PX).then(
        (url) => this.large.set(photo.mediaKey, url),
        (error: unknown) => {
          previewProblem('Categories viewer', error);
          this.large.set(photo.mediaKey, 'failed');
        },
      ).finally(() => this.publish());
    }
  }

  /** The "Open Settings" note after a protected photo was clicked goes away. */
  dismissProtectedNote(): void {
    if (!this.protectedNote) return;
    this.protectedNote = null;
    this.protectedNoteKey = null;
    this.publish();
  }

  // --- what the screen shows ---

  /** The review page's photo at [index], drawn only while it is near the screen. */
  tileAt(index: number): ReviewTile {
    const page = this.page!;
    const entry = page.order[index]!;
    const key = entry.mediaKey;
    const photo = this.library!.photos.get(key)!;
    const place = this.places.get(key);
    const kept = this.isKept(key);
    const onTag = page.info.kind === 'tag';
    const selected = page.grid.selected.has(key);
    const trash = page.marked.has(key) && this.trashableHere(page, key);
    const status = photo.approved ? 'unknown' : this.statusOf(photo);
    return {
      mediaKey: key,
      imageUrl: this.thumbs.url(key),
      error: this.thumbs.error(key),
      selected,
      trash,
      kept,
      note: kept ? KEPT_BY_YOU : trash ? 'Trash' : null,
      status,
      locked: status === 'protected',
      className: classes('category-tile', { selected, trash, kept, protected: status !== 'trashable' }),
      caption: onTag && place ? `${photoDay(photo.takenAtMs)} · ${this.infoById.get(place.category.id)?.label ?? ''}` : photoDay(photo.takenAtMs),
      badges: onTag || !place ? [] : place.tags.map((t) => this.infoById.get(t.id)?.label ?? t.id),
      title: this.tileTitle(photo),
      link: `https://photos.google.com/photo/${key}`,
    };
  }

  private tileTitle(photo: CategoriesPhoto): string {
    if (this.isKept(photo.mediaKey)) return KEPT_TITLE;
    const status = this.statusOf(photo);
    if (status === 'protected') return protectedTitle(this.reasonsOf(photo));
    if (status === 'unknown' || photo.approved) return 'Never trashed: its status is unknown';
    return SELECT_HELP;
  }

  /** Kept photos are left out of the previews, so only other protected ones show locked here. */
  private previewTile(e: Entry): PreviewTile {
    const photo = this.library!.photos.get(e.mediaKey)!;
    const kept = this.isKept(e.mediaKey);
    const status = this.statusOf(photo);
    return {
      mediaKey: e.mediaKey,
      imageUrl: this.thumbs.url(e.mediaKey),
      error: this.thumbs.error(e.mediaKey),
      kept,
      note: kept ? KEPT_BY_YOU : null,
      status,
      locked: status === 'protected',
      className: classes('fold-photo', { kept, protected: status !== 'trashable' }),
      title: kept ? KEPT_TITLE : status === 'protected' ? protectedTitle(this.reasonsOf(photo)) : `${photoDay(photo.takenAtMs)} · closest match: “${e.closest}”`,
    };
  }

  private foldView(id: string, focusedId: string | undefined): FoldView {
    const open = this.openFolds.has(id);
    if (id.startsWith('few:')) {
      const folds = this.fewOf(id).map((f) => this.foldView(f, focusedId));
      const photos = folds.reduce((sum, f) => sum + this.groups.get(f.id)!.shown, 0);
      return {
        id, name: 'A few more', about: `Categories with fewer than ${FEW} photos.`, countText: `${count(folds.length, 'category', 'categories')} · ${count(photos, 'photo', 'photos')}`,
        open, focused: id === focusedId, className: classes('fold', { open, focused: id === focusedId }), canReview: false, previews: [], folds: open ? folds : [],
      };
    }
    const group = this.groups.get(id)!;
    const parts = [count(group.shown, 'photo', 'photos')];
    if (group.protectedShown > 0) parts.push(`${n(group.protectedShown)} protected`);
    if (group.kept > 0) parts.push(keptCount(group.kept));
    const trashed = restorableFrom(this.batchList, id, this.deps.now());
    if (trashed > 0) parts.push(`${n(trashed)} in the trash`);
    const previews = open ? this.preview(id) : [];
    return {
      id,
      name: group.info.label,
      about: group.info.about,
      countText: parts.join(' · '),
      open,
      focused: id === focusedId,
      className: classes('fold', { open, focused: id === focusedId }),
      canReview: true,
      previews: previews.map((r) => ({ label: r.label, tiles: r.entries.map((e) => this.previewTile(e)) })),
      folds: [],
    };
  }

  /** A category's or tag's own trashings, on its page; null while nothing was trashed from it. */
  private trashedFromHere(placeId: string): HistoryView | null {
    const id = trashedFromHereId(placeId);
    const batches = this.batchList.filter((b) => b.place === placeId);
    return historyView(id, 'Trashed from here', null, batches, this.openFolds.has(id), this.deps.now(), () => '');
  }

  private recentlyTrashedView(): HistoryView | null {
    const about = 'What you trashed here, while Google Photos keeps it in its trash. Restore brings back a whole trashing.';
    const nowMs = this.deps.now();
    return historyView(RECENTLY_TRASHED, 'Recently trashed', about, recentBatches(this.batchList, nowMs), this.openFolds.has(RECENTLY_TRASHED), nowMs, (b) => `${b.label} · `);
  }

  view(): CategoriesView {
    const library = this.library;
    const ready = library !== null && !library.blocked && this.sortedFor !== null;
    const order = ready ? this.foldOrder() : [];
    const focusedId = order[Math.min(this.listFocus, order.length - 1)];
    const [clutterFolds, otherFolds] = ready ? this.sectionFolds() : [[], []];
    const clutter: SectionView | null = clutterFolds!.length === 0 ? null : {
      title: 'Probably clutter',
      intro: 'Photos like these are rarely worth keeping. Trashing them tidies your library and can free up storage. Best matches first: open Review, scroll down to the end and check the least sure ones before you trash.',
      folds: clutterFolds!.map((id) => this.foldView(id, focusedId)),
    };
    const other: SectionView | null = otherFolds!.length === 0 ? null : {
      title: 'You also have a lot of these',
      intro: 'Not suggestions, just what’s in your library. Trash from them only if you want to.',
      folds: otherFolds!.map((id) => this.foldView(id, focusedId)),
    };
    const chips = ready ? [...this.groups.values()].filter((g) => g.info.kind === 'tag' && g.shown > 0).map((g) => ({ id: g.info.id, text: `${g.info.label} · ${n(g.shown)}` })) : [];
    const analysed = library?.photos.size ?? 0;
    return {
      workingText: this.loadingText ?? (!this.started || (library === null && this.failure === null) ? 'Reading your library…' : null),
      failureText: this.failure,
      blockedText: library?.blocked ? BLOCKED_TEXT[library.blocked] : null,
      stillLookingText: ready && this.analysing ? STILL_LOOKING_TEXT : null,
      coverageText: ready && !this.analysing && analysed < library!.photosInLibrary
        ? `${count(library!.photosInLibrary - analysed, 'photo isn’t', 'photos aren’t')} sorted yet. Resume the scan from the Scan tab whenever you like, to sort ${library!.photosInLibrary - analysed === 1 ? 'it' : 'them'}.`
        : null,
      recentlyTrashed: ready ? this.recentlyTrashedView() : null,
      clutter,
      other,
      chips,
      chipsText: chips.length > 0 ? 'Tagged across all categories:' : null,
      emptyText: ready && clutter === null && other === null && chips.length === 0 ? 'No photo has been analysed yet. Check for new photos on the Scan tab analyses them; then your photos are sorted into categories here.' : null,
      pageTabs: this.pages.map((p) => ({ id: p.info.id, text: p.info.label, selected: p.info.id === this.activeId, opening: p.opening })),
      pageTabsShown: this.pages.length > 0,
      shownOpening: this.page?.opening ?? 0,
      page: this.pageView(),
      tilePx: this.size.current.tilePx,
      canShrink: this.size.canShrink,
      canGrow: this.size.canGrow,
      protectedNote: this.protectedNote,
      notice: this.notice,
      viewer: this.viewerView(),
      version: this.version,
    };
  }

  private pageView(): ReviewPageView | null {
    const page = this.page;
    if (!page) return null;
    const keptNow = page.order.filter((e) => this.isKept(e.mediaKey)).length;
    const protectedCount = page.order.filter((e) => !this.isKept(e.mediaKey) && this.statusOf(this.library!.photos.get(e.mediaKey)!) !== 'trashable').length;
    const bar = [count(page.order.length, 'photo', 'photos')];
    if (protectedCount > 0) bar.push(`${n(protectedCount)} protected`);
    if (keptNow > 0) bar.push(keptCount(keptNow));
    const kind = page.info.kind;
    return {
      id: page.info.id,
      title: page.info.label,
      about: page.info.about,
      kindNote: kind === 'keep' ? 'Most people keep photos like these.'
        : kind === 'neutral' || kind === 'hard' ? 'Not suggestions, just what’s in your library.'
          : null,
      barText: bar.join(' · '),
      trashButtonText: `Trash marked (${n(this.keysToTrash(page).length)})`,
      markState: page.grid.selected.size === 0 ? null : markStateOf(this.selectedKeys(page).filter((key) => this.trashableHere(page, key)), page.marked),
      sort: page.sort,
      sortButtons: SORTS.map((s) => ({ ...s, selected: s.id === page.sort })),
      likeOpen: page.likeOpen,
      likeText: page.likeText,
      likeStatus: page.likeLoading
        ? page.likePercent !== null ? `Downloading the AI model (once): ${page.likePercent}%` : 'Getting the AI model ready (about 10–20 s the first time)…'
        : page.sort === 'like' ? `Most like “${page.likeText.trim()}” first; nothing is hidden.` : null,
      count: page.order.length,
      focusIndex: page.order.length > 0 ? page.grid.focus : null,
      focusPulse: this.focusPulse,
      keptText: page.keptEarlier > 0 && !page.showKept ? `Kept: ${n(page.keptEarlier)}` : null,
      showingKept: page.showKept,
      confirm: page.confirming,
      trashed: page.trashed ? { text: page.trashed.text, canUndo: !page.trashed.undone && page.trashed.decisionId !== null } : null,
      history: this.trashedFromHere(page.info.id),
    };
  }

  private viewerView(): ViewerView | null {
    const viewer = this.viewer;
    if (!viewer) return null;
    const key = viewer.keys[viewer.index]!;
    const photo = this.library?.photos.get(key);
    if (!photo) return null;
    const large = this.large.get(key);
    const failed = large === 'failed';
    const place = this.places.get(key);
    const membership = place ? [place.category, ...place.tags].find((m) => m.id === viewer.place) : undefined;
    const page = this.page;
    const marked = page !== null && page.marked.has(key) && this.trashableHere(page, key);
    const selectionText = this.isKept(key) ? 'Kept by you: not offered for the trash'
      : this.statusOf(photo) !== 'trashable' || photo.approved ? this.tileTitle(photo)
        : markedText(marked);
    return {
      mediaKey: key,
      imageUrl: (large && !failed ? large : null) ?? this.thumbs.url(key),
      loading: large === null || large === undefined,
      statusText: failed ? 'The large preview could not be loaded; showing the thumbnail.' : large ? null : 'Loading the large preview…',
      detailText: membership ? `Closest match: “${membership.closest}”` : null,
      infoText: `${viewer.index + 1} of ${n(viewer.keys.length)} · ${photoDay(photo.takenAtMs)}`,
      selectionText,
      toggleText: 'Toggle trash',
      tone: marked ? 'negative' : 'neutral',
      link: `https://photos.google.com/photo/${key}`,
      ...this.rotations.of(key),
    };
  }
}

/** What a trashing did, in words. */
function trashedText(label: string, queued: number, leftOut: number): string {
  const why = leftOut === 1 ? 'it is protected now, gone from the library or already in the trash queue' : 'they are protected now, gone from the library or already in the trash queue';
  if (queued === 0) return `Nothing was moved to the trash: ${count(leftOut, 'photo', 'photos')} changed since the page opened; ${why}.`;
  const moved = `Moved ${count(queued, 'photo', 'photos')} from ${label} to the trash. You can restore them from the Clutter list for ${TRASH_DAYS} days.`;
  return leftOut === 0 ? moved : `${moved} ${count(leftOut, 'photo was', 'photos were')} left out: ${why}.`;
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}
