// How one run of a library read or an analysis went, in numbers: where its time went, how often
// Google was slow or refused, how many photos it did. The scan and the analysis record into these;
// the background page keeps them in the problem log (problemLog.ts), so that Copy diagnostics can
// show why a run was slow, also after it ended. Counts and times only, never photo data.

import type { RefreshAudit } from '../scan/refreshAudit';

/** One listing's requests during a library read ("library", "album contents"…). */
export interface ListingStats {
  /** Requests that came back with a page. */
  pages: number;
  /** Time spent in those requests, including saving the page. */
  requestMs: number;
  slowestMs: number;
  /** Retries, by why. */
  networkRetries: number;
  rateLimits: number;
  refusals: number;
  /** Waiting between requests (pacing) and before retries. */
  waitedMs: number;
}

/** What the quick-refresh check (scan/refreshAudit.ts) found when a full read finished. */
export type RefreshAuditOutcome =
  | { kind: 'compared'; audit: RefreshAudit }
  | { kind: 'no earlier read' }
  | { kind: 'failed'; reason: string };

/** Whether a library read was a full read or a quick refresh (scan/quickRefresh.ts), and what it carried over. */
export interface ReadKind {
  kind: 'full read' | 'quick refresh';
  /** When the full read behind the album contents started: this read's own start for a full read. */
  fullReadStartedAtMs: number;
  /** Albums whose contents this read carried over instead of reading them again. */
  albumsCarried: number;
}

/** How the album contents were read in lanes (scan/laneTuner.ts); 2026-12-27. */
export interface AlbumLaneStats {
  /** Albums read (not carried over) and how long that took from the first to the last. */
  albumsRead: number;
  wallMs: number;
  /** Lanes at the start and the most at once, and how often a lane was added or the lanes were halved after a rate limit. */
  startLanes: number;
  peakLanes: number;
  lanesAdded: number;
  backoffs: number;
}

export interface ScanRunStats {
  stage: 'library read';
  listings: Record<string, ListingStats>;
  /** Set when the read began (2026-12-07; absent in stats saved before). */
  read?: ReadKind;
  /** Set once a full read finished (2026-12-07; absent in stats saved before, and after a quick refresh). */
  refreshAudit?: RefreshAuditOutcome;
  /** Set once the album contents were read (2026-12-27; absent in stats saved before, and when none had to be read). */
  albumLanes?: AlbumLaneStats;
}

export interface AnalysisRunStats {
  stage: 'analysis';
  /** Photos in the library, and how many already had a fingerprint when the run began. */
  photos: number;
  alreadyAnalysed: number;
  photosDone: number;
  previewsFailed: number;
  /** The level of detail, and the speed the first speed check measured (photos per second). */
  detail: number | null;
  measuredPhotosPerSecond: number | null;
  /** Getting the AI model ready, including a download; whether its files were on this computer already. */
  modelMs: number;
  modelCached: boolean | null;
  speedCheckMs: number;
  /** Reading the library's pages to find the photos to do. */
  pagesMs: number;
  /** Per photo, summed over the run (see ai/speed.ts PhotoTiming). */
  aiMs: number;
  /** The AI's two steps on their own, overlapping (2026-12-06; absent in stats saved before). */
  fingerprintMs?: number;
  facesMs?: number;
  previewMs: number;
  saveMs: number;
  gentleMs: number;
  otherMs: number;
  /** Google limiting preview downloads: how often, and how long it waited. */
  rateLimits: number;
  rateLimitWaitMs: number;
  /** Waits for the network to come back (2026-11-27; absent in stats saved before), and how long they took. */
  networkWaits?: number;
  networkWaitMs?: number;
  /** Full speed when the run began and when it was last saved. */
  fullSpeedAtStart: boolean | null;
  fullSpeedNow: boolean | null;
  /** Which graphics card the browser offers ("intel / gen-12lp"); null when unknown. */
  graphics: string | null;
  /**
   * The photos done while the Google Photos tab was out of sight, where the browser may slow it down, and while it was
   * in sight, each with its wait for previews (2026-12-10; absent in stats saved before). Photos whose page script
   * did not say are in neither.
   */
  tabHidden?: TabShare;
  tabShown?: TabShare;
}

/** Photos done in one state of the Google Photos tab, and their wait for previews. */
export interface TabShare {
  photos: number;
  previewMs: number;
}

export type RunStats = ScanRunStats | AnalysisRunStats;

const emptyListing = (): ListingStats => ({ pages: 0, requestMs: 0, slowestMs: 0, networkRetries: 0, rateLimits: 0, refusals: 0, waitedMs: 0 });

/** What a library read records. */
export class ScanStats {
  readonly stats: ScanRunStats = { stage: 'library read', listings: {} };

  private listing(label: string): ListingStats {
    this.stats.listings[label] ??= emptyListing();
    return this.stats.listings[label];
  }

  page(label: string, ms: number): void {
    const l = this.listing(label);
    l.pages++;
    l.requestMs += ms;
    l.slowestMs = Math.max(l.slowestMs, ms);
  }

  retry(label: string, why: 'network' | 'rate limit' | 'refused'): void {
    const l = this.listing(label);
    if (why === 'network') l.networkRetries++;
    else if (why === 'rate limit') l.rateLimits++;
    else l.refusals++;
  }

  waited(label: string, ms: number): void {
    this.listing(label).waitedMs += ms;
  }

  albumsReadInLanes(lanes: AlbumLaneStats): void {
    this.stats.albumLanes = lanes;
  }

  audited(outcome: RefreshAuditOutcome): void {
    this.stats.refreshAudit = outcome;
  }

  began(kind: ReadKind['kind'], fullReadStartedAtMs: number): void {
    this.stats.read = { kind, fullReadStartedAtMs, albumsCarried: 0 };
  }

  albumCarried(): void {
    if (this.stats.read === undefined) throw new Error('An album was carried over before the read began.');
    this.stats.read.albumsCarried++;
  }
}

/** What an analysis records. */
export class AnalysisStats {
  readonly stats: AnalysisRunStats = {
    stage: 'analysis', photos: 0, alreadyAnalysed: 0, photosDone: 0, previewsFailed: 0, detail: null, measuredPhotosPerSecond: null,
    modelMs: 0, modelCached: null, speedCheckMs: 0, pagesMs: 0, aiMs: 0, previewMs: 0, saveMs: 0, gentleMs: 0, otherMs: 0,
    rateLimits: 0, rateLimitWaitMs: 0, fullSpeedAtStart: null, fullSpeedNow: null, graphics: null,
  };

  begin(photos: number, alreadyAnalysed: number, detail: number, measuredPhotosPerSecond: number): void {
    Object.assign(this.stats, { photos, alreadyAnalysed, detail, measuredPhotosPerSecond });
  }

  photo(t: { ai: number; fingerprint?: number; faces?: number; preview: number; save: number; pace: number; other: number }, tabHidden: boolean | null): void {
    const s = this.stats;
    if (tabHidden !== null) {
      const share = tabHidden ? (s.tabHidden ??= { photos: 0, previewMs: 0 }) : (s.tabShown ??= { photos: 0, previewMs: 0 });
      share.photos++;
      share.previewMs += t.preview;
    }
    s.photosDone++;
    s.aiMs += t.ai;
    s.fingerprintMs = (s.fingerprintMs ?? 0) + (t.fingerprint ?? 0);
    s.facesMs = (s.facesMs ?? 0) + (t.faces ?? 0);
    s.previewMs += t.preview;
    s.saveMs += t.save;
    s.gentleMs += t.pace;
    s.otherMs += t.other;
  }

  previewFailed(): void {
    this.stats.previewsFailed++;
  }

  rateLimited(waitMs: number): void {
    this.stats.rateLimits++;
    this.stats.rateLimitWaitMs += waitMs;
  }

  networkWait(waitMs: number): void {
    this.stats.networkWaits = (this.stats.networkWaits ?? 0) + 1;
    this.stats.networkWaitMs = (this.stats.networkWaitMs ?? 0) + waitMs;
  }

  add(part: 'modelMs' | 'speedCheckMs' | 'pagesMs', ms: number): void {
    this.stats[part] += ms;
  }
}
