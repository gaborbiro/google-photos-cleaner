import { describe, expect, it } from 'vitest';
import { NO_ANALYSIS } from '../../src/app/ai/analysis';
import type { ClutterWork } from '../../src/app/categories/categoriesModel';
import type { TrashQueueStatus } from '../../src/app/duplicates/trash';
import { endJob, markAlive, NO_PROGRESS, pauseJob, reportProgress, startAnalysisJob, startScanJob } from '../../src/app/shared/job';
import { DWELL_MS, MAX_JOBS, monthYear, StatusBar, workEntries, type StatusInputs, type Timers } from '../../src/app/shared/statusBar';

const NOW = new Date(2026, 11, 28, 12).getTime();
const NO_CLUTTER: ClutterWork = { sorting: null, found: null };

/** Timers that run only when the test says how much time passed. */
class FakeTimers implements Timers {
  private timeouts: { at: number; fn: () => void; id: number }[] = [];
  private now = 0;
  private next = 1;
  set(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timeouts.push({ at: this.now + ms, fn, id });
    return id;
  }
  clear(handle: unknown): void {
    this.timeouts = this.timeouts.filter((t) => t.id !== handle);
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = this.timeouts.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timeouts = this.timeouts.filter((t) => t !== due);
      this.now = due.at;
      due.fn();
    }
    this.now = end;
  }
  pending(): number {
    return this.timeouts.length;
  }
}

const reading = (reachedMs: number | null = null) =>
  markAlive(reportProgress(startScanJob('acc', 0), { ...NO_PROGRESS, phase: 'LIBRARY', libraryEntries: 900, libraryReachedMs: reachedMs }, NOW - 1_000), NOW);
const analysing = (progress: Partial<typeof NO_ANALYSIS> = {}) =>
  markAlive(reportProgress(startAnalysisJob('acc', 0, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 5_000, analysed: 1_200, ...progress }, NOW - 1_000), NOW);
const queue = (counts: TrashQueueStatus['counts'], rest: Partial<TrashQueueStatus> = {}): TrashQueueStatus => ({ counts, waitingReason: null, paused: false, checkingFirst: false, ...rest });
const inputs = (given: Partial<StatusInputs> = {}): StatusInputs => ({ scan: undefined, analysis: undefined, nowMs: NOW, queue: null, clutter: NO_CLUTTER, clutterTabShown: true, ...given });

function bar() {
  const timers = new FakeTimers();
  const model = new StatusBar(timers);
  return { timers, model, view: () => model.getView() };
}

describe('what the status bar says of the work', () => {
  it('says nothing when nothing runs', () => {
    expect(workEntries(inputs({ scan: endJob(reading(), 'completed', null, NOW), analysis: endJob(analysing(), 'completed', null, NOW) }))).toEqual([]);
  });

  it('says how far back the library has been read, with the month and year', () => {
    expect(workEntries(inputs({ scan: reading(new Date(2023, 5, 14).getTime()) }))).toEqual([{ id: 'reading', text: 'Reading your library · back to June 2023' }]);
    expect(workEntries(inputs({ scan: reading() }))).toEqual([{ id: 'reading', text: 'Reading your library' }]);
  });

  it('says how far back the analysis has got, once it has analysed a photo', () => {
    expect(workEntries(inputs({ analysis: analysing({ analysedBackToMs: new Date(2024, 2, 9).getTime() }) }))).toEqual([{ id: 'analysing', text: 'Analysing your photos · back to March 2024' }]);
    expect(workEntries(inputs({ analysis: analysing({ analysedBackToMs: null }) }))).toEqual([{ id: 'analysing', text: 'Analysing your photos' }]);
    // A job saved before the date existed has no such field.
    expect(workEntries(inputs({ analysis: analysing() }))[0].text).toBe('Analysing your photos');
  });

  it('says nothing of a short run (a few new photos found by the automatic check), whatever its dates', () => {
    expect(workEntries(inputs({ analysis: analysing({ newPhotos: 12, analysedBackToMs: new Date(1979, 11, 1).getTime() }) }))).toEqual([]);
    expect(workEntries(inputs({ analysis: analysing({ newPhotos: 999 }) }))).toEqual([]);
    expect(workEntries(inputs({ analysis: analysing({ newPhotos: 1_000 }) }))[0]!.id).toBe('analysing');
    // Not yet known (the model is loading, or a job saved before it was counted): said.
    expect(workEntries(inputs({ analysis: analysing({ newPhotos: null }) }))[0]!.id).toBe('analysing');
  });

  it('says the AI is getting ready while its model loads or the speed is checked', () => {
    expect(workEntries(inputs({ analysis: analysing({ stage: 'model' }) }))).toEqual([{ id: 'ai', text: 'Getting the AI ready' }]);
    expect(workEntries(inputs({ analysis: analysing({ stage: 'speed-check' }) }))).toEqual([{ id: 'ai', text: 'Getting the AI ready' }]);
  });

  it('says nothing of a paused analysis or scan: the Scan tab says so, with its button', () => {
    expect(workEntries(inputs({ scan: pauseJob(reading(), NOW), analysis: pauseJob(analysing(), NOW) }))).toEqual([]);
  });

  it('says nothing of a job whose page stopped answering: that is a problem, with its own banner', () => {
    expect(workEntries(inputs({ analysis: analysing(), nowMs: NOW + 10 * 60_000 }))).toEqual([]);
  });

  it('says a sorting of Clutter that nobody asked for, the first one apart', () => {
    expect(workEntries(inputs({ clutter: { sorting: 'first', found: null } }))).toEqual([{ id: 'sorting', text: 'Sorting your photos into Clutter' }]);
    expect(workEntries(inputs({ clutter: { sorting: 'later', found: null } }))).toEqual([{ id: 'sorting', text: 'Sorting new photos into Clutter' }]);
  });

  it('writes the month in the local time zone, like every date the app shows', () => {
    expect(monthYear(new Date(2024, 0, 1, 0, 30).getTime())).toBe('January 2024');
  });
});

describe('the bar', () => {
  it('is away while there is nothing to say, and slides out when work starts', () => {
    const { model, view } = bar();
    model.update(inputs());
    expect(view().visible).toBe(false);
    model.update(inputs({ analysis: analysing() }));
    expect(view()).toMatchObject({ visible: true, trash: null, line: 'Analysing your photos', dots: null });
  });

  it('slides away with the line it said last when the work ends', () => {
    const { model, view } = bar();
    model.update(inputs({ analysis: analysing() }));
    model.update(inputs({ analysis: endJob(analysing(), 'completed', null, NOW) }));
    expect(view()).toMatchObject({ visible: false, line: 'Analysing your photos' });
  });

  it('rotates up to three jobs, one every few seconds, in the order they joined', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ scan: reading(), analysis: analysing({ stage: 'model' }), clutter: { sorting: 'later', found: null } }));
    expect(view().line).toBe('Reading your library');
    expect(view().dots).toEqual({ count: 3, active: 0 });
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Getting the AI ready');
    expect(view().dots).toEqual({ count: 3, active: 1 });
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Sorting new photos into Clutter');
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Reading your library');
  });

  it('shows at most three jobs', () => {
    expect(MAX_JOBS).toBe(3);
    const { model, timers, view } = bar();
    model.update(inputs({ scan: reading(), analysis: analysing(), clutter: { sorting: 'later', found: { photos: 80, first: false } } }));
    const seen = new Set<string | null>();
    for (let i = 0; i < 6; i++) {
      seen.add(view().line);
      timers.advance(DWELL_MS);
    }
    expect(seen.size).toBe(3);
    expect(seen).not.toContain('Found 80 new clutter photos');
  });

  it('does not shuffle the order when a job joins: it takes the end', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ scan: reading(), analysis: analysing() }));
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Analysing your photos');
    model.update(inputs({ scan: reading(), analysis: analysing(), clutter: { sorting: 'later', found: null } }));
    expect(view().line).toBe('Analysing your photos');
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Sorting new photos into Clutter');
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Reading your library');
  });

  it('moves on when the job it shows ends', () => {
    const { model, view } = bar();
    model.update(inputs({ scan: reading(), analysis: analysing() }));
    expect(view().line).toBe('Reading your library');
    model.update(inputs({ analysis: analysing() }));
    expect(view().line).toBe('Analysing your photos');
    expect(view().dots).toBeNull();
  });

  it('holds the line while the pointer is over the bar, and goes on when it leaves', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ scan: reading(), analysis: analysing() }));
    model.hover(true);
    timers.advance(DWELL_MS * 5);
    expect(view().line).toBe('Reading your library');
    model.hover(false);
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Analysing your photos');
  });

  it('keeps no timer running for a single job', () => {
    const { model, timers } = bar();
    model.update(inputs({ analysis: analysing() }));
    expect(timers.pending()).toBe(0);
  });

  it('keeps no timer after it is disposed', () => {
    const { model, timers } = bar();
    model.update(inputs({ scan: reading(), analysis: analysing() }));
    model.dispose();
    expect(timers.pending()).toBe(0);
  });
});

describe('what a sorting found', () => {
  const found = (photos: number, first = false) => ({ photos, first });

  it('is said after the work, then rotates out', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ clutter: { sorting: null, found: found(240) } }));
    expect(view()).toMatchObject({ visible: true, line: 'Found 240 new clutter photos', dots: null });
    timers.advance(DWELL_MS);
    expect(view().visible).toBe(false);
  });

  it('says "clutter photos", without "new", for the first sorting, and counts one photo as one', () => {
    const { model, view } = bar();
    model.update(inputs({ clutter: { sorting: null, found: found(1_200, true) } }));
    expect(view().line).toBe('Found 1,200 clutter photos');
    const other = bar();
    other.model.update(inputs({ clutter: { sorting: null, found: found(1) } }));
    expect(other.view().line).toBe('Found 1 new clutter photo');
  });

  it('is said once: the same find is not said again when the bar updates', () => {
    const { model, timers, view } = bar();
    const clutter: ClutterWork = { sorting: null, found: found(240) };
    model.update(inputs({ clutter }));
    timers.advance(DWELL_MS);
    model.update(inputs({ clutter }));
    expect(view().visible).toBe(false);
    model.update(inputs({ clutter: { sorting: null, found: found(240) } }));
    expect(view().line).toBe('Found 240 new clutter photos');
  });

  it('waits its turn behind the work that is going on, and rotates out after it was shown', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ analysis: analysing(), clutter: { sorting: null, found: found(60) } }));
    expect(view().line).toBe('Analysing your photos');
    expect(view().result).toBe(false);
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Found 60 new clutter photos');
    expect(view().result).toBe(true);
    timers.advance(DWELL_MS);
    expect(view().line).toBe('Analysing your photos');
    expect(view().dots).toBeNull();
  });

  it('is not said while the Clutter tab does not exist, nor later: the tab\'s own banner announces its first big category', () => {
    const { model, view } = bar();
    const clutter: ClutterWork = { sorting: null, found: found(200, true) };
    model.update(inputs({ clutter, clutterTabShown: false }));
    expect(view().visible).toBe(false);
    // The tab appears: the find made before it is not said, a later one is.
    model.update(inputs({ clutter, clutterTabShown: true }));
    expect(view().visible).toBe(false);
    model.update(inputs({ clutter: { sorting: null, found: found(60) }, clutterTabShown: true }));
    expect(view().line).toBe('Found 60 new clutter photos');
    expect(view().result).toBe(true); // a result, not work: no spinner, a glow
  });

  it('still says a sorting that runs while the Clutter tab does not exist yet', () => {
    const { model, view } = bar();
    model.update(inputs({ clutter: { sorting: 'first', found: null }, clutterTabShown: false }));
    expect(view().line).toBe('Sorting your photos into Clutter');
    expect(view().result).toBe(false);
  });

  it('is held while the pointer is over it', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ clutter: { sorting: null, found: found(60) } }));
    model.hover(true);
    timers.advance(DWELL_MS * 3);
    expect(view().visible).toBe(true);
  });
});

describe('the trash queue line', () => {
  it('is not there while nothing is queued', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ COMPLETED: 900, BLOCKED: 4, FAILED: 1 }) }));
    expect(view().visible).toBe(false);
  });

  it('counts the photos moved of the photos queued, however many were trashed before', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 400, COMPLETED: 900 }) }));
    expect(view().trash).toBe('Moving 400 photos to the trash');
    model.update(inputs({ queue: queue({ QUEUED: 280, COMPLETED: 1_020 }) }));
    expect(view().trash).toBe('Moving 120 of 400 photos to the trash');
  });

  it('fills a bar with the share of the photos moved, and moves it back and forth while it waits on a scan; none while paused', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 400, COMPLETED: 900 }) }));
    expect(view().trashBar).toEqual({ percent: 0 });
    model.update(inputs({ queue: queue({ QUEUED: 280, COMPLETED: 1_020 }) }));
    expect(view().trashBar).toEqual({ percent: 30 });
    model.update(inputs({ queue: queue({ QUEUED: 400 }, { waitingReason: 'Waiting: the library scan is unfinished. Finish it to continue.' }) }));
    expect(view().trashBar).toEqual({ percent: null });
    model.update(inputs({ queue: queue({ QUEUED: 12 }, { waitingReason: 'Checking', checkingFirst: true }) }));
    expect(view().trashBar).toEqual({ percent: null });
    model.update(inputs({ queue: queue({ QUEUED: 12 }, { waitingReason: 'Paused', paused: true }) }));
    expect(view().trashBar).toBeNull();
    model.update(inputs({ queue: queue({ COMPLETED: 12 }) }));
    expect(view().trashBar).toBeNull();
  });

  it('counts the photos queued meanwhile too', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 100, COMPLETED: 0 }) }));
    model.update(inputs({ queue: queue({ QUEUED: 150, COMPLETED: 50 }) }));
    expect(view().trash).toBe('Moving 50 of 200 photos to the trash');
  });

  it('goes once the photos went through, and starts counting again for the next batch', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 3 }) }));
    model.update(inputs({ queue: queue({ COMPLETED: 3 }) }));
    expect(view()).toMatchObject({ visible: false, trash: 'Moving 3 photos to the trash' });
    model.update(inputs({ queue: queue({ QUEUED: 2, COMPLETED: 3 }) }));
    expect(view()).toMatchObject({ visible: true, trash: 'Moving 2 photos to the trash' });
  });

  it('counts photos being sent and photos of uncertain outcome as queued', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 1, SENDING: 2, UNCERTAIN: 1 }) }));
    expect(view().trash).toBe('Moving 4 photos to the trash');
  });

  it('says a restore, with nothing queued for the trash', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ RESTORE_REQUESTED: 1 }) }));
    expect(view().trash).toBe('Restoring 1 photo from the trash');
  });

  it('says it waits for the scan to finish while one runs', () => {
    const { model, view } = bar();
    model.update(inputs({ scan: reading(), queue: queue({ QUEUED: 400 }, { waitingReason: 'Waiting: the library scan is unfinished. Finish it to continue.' }) }));
    expect(view().trash).toBe('Waiting for the scan to finish, then moving 400 photos to the trash');
  });

  it('says it waits, without promising a scan that is not running', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 400 }, { waitingReason: 'Waiting: no library scan.' }) }));
    expect(view().trash).toBe('Waiting to move 400 photos to the trash');
  });

  it('says it checks for new photos first, which it starts by itself', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 12 }, { waitingReason: 'Checking for new photos before trashing. Keep Google Photos open.', checkingFirst: true }) }));
    expect(view().trash).toBe('Checking for new photos, then moving 12 photos to the trash');
  });

  it('says trashing is paused for everyone (the developer’s switch)', () => {
    const { model, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 12 }, { waitingReason: 'Paused', paused: true }) }));
    expect(view().trash).toBe('Trashing is paused for now · 12 photos waiting');
  });

  it('is always on its own line: the rotating jobs go on beside it, and it is not one of the rotation', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 5 }), scan: reading(), analysis: analysing() }));
    expect(view()).toMatchObject({ trash: 'Moving 5 photos to the trash', line: 'Reading your library', dots: { count: 2, active: 0 } });
    timers.advance(DWELL_MS);
    expect(view()).toMatchObject({ trash: 'Moving 5 photos to the trash', line: 'Analysing your photos' });
  });

  it('keeps the bar out for the trash line alone, with no rotating line', () => {
    const { model, timers, view } = bar();
    model.update(inputs({ queue: queue({ QUEUED: 5 }) }));
    expect(view()).toMatchObject({ visible: true, line: null, lineKey: null, result: false, dots: null });
    expect(timers.pending()).toBe(0);
  });
});
