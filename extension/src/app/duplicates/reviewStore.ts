// Where review decisions and the trash queue are saved, per Google account. Recording an approval saves the selection and queues
// one trash job per photo in the same transaction; undoing is one transaction too.

import { CHANGES_CHANNEL } from '../shared/constants';
import { decisionSource, emitUsage } from '../shared/usageClient';
import { committed, openDatabase, request, STORES } from '../shared/db';
import type { ProtectionChoices } from '../shared/preferences';
import type { ActiveDecision, DecisionKind } from './rules';
import type { DedupKey, MediaKey } from '../../shared/ids';

export type TrashJobState =
  /** Waiting to be sent. */
  | 'QUEUED'
  /** Sent; no result recorded yet. If the page closes now the outcome is uncertain. */
  | 'SENDING'
  /** Interrupted while SENDING; must be reconciled with the trash before any retry. */
  | 'UNCERTAIN'
  /** Confirmed in the trash. */
  | 'COMPLETED'
  /** The trash request failed; see the error. */
  | 'FAILED'
  /** No longer eligible when checked again; never sent. */
  | 'BLOCKED'
  /** Undone before it was sent. */
  | 'CANCELLED'
  /** Undone after it was trashed: waiting to be restored. */
  | 'RESTORE_REQUESTED'
  /** Confirmed restored from the trash: back in the library. */
  | 'RESTORED'
  /**
   * Undone, but in neither the library nor the trash: deleted for good when the user emptied Google Photos' trash, so it
   * can't be restored. Final. (A trashing whose photo is found gone is COMPLETED: that is what it was for.) Added in
   * 0.6.18.1 without a database upgrade: no index reads the state, and older records never hold it.
   */
  | 'DELETED_FOR_GOOD';

/** A photo approved for the trash: [takenAtMs] finds it in the library after a restore (googleTrash.ts). */
export interface DecisionItem {
  mediaKey: MediaKey;
  dedupKey: DedupKey;
  takenAtMs: number;
}

export interface StoredDecision extends ActiveDecision {
  account: string;
  undoneAtMs: number | null;
}

export interface TrashJob {
  id: number;
  account: string;
  decisionId: number;
  mediaKey: MediaKey;
  dedupKey: DedupKey;
  /** When the photo was taken; absent in jobs saved before it was kept (0.6.18.1), whose restores can't be checked in the library. */
  takenAtMs?: number;
  state: TrashJobState;
  attempts: number;
  lastError: string | null;
  /** Set when Google answered incompatibly; while present, no work for this account is attempted. */
  stoppedReason?: string | null;
  updatedAtMs: number;
}

const TRASH_WORK_STATES: ReadonlySet<TrashJobState> = new Set(['QUEUED', 'SENDING', 'UNCERTAIN', 'RESTORE_REQUESTED']);

type NewRecord<T> = Omit<T, 'id'>;

/** How many duplicate groups wait for a decision (skipped ones included), worked out at [atMs] with [protection]. */
export interface ReviewSummary {
  account: string;
  groupsToReview: number;
  atMs: number;
  protection: ProtectionChoices;
}

/** A duplicate group whose photos were approved for the trash, not undone: what restoring it brings back. */
export interface TrashedGroup {
  decisionId: number;
  /** Its newest trashed photo's time; null for groups trashed before that was kept (0.6.18.1). */
  takenAtMs: number | null;
  /** How many photos went, or are about to; not those that were refused or failed. */
  photos: number;
  atMs: number;
}

const TRASHED_STATES: ReadonlySet<TrashJobState> = new Set(['QUEUED', 'SENDING', 'UNCERTAIN', 'COMPLETED']);

export class IndexedDbReviewStore {
  private db: Promise<IDBDatabase> | null = null;
  private changes: BroadcastChannel | null = null;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private database(): Promise<IDBDatabase> {
    // Opened again on the next call after a failed open (an upgrade blocked by an older page) or
    // after the connection closed (a newer version took over, or the data was erased).
    this.db ??= openDatabase(this.factory, () => (this.db = null)).catch((error: unknown) => {
      this.db = null;
      throw error;
    });
    return this.db;
  }

  private async tx(stores: string[], mode: IDBTransactionMode): Promise<IDBTransaction> {
    return (await this.database()).transaction(stores, mode);
  }

  private announce(account: string): void {
    this.changes ??= new BroadcastChannel(CHANGES_CHANNEL);
    this.changes.postMessage({ kind: 'review-changed', account });
  }

  /** How many duplicate groups [account] has waiting, as last worked out; null before the first time. */
  async summary(account: string): Promise<ReviewSummary | null> {
    const tx = await this.tx([STORES.reviewSummaries], 'readonly');
    return (await request(tx.objectStore(STORES.reviewSummaries).get(account) as IDBRequest<ReviewSummary | undefined>)) ?? null;
  }

  async saveSummary(summary: ReviewSummary): Promise<void> {
    const tx = await this.tx([STORES.reviewSummaries], 'readwrite');
    tx.objectStore(STORES.reviewSummaries).put(summary);
    await committed(tx);
    this.announce(summary.account);
  }

  /**
   * Records a decision on [members] (every photo shown, which must include the [items]); for
   * APPROVED, also queues one trash job per item. Returns the decision id.
   */
  async recordDecision(account: string, groupId: string, kind: DecisionKind, items: DecisionItem[], members: MediaKey[], atMs: number): Promise<number> {
    if (kind !== 'APPROVED' && items.length > 0) throw new Error('Only approvals carry a selection');
    if (kind === 'APPROVED' && items.length === 0) throw new Error('An approval needs at least one selected photo');
    const shown = new Set(members);
    if (!items.every((i) => shown.has(i.mediaKey))) throw new Error("The selected photos must be among the decision's photos");
    const tx = await this.tx([STORES.decisions, STORES.trashJobs], 'readwrite');
    // The decision keeps what the shared rules read; the taken time goes with the jobs.
    const selection = items.map(({ mediaKey, dedupKey }) => ({ mediaKey, dedupKey }));
    const decision: NewRecord<StoredDecision> = { account, groupId, kind, items: selection, members, createdAtMs: atMs, undoneAtMs: null };
    const id = (await request(tx.objectStore(STORES.decisions).add(decision))) as number;
    for (const item of items) {
      const job: NewRecord<TrashJob> = { account, decisionId: id, mediaKey: item.mediaKey, dedupKey: item.dedupKey, takenAtMs: item.takenAtMs, state: 'QUEUED', attempts: 0, lastError: null, updatedAtMs: atMs };
      tx.objectStore(STORES.trashJobs).add(job);
    }
    await committed(tx);
    this.announce(account);
    if (kind === 'APPROVED') emitUsage({ name: 'trash_approved', params: { source: decisionSource(groupId) } }, `decision:${id}:approved`);
    return id;
  }

  /** Decisions not undone, newest first. */
  async activeDecisions(account: string): Promise<StoredDecision[]> {
    const tx = await this.tx([STORES.decisions], 'readonly');
    const all = await request(tx.objectStore(STORES.decisions).index('account').getAll(account) as IDBRequest<StoredDecision[]>);
    return all.filter((d) => d.undoneAtMs === null).sort((a, b) => b.id - a.id);
  }

  /**
   * Undoes the newest active decision: queued jobs are cancelled, trashed ones are marked for
   * restoring. Returns the decision as it was, or null when there is nothing to undo.
   */
  async undoLast(account: string, atMs: number): Promise<StoredDecision | null> {
    return (await this.undo(account, atMs, (active) => active.sort((a, b) => b.id - a.id).slice(0, 1)))[0] ?? null;
  }

  /**
   * Undoes decision [decisionId], whichever it is (a batch's Undo or Restore in the Categories tab): as [undoLast]
   * does the newest. Null when it is no longer active (undone already) or isn't [account]'s.
   */
  async undoDecision(account: string, decisionId: number, atMs: number): Promise<StoredDecision | null> {
    return (await this.undoDecisions(account, [decisionId], atMs))[0] ?? null;
  }

  /** Undoes all of [decisionIds] or, if anything fails, none (a month's Restore in Duplicates). Returns those that were still active. */
  async undoDecisions(account: string, decisionIds: readonly number[], atMs: number): Promise<StoredDecision[]> {
    const ids = new Set(decisionIds);
    return this.undo(account, atMs, (active) => active.filter((d) => ids.has(d.id)));
  }

  /** Every group of [account] trashed from Duplicates and not undone. */
  async trashedGroups(account: string): Promise<TrashedGroup[]> {
    const tx = await this.tx([STORES.decisions, STORES.trashJobs], 'readonly');
    const [decisions, jobs] = await Promise.all([
      request(tx.objectStore(STORES.decisions).index('account').getAll(account) as IDBRequest<StoredDecision[]>),
      request(tx.objectStore(STORES.trashJobs).index('account').getAll(account) as IDBRequest<TrashJob[]>),
    ]);
    const byDecision = new Map<number, TrashJob[]>();
    for (const job of jobs) if (TRASHED_STATES.has(job.state)) byDecision.set(job.decisionId, [...(byDecision.get(job.decisionId) ?? []), job]);
    return decisions.filter((d) => d.undoneAtMs === null && decisionSource(d.groupId) === 'duplicates' && byDecision.has(d.id)).map((d) => {
      const trashed = byDecision.get(d.id)!;
      const times = trashed.flatMap((j) => j.takenAtMs ?? []);
      return { decisionId: d.id, takenAtMs: times.length > 0 ? Math.max(...times) : null, photos: trashed.length, atMs: d.createdAtMs };
    });
  }

  /** Every decision of [account] whose group id starts with [prefix], undone ones too, newest first, with its jobs' states counted. */
  async batches(account: string, prefix: string): Promise<{ decision: StoredDecision; states: Partial<Record<TrashJobState, number>> }[]> {
    const tx = await this.tx([STORES.decisions, STORES.trashJobs], 'readonly');
    const decisions = (await request(tx.objectStore(STORES.decisions).index('account').getAll(account) as IDBRequest<StoredDecision[]>))
      .filter((d) => d.groupId.startsWith(prefix))
      .sort((a, b) => b.id - a.id);
    const jobs = tx.objectStore(STORES.trashJobs).index('decisionId');
    return Promise.all(decisions.map(async (decision) => {
      const states: Partial<Record<TrashJobState, number>> = {};
      for (const job of await request(jobs.getAll(decision.id) as IDBRequest<TrashJob[]>)) states[job.state] = (states[job.state] ?? 0) + 1;
      return { decision, states };
    }));
  }

  private async undo(account: string, atMs: number, pick: (active: StoredDecision[]) => StoredDecision[]): Promise<StoredDecision[]> {
    const tx = await this.tx([STORES.decisions, STORES.trashJobs], 'readwrite');
    const decisions = tx.objectStore(STORES.decisions);
    const all = await request(decisions.index('account').getAll(account) as IDBRequest<StoredDecision[]>);
    const picked = pick(all.filter((d) => d.undoneAtMs === null));
    if (picked.length === 0) return [];
    const jobs = tx.objectStore(STORES.trashJobs);
    const cancelled: StoredDecision[] = [];
    for (const decision of picked) {
      decisions.put({ ...decision, undoneAtMs: atMs });
      let anyCancelled = false;
      for (const job of await request(jobs.index('decisionId').getAll(decision.id) as IDBRequest<TrashJob[]>)) {
        const to: TrashJobState | null =
          job.state === 'QUEUED' || job.state === 'FAILED' || job.state === 'BLOCKED' ? 'CANCELLED' : job.state === 'COMPLETED' ? 'RESTORE_REQUESTED' : null;
        if (to) jobs.put({ ...job, state: to, updatedAtMs: atMs });
        if (to === 'CANCELLED') anyCancelled = true;
      }
      if (anyCancelled) cancelled.push(decision);
    }
    await committed(tx);
    this.announce(account);
    // One press, one undo, however many groups it brings back.
    emitUsage({ name: 'undo_used', params: { source: decisionSource(picked[0]!.groupId) } });
    for (const d of cancelled) emitUsage({ name: 'trash_result', params: { source: decisionSource(d.groupId), result: 'cancelled' } }, `decision:${d.id}:CANCELLED`);
    return picked;
  }

  /** The oldest jobs in [states], at most [limit]. */
  async jobs(account: string, states: TrashJobState[], limit = Number.MAX_SAFE_INTEGER): Promise<TrashJob[]> {
    const tx = await this.tx([STORES.trashJobs], 'readonly');
    const all = await request(tx.objectStore(STORES.trashJobs).index('account').getAll(account) as IDBRequest<TrashJob[]>);
    return all.filter((j) => states.includes(j.state)).sort((a, b) => a.id - b.id).slice(0, limit);
  }

  /** Moves a job to [to] only if it is still in [from]; returns whether it moved. Sending counts an attempt. */
  async transition(jobId: number, from: TrashJobState, to: TrashJobState, error: string | null, atMs: number): Promise<boolean> {
    const tx = await this.tx([STORES.trashJobs, STORES.decisions], 'readwrite');
    const jobs = tx.objectStore(STORES.trashJobs);
    const job = (await request(jobs.get(jobId) as IDBRequest<TrashJob | undefined>)) ?? null;
    if (job === null || job.state !== from) return false;
    const decision = await request(tx.objectStore(STORES.decisions).get(job.decisionId) as IDBRequest<StoredDecision | undefined>);
    jobs.put({ ...job, state: to, lastError: error, updatedAtMs: atMs, attempts: job.attempts + (to === 'SENDING' ? 1 : 0) });
    await committed(tx);
    this.announce(job.account);
    const results: Partial<Record<TrashJobState, 'confirmed' | 'failed' | 'uncertain' | 'blocked' | 'cancelled' | 'restored' | 'deleted_for_good'>> = {
      COMPLETED: 'confirmed', FAILED: 'failed', UNCERTAIN: 'uncertain', BLOCKED: 'blocked', CANCELLED: 'cancelled', RESTORED: 'restored', DELETED_FOR_GOOD: 'deleted_for_good',
    };
    const result = results[to];
    if (decision && result && to !== from) emitUsage({ name: 'trash_result', params: { source: decisionSource(decision.groupId), result } }, `decision:${job.decisionId}:${to}`);
    return true;
  }

  async jobCounts(account: string): Promise<Partial<Record<TrashJobState, number>>> {
    const counts: Partial<Record<TrashJobState, number>> = {};
    for (const job of await this.jobs(account, ALL_STATES)) counts[job.state] = (counts[job.state] ?? 0) + 1;
    return counts;
  }

  /** Why an account's pending writes are stopped after an incompatible Google answer. */
  async stoppedTrashReason(account: string): Promise<string | null> {
    const active = await this.jobs(account, [...TRASH_WORK_STATES]);
    return active.find((job) => job.stoppedReason)?.stoppedReason ?? null;
  }

  /** Atomically stops every pending write for an account without losing each job's recovery state. */
  async stopTrashWork(account: string, error: string, atMs: number): Promise<void> {
    const tx = await this.tx([STORES.trashJobs, STORES.decisions], 'readwrite');
    const jobs = tx.objectStore(STORES.trashJobs);
    const affected = (await request(jobs.index('account').getAll(account) as IDBRequest<TrashJob[]>))
      .filter((job) => TRASH_WORK_STATES.has(job.state));
    const decisions = await request(tx.objectStore(STORES.decisions).index('account').getAll(account) as IDBRequest<StoredDecision[]>);
    for (const job of affected) jobs.put({ ...job, lastError: error, stoppedReason: error, updatedAtMs: atMs });
    await committed(tx);
    if (affected.length === 0) return;
    this.announce(account);
    const byId = new Map(decisions.map((decision) => [decision.id, decision]));
    for (const job of affected) {
      const decision = byId.get(job.decisionId);
      if (decision) emitUsage({ name: 'trash_result', params: { source: decisionSource(decision.groupId), result: 'failed' } }, `decision:${job.decisionId}:STOPPED`);
    }
  }

  /** Accounts with trash or restore work that the background page still needs to carry out. */
  async trashWorkAccounts(): Promise<string[]> {
    const tx = await this.tx([STORES.trashJobs], 'readonly');
    const all = await request(tx.objectStore(STORES.trashJobs).getAll() as IDBRequest<TrashJob[]>);
    const stopped = new Set(all.filter((job) => TRASH_WORK_STATES.has(job.state) && job.stoppedReason).map((job) => job.account));
    return [...new Set(all.filter((job) => TRASH_WORK_STATES.has(job.state) && !stopped.has(job.account)).map((job) => job.account))].sort();
  }
}

export const ALL_STATES: TrashJobState[] = ['QUEUED', 'SENDING', 'UNCERTAIN', 'COMPLETED', 'FAILED', 'BLOCKED', 'CANCELLED', 'RESTORE_REQUESTED', 'RESTORED', 'DELETED_FOR_GOOD'];
