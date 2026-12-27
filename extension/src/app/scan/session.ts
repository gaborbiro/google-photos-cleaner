// One library scan of one account.
// Reads the library, favourites, archive, album list and every album's entries, one page at a
// time, saving each page with its resume point; resumes the account's unfinished run if there
// is one.

import type { IndexedDbInventoryStore } from './inventoryStore';
import { emitUsage } from '../shared/usageClient';
import { durationBucket, type PauseReason } from '../shared/usage';
import { failureReason } from '../shared/failureReason';
import type { AlbumStatus, ScanPhase, ScanRun } from './model';
import { INCOMPATIBLE_TEXT, isIncompatible, logGoogleProblem, noteUnclearSignIn, refusedText, scanWhere, type GoogleProblem, type ScanRead } from '../shared/googleProblems';
import { ScanStats } from '../shared/runStats';
import { scrubbed } from '../../shared/scrub';
import { canCarryAlbum, refreshBasis } from './quickRefresh';
import { fullReadStartedAtMs } from './report';
import { auditRefresh } from './refreshAudit';
import { SCREENSHOTS_DOCUMENT_KIND, SourceError, waitingForPhotosText, waitsForPhotos, type PhotosSource } from './source';

export interface ScanPolicy {
  pacingMs: number;
  /**
   * How many albums are read at the same time. Each lane keeps the pacing between its own requests, so the requests
   * per second go up with the lanes; a rate limit from Google holds every lane (see [ScanSession.holdUntilMs]).
   */
  albumLanes: number;
  maxTransientRetries: number;
  transientBaseDelayMs: number;
  /** The longest gap between network retries: waits double from [transientBaseDelayMs] up to this. */
  transientMaxDelayMs: number;
  maxRateLimitRetries: number;
  rateLimitBaseDelayMs: number;
  maxRpcRetries: number;
}

export const DEFAULT_POLICY: ScanPolicy = {
  pacingMs: 300,
  // Three albums at once (2026-12-27): they were read one after another, each page after a pause, which took long in a
  // library with hundreds of albums. Set to 1 to read them in turn again.
  albumLanes: 3,
  // About half an hour of network trouble before it pauses (2026-11-27): a laptop opened after sleeping is offline
  // for a while, and the scan of a large library takes hours. Was 4 retries, half a minute.
  maxTransientRetries: 35,
  transientBaseDelayMs: 2_000,
  transientMaxDelayMs: 60_000,
  maxRateLimitRetries: 3,
  rateLimitBaseDelayMs: 30_000,
  maxRpcRetries: 2,
};

export interface ScanProgress {
  phase: ScanPhase | null;
  libraryEntries: number;
  favouriteEntries: number;
  archiveEntries: number;
  /** Photos in Google's own screenshot album (absent in jobs saved before it was read). */
  googleScreenshotEntries?: number;
  albumsListed: number;
  albumsRead: number;
  albumsFailed: number;
  /** While the library is read newest to oldest: the oldest photo date reached so far. */
  libraryReachedMs: number | null;
  /** Something the user should know right now (a retry, a reset); null when all is well. */
  notice: string | null;
  /** When Google's answer stopped it, the details for a support request (absent in jobs saved before this existed). */
  googleProblem?: GoogleProblem | null;
  /**
   * When the full read behind this scan's album contents started (quickRefresh.ts): the shared rules call the scan
   * out of date once it is more than a day old. Absent in jobs saved before this existed, and before the scan starts.
   */
  albumsReadAtMs?: number;
}

export type ScanOutcome =
  | { kind: 'completed' }
  /**
   * Stopped by a problem the user can fix (session, tab, network, rate limit); resumable. When only
   * Google Photos was missing ([untilPhotosOpen]), it continues by itself once it is back.
   */
  | { kind: 'paused'; reason: string; untilPhotosOpen: boolean; why: PauseReason }
  /** Stopped by something that needs an update of the extension; not resumable. */
  | { kind: 'failed'; reason: string; why: PauseReason }
  /** The user paused it. */
  | { kind: 'stopped' }
  /** Could not even start (no Photos tab, signed out, other account); [untilPhotosOpen] as for paused. */
  | { kind: 'not-started'; reason: string; untilPhotosOpen: boolean; why: PauseReason };

export interface ScanDeps {
  account: string;
  source: PhotosSource;
  store: IndexedDbInventoryStore;
  policy?: ScanPolicy;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Where this run's numbers go (see shared/runStats.ts); kept by the background page. */
  stats?: ScanStats;
  /** Asked before every request: true once the user has paused the scan. */
  shouldStop: () => Promise<boolean>;
  onProgress: (progress: ScanProgress) => Promise<void>;
  /**
   * Reads every album even when a quick refresh could build on the last read (quickRefresh.ts): the automatic check
   * (ScanJob.automatic), which runs once the albums were read in full a good part of a day ago, so the scan it leaves
   * stays in date for a day again. A resumed run keeps how it started.
   */
  fullRead?: boolean;
}

/** Stops the scan with a reason; the run becomes PAUSED (resumable) or FAILED. */
class ScanStop extends Error {
  constructor(readonly outcome: 'paused' | 'failed', message: string, readonly cause: unknown = null) {
    super(message);
  }
}

class UserStop extends Error {}

/** Thrown into the other album lanes once one lane has failed, so they stop at their next request. */
class LaneAborted extends Error {}

/** An RPC error that kept failing; handled by the phase (reset a saved position, mark an album failed). */
class RpcFailed extends Error {
  constructor(readonly error: SourceError) {
    super(error.message);
  }
}

/** The one read whose failure doesn't stop the scan (screenshotsPhase). */
const SCREENSHOTS_READ: ScanRead = 'Google’s screenshots';

/** Google answered in a way Photo Cleaner can't use: changed, refused, or kept answering with an error code. */
function isGoogleAnswerProblem(cause: unknown): boolean {
  return cause instanceof SourceError && (isIncompatible(cause.kind) || cause.kind === 'RPC_ERROR' || cause.kind === 'PREVIEW_UNAVAILABLE');
}

/** A continuation token already used by this listing would page forever. */
function refuseRepeatedPageToken(seen: Set<string>, candidate: string | null, label: string): void {
  if (candidate !== null && seen.has(candidate)) throw new SourceError('PROTOCOL', `${label} repeated a page token`);
}

export async function runScan(deps: ScanDeps): Promise<ScanOutcome> {
  return new ScanSession(deps).execute();
}

class ScanSession {
  private readonly policy: ScanPolicy;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private run!: ScanRun;
  private phase: ScanPhase | null = null;
  private notice: string | null = null;
  private googleProblem: GoogleProblem | null = null;
  private libraryReachedMs: number | null = null;
  /** Google's screenshot album, once looked up in this session: its key, null when there is none, undefined before. */
  private screenshotAlbum: string | null | undefined = undefined;
  private readonly stats: ScanStats;
  /** The first failure of an album lane: the other lanes stop, and the phase throws it once they have. */
  private laneFailure: { error: unknown } | null = null;
  /** After Google limited requests: no lane sends anything before this time. */
  private holdUntilMs = 0;
  /** Progress reports go out one at a time, so a late, older one never follows a newer one. */
  private progressChain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ScanDeps) {
    this.policy = deps.policy ?? DEFAULT_POLICY;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.stats = deps.stats ?? new ScanStats();
  }

  async execute(): Promise<ScanOutcome> {
    const { store, account } = this.deps;
    let signedIn: string;
    try {
      signedIn = (await this.request('session check', () => this.deps.source.status())).accountFingerprint;
    } catch (e) {
      if (e instanceof ScanStop) return { kind: 'not-started', reason: e.message, untilPhotosOpen: waitsForPhotos(e.cause), why: failureReason(e.cause) };
      if (e instanceof UserStop) return { kind: 'stopped' };
      throw e;
    }
    if (signedIn !== account) {
      return { kind: 'not-started', reason: 'The Google Photos tab is signed in to a different account. Switch it to this account, then scan.', untilPhotosOpen: false, why: 'other_account' };
    }

    const latest = await store.latestRun(account);
    const unfinished = latest && (latest.status === 'RUNNING' || latest.status === 'PAUSED') ? latest : null;
    // A new read builds on the last completed one when its full read is recent: a quick refresh (quickRefresh.ts).
    const basis = this.deps.fullRead === true ? null : refreshBasis(await store.previousCompletedRun(account, null), this.now());
    this.run = unfinished ?? (await store.createRun(account, this.now(), basis));
    this.stats.began(this.run.basisRunId == null ? 'full read' : 'quick refresh', fullReadStartedAtMs(this.run));
    await store.updateRunStatus(this.run.id, 'RUNNING', null, null);
    emitUsage({ name: 'scan_started', params: {} }, `scan:${this.run.id}:started`);
    if (unfinished) this.libraryReachedMs = await store.oldestTakenAtMs(this.run.id);

    try {
      await this.emitProgress();
      await this.libraryPhase();
      await this.favouritesPhase();
      await this.archivePhase();
      await this.screenshotsPhase();
      await this.albumListPhase();
      await this.albumMembersPhase();
      await this.albumRereads();
      this.phase = null;
      this.notice = null;
      await store.updateRunStatus(this.run.id, 'COMPLETED', null, this.now());
      // After a full read, before the previous read is dropped: what a quick refresh would have missed (refreshAudit.ts).
      if (this.run.basisRunId == null) await this.auditRefresh();
      await store.deleteOtherRuns(account, this.run.id);
      await this.emitProgress();
      emitUsage({ name: 'scan_finished', params: { duration_bucket: durationBucket(this.now() - this.run.startedAtMs) } }, `scan:${this.run.id}:finished`);
      return { kind: 'completed' };
    } catch (e) {
      if (e instanceof UserStop) {
        await store.updateRunStatus(this.run.id, 'PAUSED', 'Paused', null);
        return { kind: 'stopped' };
      }
      if (e instanceof ScanStop) {
        const failed = e.outcome === 'failed';
        await store.updateRunStatus(this.run.id, failed ? 'FAILED' : 'PAUSED', e.message, failed ? this.now() : null);
        this.notice = e.message;
        await this.emitProgress();
        return e.outcome === 'paused' ? { kind: 'paused', reason: e.message, untilPhotosOpen: waitsForPhotos(e.cause), why: failureReason(e.cause) } : { kind: 'failed', reason: e.message, why: failureReason(e.cause) };
      }
      throw e;
    }
  }

  /**
   * Compares this finished full read with the previous read and keeps the outcome in the run's numbers:
   * the check that quick refreshes stay safe. It changes nothing: if it fails, the scan still completes,
   * and the failure is logged and shows in Copy diagnostics.
   */
  private async auditRefresh(): Promise<void> {
    const { store, account } = this.deps;
    try {
      const previous = await store.previousCompletedRun(account, this.run.id);
      if (previous === null) {
        this.stats.audited({ kind: 'no earlier read' });
        return;
      }
      this.stats.audited({ kind: 'compared', audit: auditRefresh(await store.snapshot(previous.id), await store.snapshot(this.run.id)) });
    } catch (error) {
      console.warn('Photo Cleaner: the quick-refresh check failed', error);
      // Copy diagnostics shows the reason: scrubbed, as every message the problem log keeps.
      this.stats.audited({ kind: 'failed', reason: scrubbed(error instanceof Error ? error.message : String(error)) });
    }
  }

  // --- phases ---

  private async libraryPhase(): Promise<void> {
    this.phase = 'LIBRARY';
    await this.pagedPhase('LIBRARY', '', 'library', async (token) => {
      const page = await this.deps.source.libraryPage(token);
      this.verifyAccount(page.accountFingerprint);
      await this.deps.store.savePage(this.run.id, { phase: 'LIBRARY', entries: page.entries }, page.nextPageToken);
      for (const item of page.entries) {
        if (this.libraryReachedMs === null || item.takenAtMs < this.libraryReachedMs) this.libraryReachedMs = item.takenAtMs;
      }
      return page.nextPageToken;
    });
  }

  private async favouritesPhase(): Promise<void> {
    this.phase = 'FAVOURITES';
    await this.pagedPhase('FAVOURITES', '', 'favourites', async (token) => {
      const page = await this.deps.source.favouritesPage(token);
      this.verifyAccount(page.accountFingerprint);
      await this.deps.store.savePage(this.run.id, { phase: 'FAVOURITES', entries: page.entries }, page.nextPageToken);
      return page.nextPageToken;
    });
  }

  private async archivePhase(): Promise<void> {
    this.phase = 'ARCHIVE';
    await this.pagedPhase('ARCHIVE', '', 'archive', async (token) => {
      const page = await this.deps.source.archivePage(token);
      this.verifyAccount(page.accountFingerprint);
      await this.deps.store.savePage(this.run.id, { phase: 'ARCHIVE', entries: page.entries }, page.nextPageToken);
      return page.nextPageToken;
    });
  }

  /**
   * Google's own "Screenshots and recordings" album: found among the Documents albums by its kind, then read like
   * favourites. A library without one (no Documents albums yet) has no Google screenshots: the phase ends empty.
   * Should Google ever list two, the first is read.
   *
   * Only this read may fail without stopping the scan: it only adds photos to the Screenshots tag and protects nothing.
   * When Google answers in a way Photo Cleaner can't use (changed, refused, or an error code), the problem is logged
   * (problem log, usage statistics), what was read of the album is dropped so the scan holds all of it or none, and
   * the scan goes on; the next scan tries again. A sign-out, the network or a pause stop it as any other read.
   * (2026-12-21: two users' scans stopped here for good, with a reply the parser refused.)
   */
  private async screenshotsPhase(): Promise<void> {
    this.phase = 'SCREENSHOTS';
    try {
      await this.readScreenshots();
    } catch (e) {
      if (!(e instanceof ScanStop && isGoogleAnswerProblem(e.cause))) throw e;
      this.googleProblem = null;
      await this.deps.store.resetPhase(this.run.id, 'SCREENSHOTS');
      await this.emitProgress();
    }
  }

  private async readScreenshots(): Promise<void> {
    await this.pagedPhase('SCREENSHOTS', '', SCREENSHOTS_READ, async (token) => {
      if (this.screenshotAlbum === undefined) {
        const found = await this.deps.source.documentAlbums();
        this.verifyAccount(found.accountFingerprint);
        this.screenshotAlbum = found.albums.find((a) => a.kind === SCREENSHOTS_DOCUMENT_KIND)?.albumKey ?? null;
      }
      if (this.screenshotAlbum === null) {
        await this.deps.store.savePage(this.run.id, { phase: 'SCREENSHOTS', entries: [] }, null);
        return null;
      }
      const page = await this.deps.source.documentAlbumPage(this.screenshotAlbum, token);
      this.verifyAccount(page.accountFingerprint);
      await this.deps.store.savePage(this.run.id, { phase: 'SCREENSHOTS', entries: page.entries }, page.nextPageToken);
      return page.nextPageToken;
    });
  }

  private async albumListPhase(): Promise<void> {
    this.phase = 'ALBUM_LIST';
    await this.pagedPhase('ALBUM_LIST', '', 'album list', async (token) => {
      const page = await this.deps.source.albumsPage(token);
      this.verifyAccount(page.accountFingerprint);
      await this.deps.store.savePage(this.run.id, { phase: 'ALBUM_LIST', entries: page.entries }, page.nextPageToken);
      return page.nextPageToken;
    });
  }

  private async albumMembersPhase(): Promise<void> {
    this.phase = 'ALBUM_MEMBERS';
    const store = this.deps.store;
    const basisRunId = this.run.basisRunId ?? null;
    // In a quick refresh: the albums as the read built on had them, to carry over those that didn't change.
    const then = new Map(basisRunId === null ? [] : (await store.albums(basisRunId)).map((s) => [s.album.albumKey, s]));
    const toRead: AlbumStatus[] = [];
    for (const status of await store.albums(this.run.id)) {
      if (status.membersComplete && status.failureReason === null) continue;
      if (basisRunId !== null && status.failureReason === null && canCarryAlbum(then.get(status.album.albumKey), status.album)) {
        await store.carryAlbum(this.run.id, basisRunId, status.album.albumKey);
        this.stats.albumCarried();
        await this.emitProgress();
        continue;
      }
      if (status.failureReason !== null) await store.resetPhase(this.run.id, 'ALBUM_MEMBERS', status.album.albumKey);
      toRead.push(status);
    }
    await this.readAlbumsInLanes(toRead);
  }

  /**
   * Reads the albums [policy.albumLanes] at a time. Each album is still read page by page from its own saved resume
   * point, so a pause or a crash leaves every album either complete or resumable. The first failure of any lane stops
   * the others at their next request and is thrown once they have all stopped.
   */
  private async readAlbumsInLanes(albums: AlbumStatus[]): Promise<void> {
    const lanes = this.policy.albumLanes;
    if (!Number.isInteger(lanes) || lanes < 1) throw new Error(`albumLanes must be a whole number of at least 1, not ${lanes}`);
    const queue = [...albums];
    this.laneFailure = null;
    const lane = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        if (this.laneFailure !== null) return;
        try {
          await this.readAlbum(next);
        } catch (error) {
          this.laneFailure ??= { error };
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, lane));
    const failure = this.laneFailure as { error: unknown } | null;
    this.laneFailure = null;
    if (failure !== null) throw failure.error;
  }

  private async readAlbum(status: AlbumStatus): Promise<void> {
    const album = status.album;
    try {
      await this.pagedPhase('ALBUM_MEMBERS', album.albumKey, 'album contents', async (token) => {
        const page = await this.deps.source.albumItemsPage(album.albumKey, album.authKey, token);
        this.verifyAccount(page.accountFingerprint);
        await this.deps.store.savePage(this.run.id, { phase: 'ALBUM_MEMBERS', albumKey: album.albumKey, entries: page.entries }, page.nextPageToken);
        return page.nextPageToken;
      });
    } catch (e) {
      if (e instanceof RpcFailed) {
        await this.deps.store.markAlbumFailed(this.run.id, album.albumKey, `Google Photos refused to list it (code ${e.error.rpcCode ?? e.error.httpStatus ?? 'unknown'})`);
        await this.emitProgress();
        return;
      }
      // Google reports some inaccessible shared albums as "permission denied", which looks like a
      // lost session. Only a fresh session check can tell the two apart.
      if (e instanceof ScanStop && e.cause instanceof SourceError && e.cause.kind === 'SESSION' && (await this.sessionStillValid())) {
        await this.deps.store.markAlbumFailed(this.run.id, album.albumKey, "This account isn't allowed to open it (for example a shared album you were removed from)");
        await this.emitProgress();
        return;
      }
      throw e;
    }
  }

  /**
   * Reads every fully read album whose entries don't add up to Google's count a second time, and
   * records whether the same entries came back. Google's count can include entries this account
   * can't see; a lost page or a list cut short would hardly repeat identically. The shared rules
   * decide what the outcome means. Albums still to check are found again on resume.
   */
  private async albumRereads(): Promise<void> {
    for (const status of await this.deps.store.albums(this.run.id)) {
      const reported = status.album.reportedItemCount;
      const mismatched = status.membersComplete && status.failureReason === null && reported !== null && reported !== status.membersSeen;
      if (mismatched && status.reread === null) await this.rereadAlbum(status);
    }
  }

  private async rereadAlbum(status: AlbumStatus): Promise<void> {
    const album = status.album;
    // mediaKey -> dedupKey, the first of each, as the first read saved them.
    const entries = new Map<string, string>();
    let token: string | null = null;
    const seenTokens = new Set<string>();
    try {
      do {
        if (token !== null) seenTokens.add(token);
        const page = await this.request('album contents', async () => {
          const candidate = await this.deps.source.albumItemsPage(album.albumKey, album.authKey, token);
          refuseRepeatedPageToken(seenTokens, candidate.nextPageToken, 'album contents');
          return candidate;
        });
        this.verifyAccount(page.accountFingerprint);
        for (const entry of page.entries) if (!entries.has(entry.mediaKey)) entries.set(entry.mediaKey, entry.dedupKey);
        token = page.nextPageToken;
      } while (token !== null);
    } catch (e) {
      // Refused the second time: nothing is recorded, so the mismatch keeps blocking.
      if (e instanceof RpcFailed) return;
      if (e instanceof ScanStop && e.cause instanceof SourceError && e.cause.kind === 'SESSION' && (await this.sessionStillValid())) return;
      throw e;
    }
    const saved = await this.deps.store.albumEntries(this.run.id, album.albumKey);
    const same = saved.length === entries.size && saved.every((s) => entries.get(s.mediaKey) === s.dedupKey);
    await this.deps.store.recordReread(this.run.id, album.albumKey, same ? 'SAME_ENTRIES' : 'DIFFERENT_ENTRIES');
    await this.emitProgress();
  }

  /**
   * Pages through one phase from its saved resume point. A saved page token that Google no
   * longer accepts restarts the phase from the beginning, once.
   */
  private async pagedPhase(phase: ScanPhase, scope: string, label: ScanRead, fetchAndSave: (token: string | null) => Promise<string | null>): Promise<void> {
    const cursor = await this.deps.store.cursor(this.run.id, phase, scope);
    if (cursor?.completed) return;
    let token = cursor?.nextPageToken ?? null;
    let usingSavedToken = token !== null;
    const seenTokens = new Set<string>();
    for (;;) {
      if (token !== null) seenTokens.add(token);
      let next: string | null;
      try {
        next = await this.request(label, async () => {
          const candidate = await fetchAndSave(token);
          refuseRepeatedPageToken(seenTokens, candidate, label);
          return candidate;
        });
      } catch (e) {
        if (!(e instanceof RpcFailed)) throw e;
        if (!usingSavedToken) {
          if (phase === 'ALBUM_MEMBERS') throw e;
          this.googleProblem = logGoogleProblem(scanWhere(label), e.error, { stops: label !== SCREENSHOTS_READ });
          throw new ScanStop('paused', refusedText(label, e.error.rpcCode ?? e.error.httpStatus), e.error);
        }
        this.notice = `The saved position in the ${label} expired; reading it again from the start.`;
        await this.deps.store.resetPhase(this.run.id, phase, scope);
        token = null;
        usingSavedToken = false;
        seenTokens.clear();
        continue;
      }
      usingSavedToken = false;
      await this.emitProgress();
      if (next === null) return;
      token = next;
    }
  }

  // --- request policy ---

  private async request<T>(label: ScanRead, block: () => Promise<T>): Promise<T> {
    let transientFailures = 0;
    let rateLimits = 0;
    let rpcFailures = 0;
    for (;;) {
      if (await this.deps.shouldStop()) throw new UserStop();
      if (this.laneFailure !== null) throw new LaneAborted();
      const held = this.holdUntilMs - this.now();
      if (held > 0) await this.wait(label, held);
      await this.wait(label, this.policy.pacingMs);
      const start = this.now();
      try {
        const result = await block();
        this.stats.page(label, this.now() - start);
        if (transientFailures > 0 || rateLimits > 0) this.notice = null;
        return result;
      } catch (e) {
        if (!(e instanceof SourceError)) throw e;
        switch (e.kind) {
          case 'TRANSIENT': {
            transientFailures++;
            if (transientFailures > this.policy.maxTransientRetries) {
              throw new ScanStop('paused', `Repeated network problems while reading the ${label}. Resume when the connection is stable.`, e);
            }
            this.notice = `Network problem while reading the ${label}; waiting for the connection (try ${transientFailures} of ${this.policy.maxTransientRetries}).`;
            await this.emitProgressIfStarted();
            this.stats.retry(label, 'network');
            await this.wait(label, Math.min(this.policy.transientBaseDelayMs * 2 ** (transientFailures - 1), this.policy.transientMaxDelayMs));
            break;
          }
          case 'RATE_LIMIT': {
            rateLimits++;
            if (rateLimits > this.policy.maxRateLimitRetries) throw new ScanStop('paused', 'Google is limiting requests. Resume the scan later.', e);
            this.notice = `Google is limiting requests; waiting before retrying (${rateLimits}/${this.policy.maxRateLimitRetries}).`;
            await this.emitProgressIfStarted();
            this.stats.retry(label, 'rate limit');
            const rateLimitDelay = this.policy.rateLimitBaseDelayMs * 2 ** (rateLimits - 1);
            this.holdUntilMs = Math.max(this.holdUntilMs, this.now() + rateLimitDelay);
            await this.wait(label, rateLimitDelay);
            break;
          }
          case 'RPC_ERROR':
            rpcFailures++;
            this.stats.retry(label, 'refused');
            if (rpcFailures > this.policy.maxRpcRetries) throw new RpcFailed(e);
            await this.wait(label, this.policy.transientBaseDelayMs);
            break;
          case 'SESSION':
          case 'NO_PHOTOS_TAB':
            noteUnclearSignIn(scanWhere(label), e);
            throw new ScanStop('paused', waitingForPhotosText(e), e);
          case 'PROTOCOL':
          case 'BAD_REQUEST':
          case 'PREVIEW_UNAVAILABLE': // a listing never fetches previews
            this.googleProblem = logGoogleProblem(scanWhere(label), e, { stops: label !== SCREENSHOTS_READ });
            throw new ScanStop('failed', INCOMPATIBLE_TEXT, e);
        }
      }
    }
  }

  /** Waits [ms] between or before requests for [label], counted in the run's numbers. */
  private async wait(label: string, ms: number): Promise<void> {
    const start = this.now();
    await this.sleep(ms);
    this.stats.waited(label, this.now() - start);
  }

  private async sessionStillValid(): Promise<boolean> {
    try {
      return (await this.deps.source.status()).accountFingerprint === this.run.accountFingerprint;
    } catch {
      return false;
    }
  }

  private verifyAccount(fingerprint: string): void {
    if (fingerprint !== this.run.accountFingerprint) {
      throw new ScanStop('paused', 'The Google Photos tab is now signed in to a different account. Switch back to the scanned account, then resume.');
    }
  }

  // --- progress ---

  private emitProgress(): Promise<void> {
    const report = this.progressChain.then(() => this.reportProgress());
    this.progressChain = report.catch(() => {});
    return report;
  }

  private async reportProgress(): Promise<void> {
    const store = this.deps.store;
    const cursors = await store.cursors(this.run.id);
    const seen = (phase: ScanPhase) => cursors.find((c) => c.phase === phase && c.scope === '')?.entriesSeen ?? 0;
    const albums = await store.albums(this.run.id);
    await this.deps.onProgress({
      phase: this.phase,
      libraryEntries: seen('LIBRARY'),
      favouriteEntries: seen('FAVOURITES'),
      archiveEntries: seen('ARCHIVE'),
      googleScreenshotEntries: seen('SCREENSHOTS'),
      albumsListed: albums.length,
      albumsRead: albums.filter((a) => a.membersComplete && a.failureReason === null).length,
      albumsFailed: albums.filter((a) => a.failureReason !== null).length,
      libraryReachedMs: this.phase === 'LIBRARY' ? this.libraryReachedMs : null,
      notice: this.notice,
      googleProblem: this.googleProblem,
      albumsReadAtMs: fullReadStartedAtMs(this.run),
    });
  }

  private async emitProgressIfStarted(): Promise<void> {
    if (this.run !== undefined) await this.emitProgress();
  }
}
