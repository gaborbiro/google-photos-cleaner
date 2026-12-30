// The status bar: a strip along the bottom of the review tab that says what Photo Cleaner is working on, from any tab
// (the user, 2026-12-28). It only says; it has no buttons and is not clicked. It is there while something is going on and
// slides away when nothing is.
//
// - The trash queue has a line of its own, there while photos are queued (or being restored), gone once they went through.
// - The other work rotates in a second line: reading the library, getting the AI ready, analysing (and how far back it has
//   got), sorting Clutter (only when nobody asked for it by opening the tab, which shows its own progress) and, after a
//   sorting, what it found (once the Clutter tab exists). At most [MAX_JOBS], each shown [DWELL_MS]; a hover holds the line; new work joins at the end and
//   the order never shuffles. The find is said once, then rotates out.
// - Not here: a paused scan (the Scan tab says so, with the button), Duplicates being rebuilt, faces and Search (part of the
//   analysis, or on request only), and problems, which stay banners with their buttons.
//
// This is the model: the wording and the rotation. The bar only draws what it says (ui/StatusBar.tsx).

import type { ClutterWork } from '../categories/categoriesModel';
import { MILESTONE_MIN_PHOTOS } from '../categories/milestones';
import type { TrashQueueStatus } from '../duplicates/trash';
import { count, n } from './format';
import { notResponding, type AnalysisJob, type ScanJob } from './job';

export const DWELL_MS = 4_000;
export const MAX_JOBS = 3;

/** "March 2024". */
export function monthYear(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

export interface StatusInputs {
  /** undefined while the jobs load; null for a library never scanned. */
  scan: ScanJob | null | undefined;
  analysis: AnalysisJob | null | undefined;
  nowMs: number;
  /** The trash queue as saved; null until it is read. */
  queue: TrashQueueStatus | null;
  clutter: ClutterWork;
  /** The Clutter tab is there (it appears with its first big category). A find is said only then: before, the tab's own banner announces it. */
  clutterTabShown: boolean;
}

interface Entry {
  id: 'reading' | 'ai' | 'analysing' | 'sorting' | 'found';
  text: string;
}

/** The work that is going on now, in the order a library goes through it. The find is added by the bar. */
export function workEntries({ scan, analysis, nowMs, clutter }: StatusInputs): Entry[] {
  const entries: Entry[] = [];
  if (scan?.status === 'running' && !notResponding(scan, nowMs)) {
    const reached = scan.progress.libraryReachedMs;
    entries.push({ id: 'reading', text: reached === null ? 'Reading your library' : `Reading your library · back to ${monthYear(reached)}` });
  }
  if (analysis?.status === 'running' && !notResponding(analysis, nowMs)) {
    const { stage, analysedBackToMs, newPhotos } = analysis.progress;
    if (stage === 'model' || stage === 'speed-check') entries.push({ id: 'ai', text: 'Getting the AI ready' });
    // A short run (a few new photos found by the automatic check) is over before it is worth a line.
    else if (newPhotos !== null && newPhotos < MILESTONE_MIN_PHOTOS) { /* nothing to say */ } else entries.push({ id: 'analysing', text: analysedBackToMs == null ? 'Analysing your photos' : `Analysing your photos · back to ${monthYear(analysedBackToMs)}` });
  }
  if (clutter.sorting !== null) entries.push({ id: 'sorting', text: clutter.sorting === 'first' ? 'Sorting your photos into Clutter' : 'Sorting new photos into Clutter' });
  return entries;
}

function foundText(found: NonNullable<ClutterWork['found']>): string {
  return found.first ? `Found ${count(found.photos, 'clutter photo', 'clutter photos')}` : `Found ${count(found.photos, 'new clutter photo', 'new clutter photos')}`;
}

export interface StatusBarView {
  /** Whether the bar is out. When false the texts below are the last said, for the bar to slide away with. */
  visible: boolean;
  /** The trash queue's line; null when there is none. */
  trash: string | null;
  /**
   * The bar under the trash line, to show how long the wait is: `percent` fills it while photos are moved ("120 of 400"), null
   * moves it back and forth while the queue waits on a scan (which has no total to count to). Null: no bar (no trash line, or
   * trashing is paused: nothing moves).
   */
  trashBar: { percent: number | null } | null;
  /** The rotating line, and which job it is (it fades when this changes); null when there is none. */
  line: string | null;
  lineKey: string | null;
  /** The line is a result (what Clutter found), not work in progress: no spinner, a soft glow to catch the eye instead. */
  result: boolean;
  /** Dots under a rotation of more than one job: how many, and which one shows. Null for a single job. */
  dots: { count: number; active: number } | null;
}

const HIDDEN: StatusBarView = { visible: false, trash: null, trashBar: null, line: null, lineKey: null, result: false, dots: null };

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export class StatusBar {
  private view: StatusBarView = HIDDEN;
  private readonly listeners = new Set<() => void>();
  private inputs: StatusInputs | null = null;
  /** The ids showing, in the order they joined; a job that is gone leaves it, a new one joins at the end. */
  private order: Entry['id'][] = [];
  private texts = new Map<Entry['id'], string>();
  private currentId: Entry['id'] | null = null;
  private hovered = false;
  private handle: unknown = null;
  /** The find waiting to be said, and the last one said (each find is said once). */
  private pendingFound: NonNullable<ClutterWork['found']> | null = null;
  private saidFound: ClutterWork['found'] = null;
  /** The photos queued for the trash when the queue last started, and the ones in the trash by then: "120 of 400". */
  private queueTotal = 0;
  private queueBaseline = 0;

  constructor(private readonly timers: Timers) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): StatusBarView => this.view;

  /** The jobs, the trash queue or Clutter's work changed. */
  update(inputs: StatusInputs): void {
    this.inputs = inputs;
    const found = inputs.clutter.found;
    if (found !== this.saidFound && found !== this.pendingFound) {
      // A find before the Clutter tab exists is not said, now or later: the sum of small categories is not what the tab waits for.
      if (inputs.clutterTabShown) this.pendingFound = found;
      else this.saidFound = found;
    }
    this.refresh();
  }

  /** The pointer is over the bar: the line is held. */
  hover(over: boolean): void {
    if (this.hovered === over) return;
    this.hovered = over;
    this.schedule();
  }

  /** The page goes away or the account changes: no timer is left running. */
  dispose(): void {
    if (this.handle !== null) this.timers.clear(this.handle);
    this.handle = null;
    this.listeners.clear();
  }

  private refresh(): void {
    const inputs = this.inputs;
    if (inputs === null) return;
    const entries = workEntries(inputs);
    if (this.pendingFound !== null) entries.push({ id: 'found', text: foundText(this.pendingFound) });
    const previousIndex = this.currentId === null ? 0 : Math.max(0, this.order.indexOf(this.currentId));
    this.order = [...this.order.filter((id) => entries.some((e) => e.id === id)), ...entries.map((e) => e.id).filter((id) => !this.order.includes(id))];
    this.texts = new Map(entries.map((e) => [e.id, e.text]));
    const showing = this.order.slice(0, MAX_JOBS);
    if (this.currentId === null || !showing.includes(this.currentId)) this.currentId = showing[Math.min(previousIndex, showing.length - 1)] ?? null;
    this.publish();
    this.schedule();
  }

  private showing(): Entry['id'][] {
    return this.order.slice(0, MAX_JOBS);
  }

  private publish(): void {
    const inputs = this.inputs;
    const queued = inputs === null ? null : this.trashLine(inputs);
    const trash = queued?.text ?? null;
    const showing = this.showing();
    const line = this.currentId === null ? null : this.texts.get(this.currentId) ?? null;
    if (trash === null && line === null) {
      // Nothing to say: the bar slides away with what it said last.
      this.view = this.view.visible ? { ...this.view, visible: false } : this.view;
    } else {
      this.view = {
        visible: true,
        trash,
        trashBar: queued?.bar ?? null,
        line,
        lineKey: this.currentId,
        result: this.currentId === 'found',
        dots: showing.length > 1 && this.currentId !== null ? { count: showing.length, active: showing.indexOf(this.currentId) } : null,
      };
    }
    for (const l of this.listeners) l();
  }

  /** The next job's turn, or the end of the find's. Nothing runs while the pointer holds the line, or with one job that isn't a find. */
  private schedule(): void {
    if (this.handle !== null) this.timers.clear(this.handle);
    this.handle = null;
    if (this.hovered || this.currentId === null) return;
    if (this.showing().length < 2 && this.currentId !== 'found') return;
    this.handle = this.timers.set(() => {
      this.handle = null;
      this.tick();
    }, DWELL_MS);
  }

  private tick(): void {
    if (this.currentId === 'found') {
      this.saidFound = this.pendingFound;
      this.pendingFound = null;
      this.refresh();
      return;
    }
    const showing = this.showing();
    if (this.currentId !== null && showing.length > 1) {
      this.currentId = showing[(showing.indexOf(this.currentId) + 1) % showing.length];
      this.publish();
    }
    this.schedule();
  }

  /** The trash queue's line: moving, or why it waits. Null when nothing is queued. */
  private trashLine({ queue, scan }: StatusInputs): { text: string; bar: StatusBarView['trashBar'] } | null {
    if (queue === null) return null;
    const c = (state: keyof TrashQueueStatus['counts']) => queue.counts[state] ?? 0;
    const waiting = c('QUEUED') + c('SENDING') + c('UNCERTAIN');
    if (waiting === 0) {
      this.queueTotal = 0;
      const restoring = c('RESTORE_REQUESTED');
      return restoring > 0 ? { text: `Restoring ${count(restoring, 'photo', 'photos')} from the trash`, bar: { percent: null } } : null;
    }
    if (this.queueTotal === 0) this.queueBaseline = c('COMPLETED');
    const done = Math.max(0, c('COMPLETED') - this.queueBaseline);
    this.queueTotal = Math.max(this.queueTotal, done + waiting);
    const photos = count(this.queueTotal, 'photo', 'photos');
    if (queue.paused) return { text: `Trashing is paused for now · ${photos} waiting`, bar: null };
    if (queue.checkingFirst) return { text: `Checking for new photos, then moving ${photos} to the trash`, bar: { percent: null } };
    if (queue.waitingReason !== null) return { text: scan?.status === 'running' ? `Waiting for the scan to finish, then moving ${photos} to the trash` : `Waiting to move ${photos} to the trash`, bar: { percent: null } };
    return { text: done === 0 ? `Moving ${photos} to the trash` : `Moving ${n(done)} of ${count(this.queueTotal, 'photo', 'photos')} to the trash`, bar: { percent: Math.floor((100 * done) / this.queueTotal) } };
  }
}
