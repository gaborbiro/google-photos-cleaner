// The real trash: Google Photos' own, reached through a Photos tab signed in to the account (the
// service worker picks the tab; the page script refuses a tab signed in to anyone else).
//
// What counts is where each photo is afterwards, read back from Google's trash, not what Google
// answered: a request can fail after doing its work, or succeed without it. A photo whose request
// failed for a passing reason is "uncertain": the trash queue checks it again on its next pass and
// sends it again if it isn't in the trash, up to MAX_SENDS_PER_PHOTO times; after that it has failed,
// saying why, instead of being sent without end. While Google is limiting requests, no Photos tab
// is signed in to the account, or Google's trash could not be read, the queue waits instead of trying
// every two seconds.
//
// Users empty Google Photos' trash, some right after trashing, so a photo can be in neither the library nor the trash:
// deleted for good. Not being in the trash is then no proof that a restore worked: the photo must be back in the
// library, which is read (read-only) at the photo's taken time ([GoogleTrash.inLibrary]). A photo in neither place is
// "gone" ([TrashOutcome.gone]).

import { isNoSiteAccess, NO_SITE_ACCESS_TRASH_TEXT } from '../shared/siteAccess';
import { MAX_TRASH_BATCH, type OpError, type OpResult, type PageOp } from '../../shared/protocol';
import { INCOMPATIBLE_TEXT, isIncompatible, logGoogleProblem, trashWhere } from '../shared/googleProblems';
import { DELETED_FOR_GOOD_TEXT, StopTrashQueue, type TrashOutcome, type TrashService, type TrashTarget } from './trash';
import type { DedupKey } from '../../shared/ids';

/** Runs one operation in a Photos tab signed in to [account]. */
export type RunPageOp = (account: string, op: PageOp, params: Record<string, unknown>) => Promise<OpResult>;

/** A trash this long (pages of Google's listing) is not read to the end: the photos' state is then uncertain. */
const MAX_TRASH_PAGES = 400;
/** How long the queue rests after Google limited requests, or when no Photos tab was signed in to the account. */
export const REST_AFTER_RATE_LIMIT_MS = 60_000;
export const REST_WITHOUT_PHOTOS_MS = 15_000;
/** How long the queue rests after Google Photos' trash could not be read (see [GoogleTrash.inTrash]). */
export const REST_AFTER_UNREADABLE_TRASH_MS = 60_000;
export const UNREADABLE_TRASH_WAIT = "Waiting: Google Photos' trash could not be read; trying again in a minute.";
/**
 * How many requests may leave the same photo where it was, each failing for a reason that is tried
 * again straight away (RETRIED_AT_ONCE), before it counts as failed. Counted while this page runs (the
 * background page, for the trash queue): a new page starts counting again.
 */
export const MAX_SENDS_PER_PHOTO = 5;
/**
 * Library pages (Google's are 500 photos) read for one photo when they all hold photos taken at that very
 * millisecond: beyond that it isn't looked for, and is taken as not found. Real libraries never come near it.
 */
const MAX_LIBRARY_PAGES_PER_PHOTO = 4;

const PASSING: ReadonlySet<OpError['kind']> = new Set(['TRANSIENT', 'RATE_LIMIT', 'NO_PHOTOS_TAB', 'SESSION', 'RPC_ERROR']);
/**
 * The passing failures the queue tries again on its next pass, two seconds later. The others make it
 * rest first (Google limiting requests, no Photos tab signed in to the account) and are not counted:
 * waiting for the user to open Google Photos is no reason to give up on a photo.
 */
const RETRIED_AT_ONCE: ReadonlySet<OpError['kind']> = new Set(['TRANSIENT', 'RPC_ERROR']);

export class GoogleTrash implements TrashService {
  private restUntilMs = 0;
  private restReason: string | null = null;
  /** Requests sent for a photo (by account, request and dedup key) that left it where it was. */
  private readonly sendsLeftUnmoved = new Map<string, number>();

  constructor(private readonly run: RunPageOp, private readonly now: () => number = Date.now) {}

  /** Why the queue should wait before the next request, or null. */
  waitingReason(): string | null {
    return this.now() < this.restUntilMs ? this.restReason : null;
  }

  moveToTrash(account: string, targets: TrashTarget[]): Promise<TrashOutcome[]> {
    return this.change(account, targets, 'moveToTrash', true);
  }

  restore(account: string, targets: TrashTarget[]): Promise<TrashOutcome[]> {
    return this.change(account, targets, 'restoreFromTrash', false);
  }

  /**
   * Reads Google's trash until every key is found, or to its end. Throws when it can't be read; then the
   * queue rests a minute (unless a longer rest already applies): a trash that just failed to load, as
   * behind a VPN that blocks it, rarely loads two seconds later, and each try reads it from the start.
   */
  async inTrash(account: string, dedupKeys: DedupKey[]): Promise<Map<DedupKey, boolean>> {
    try {
      return await this.readTrash(account, dedupKeys);
    } catch (error) {
      if (!(error instanceof StopTrashQueue) && this.waitingReason() === null) this.rest(REST_AFTER_UNREADABLE_TRASH_MS, UNREADABLE_TRASH_WAIT);
      throw error;
    }
  }

  /**
   * Whether each of [targets] is in the library (archived photos included) now, read at its taken time; those whose
   * taken time isn't known (jobs saved before it was kept) are left out. Throws when the library can't be read, and
   * rests as [inTrash] does.
   */
  async inLibrary(account: string, targets: TrashTarget[]): Promise<Map<DedupKey, boolean>> {
    const dated = targets.flatMap((t) => (t.takenAtMs === null ? [] : [{ dedupKey: t.dedupKey, takenAtMs: t.takenAtMs }]));
    if (dated.length === 0) return new Map();
    try {
      return await this.readLibrary(account, dated);
    } catch (error) {
      if (!(error instanceof StopTrashQueue) && this.waitingReason() === null) this.rest(REST_AFTER_UNREADABLE_TRASH_MS, UNREADABLE_TRASH_WAIT);
      throw error;
    }
  }

  /**
   * Google's library listing is newest first, from a taken time on ("at or before" it): a photo is on the first page
   * read from its own taken time, unless a page's worth of photos were taken at that very millisecond. Each page read
   * covers the taken times from its last photo's (exclusive: more may follow) to where it started, so photos taken
   * close together are found with one read.
   */
  private async readLibrary(account: string, targets: { dedupKey: DedupKey; takenAtMs: number }[]): Promise<Map<DedupKey, boolean>> {
    const seen = new Set<DedupKey>();
    /** Taken times whose photos were all read: after [low], up to [high]. */
    const covered: { low: number; high: number }[] = [];
    for (const t of [...targets].sort((a, b) => b.takenAtMs - a.takenAtMs)) {
      if (seen.has(t.dedupKey) || covered.some((c) => c.low < t.takenAtMs && t.takenAtMs <= c.high)) continue;
      // A millisecond later, so the photo's own time is in whether Google reads "at or before" or "before".
      let high = t.takenAtMs + 1;
      let token: string | null = null;
      let pages = 0;
      do {
        const result = await this.call(account, 'listLibraryPage', token === null ? { takenAtOrBeforeMs: high } : { pageToken: token });
        if (!result.ok) {
          this.noteProblem(result.error, 'library');
          if (isIncompatible(result.error.kind)) throw new StopTrashQueue(INCOMPATIBLE_TEXT);
          throw new Error(`The library could not be read: ${result.error.message}`);
        }
        const page = result.data as { items: { dedupKey: DedupKey }[]; nextPageToken: string | null; lastItemTakenAtMs: number | null; accountFingerprint: string };
        if (page.accountFingerprint !== account) throw new Error('The library was read in a tab signed in to another account');
        for (const item of page.items) seen.add(item.dedupKey);
        token = page.nextPageToken;
        const low = token === null ? -Infinity : page.lastItemTakenAtMs ?? high;
        covered.push({ low, high });
        high = low;
      } while (!seen.has(t.dedupKey) && token !== null && high >= t.takenAtMs && ++pages < MAX_LIBRARY_PAGES_PER_PHOTO);
    }
    return new Map(targets.map((t) => [t.dedupKey, seen.has(t.dedupKey)]));
  }

  private async readTrash(account: string, dedupKeys: DedupKey[]): Promise<Map<DedupKey, boolean>> {
    const wanted = new Set(dedupKeys);
    const found = new Set<DedupKey>();
    let token: string | null = null;
    const seenTokens = new Set<string>();
    let pages = 0;
    do {
      if (++pages > MAX_TRASH_PAGES) throw new Error(`The trash is longer than ${MAX_TRASH_PAGES} pages; it can't be checked`);
      const result = await this.call(account, 'listTrashPage', token ? { pageToken: token } : {});
      if (!result.ok) {
        // Rests too while Google limits requests or no Photos tab is signed in, as after a trash request.
        this.noteProblem(result.error, 'list');
        if (isIncompatible(result.error.kind)) throw new StopTrashQueue(INCOMPATIBLE_TEXT);
        throw new Error(`The trash could not be read: ${result.error.message}`);
      }
      const page = result.data as { dedupKeys: DedupKey[]; nextPageToken: string | null; accountFingerprint: string };
      if (page.accountFingerprint !== account) throw new Error('The trash was read in a tab signed in to another account');
      for (const key of page.dedupKeys) if (wanted.has(key)) found.add(key);
      token = page.nextPageToken;
      if (token !== null && seenTokens.has(token)) {
        // A listing that repeats a page token would never end: Google's answer doesn't fit, so stop, changing nothing.
        this.noteProblem({ kind: 'PROTOCOL', message: 'Trash page repeated a page token' }, 'list');
        throw new StopTrashQueue(INCOMPATIBLE_TEXT);
      }
      if (token !== null) seenTokens.add(token);
    } while (token !== null && found.size < wanted.size);
    return new Map(dedupKeys.map((k) => [k, found.has(k)]));
  }

  private async change(account: string, targets: TrashTarget[], op: 'moveToTrash' | 'restoreFromTrash', wantInTrash: boolean): Promise<TrashOutcome[]> {
    const outcomes: TrashOutcome[] = [];
    for (let i = 0; i < targets.length; i += MAX_TRASH_BATCH) {
      const chunk = targets.slice(i, i + MAX_TRASH_BATCH);
      const keys = chunk.map((t) => t.dedupKey);
      // A request held back while resting counts as failed for a passing reason: tried again later.
      const heldBack = this.waitingReason() !== null;
      const answer: OpResult = heldBack
        ? { ok: false, error: { kind: 'TRANSIENT', message: 'Waiting before trying again' } }
        : await this.call(account, op, { account, dedupKeys: keys });
      const problem = answer.ok ? null : answer.error;
      if (problem) this.noteProblem(problem, op);
      if (problem && isIncompatible(problem.kind)) throw new StopTrashQueue(INCOMPATIBLE_TEXT);

      let where: Map<DedupKey, boolean>;
      try {
        where = await this.inTrash(account, keys);
      } catch (error) {
        if (error instanceof StopTrashQueue) throw error;
        console.warn('Photo Cleaner: could not check the trash after a trash request', error);
        // Where the photos are is unknown, so this send is not counted against them.
        outcomes.push(...keys.map((dedupKey) => ({ dedupKey, succeeded: false, uncertain: true, error: "Couldn't check Google Photos' trash afterwards" })));
        continue;
      }
      // Out of the trash is no proof of a restore, nor of anything after a trash request Google accepted: the
      // library says whether the photo is there, or deleted for good (the trash was emptied).
      const toFind = chunk.filter((t) => !where.get(t.dedupKey) && (!wantInTrash || (problem === null && !heldBack)));
      let library = new Map<DedupKey, boolean>();
      let unchecked = new Set<DedupKey>();
      try {
        library = await this.inLibrary(account, toFind);
      } catch (error) {
        if (error instanceof StopTrashQueue) throw error;
        console.warn('Photo Cleaner: could not check the library after a trash request', error);
        unchecked = new Set(toFind.map((t) => t.dedupKey));
        // Where those photos are is unknown, so this send is not counted against them; the others are judged below.
        outcomes.push(...[...unchecked].map((dedupKey) => ({ dedupKey, succeeded: false, uncertain: true, error: "Couldn't check Google Photos' library afterwards" })));
      }
      for (const dedupKey of keys.filter((k) => !unchecked.has(k))) {
        const tally = `${account} ${op} ${dedupKey}`; // dedup keys hold no spaces (trashOps.ts)
        if (library.get(dedupKey) === false) {
          this.sendsLeftUnmoved.delete(tally);
          outcomes.push({ dedupKey, succeeded: false, gone: true, error: DELETED_FOR_GOOD_TEXT });
          continue;
        }
        // Back in the library, or a photo whose taken time isn't known (saved before it was kept): out of the trash.
        if (where.get(dedupKey) === wantInTrash) {
          this.sendsLeftUnmoved.delete(tally);
          outcomes.push({ dedupKey, succeeded: true, error: null });
          continue;
        }
        const counted = !heldBack && problem !== null && RETRIED_AT_ONCE.has(problem.kind);
        const sends = (this.sendsLeftUnmoved.get(tally) ?? 0) + (counted ? 1 : 0);
        this.sendsLeftUnmoved.set(tally, sends);
        const outcome = this.failure(dedupKey, problem, wantInTrash, sends);
        if (!outcome.uncertain) this.sendsLeftUnmoved.delete(tally);
        outcomes.push(outcome);
      }
    }
    return outcomes;
  }

  /**
   * A photo the request left where it was, after [sends] counted such requests: for a passing reason,
   * tried again later until MAX_SENDS_PER_PHOTO; otherwise, or after that, failed, saying why. (A
   * changed answer from Google never gets here: it stops the queue first.)
   */
  private failure(dedupKey: DedupKey, problem: OpError | null, wantInTrash: boolean, sends: number): TrashOutcome {
    const where = wantInTrash ? "the photo is not in Google Photos' trash" : "the photo is still in Google Photos' trash";
    if (problem === null) return { dedupKey, succeeded: false, error: `Google Photos accepted the request, but ${where}` };
    if (!PASSING.has(problem.kind)) return { dedupKey, succeeded: false, error: `${problem.message}; ${where}` };
    if (sends < MAX_SENDS_PER_PHOTO) return { dedupKey, succeeded: false, uncertain: true, error: problem.message };
    return { dedupKey, succeeded: false, error: `Tried ${sends} times, but ${where} (last problem: ${problem.message})` };
  }

  private noteProblem(problem: OpError, request: Parameters<typeof trashWhere>[0]): void {
    if (isIncompatible(problem.kind)) logGoogleProblem(trashWhere(request), problem);
    if (problem.kind === 'RATE_LIMIT') this.rest(REST_AFTER_RATE_LIMIT_MS, 'Waiting: Google is limiting requests; trying again in a minute.');
    if (isNoSiteAccess(problem)) this.rest(REST_WITHOUT_PHOTOS_MS, NO_SITE_ACCESS_TRASH_TEXT);
    else if (problem.kind === 'NO_PHOTOS_TAB' || problem.kind === 'SESSION') this.rest(REST_WITHOUT_PHOTOS_MS, 'Waiting: open Google Photos, signed in to this account.');
  }

  private rest(ms: number, reason: string): void {
    this.restUntilMs = this.now() + ms;
    this.restReason = reason;
  }

  /** One operation; a message that never came back counts as a passing failure. */
  private async call(account: string, op: PageOp, params: Record<string, unknown>): Promise<OpResult> {
    try {
      return (await this.run(account, op, params)) ?? { ok: false, error: { kind: 'TRANSIENT', message: 'No answer from the extension' } };
    } catch (error) {
      console.warn('Photo Cleaner: a trash request was cut off inside the browser', error);
      return { ok: false, error: { kind: 'TRANSIENT', message: 'The request was cut off inside the browser' } };
    }
  }
}
