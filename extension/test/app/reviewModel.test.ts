// The Duplicates review's state machine and texts, with fake decisions and previews: the twin of
// the desktop's ReviewViewModel behaviour.

import { describe, expect, it, vi } from 'vitest';
import { checkingFirstText, deletedForGoodText, NO_QUEUE_PROBLEMS, QUEUE_STOPPED_TEXT, QUEUE_UNREADABLE_TEXT, QueueProblemsModel } from '../../src/app/duplicates/queueProblems';
import { CHECKING_FIRST_TEXT } from '../../src/app/duplicates/trash';
import { ACTION_FAILED, DuplicatesReview, KEPT_NOTE, LAST_COPY_NOTE, type LoadedQueue, type ReviewDeps } from '../../src/app/duplicates/reviewModel';
import { INCOMPATIBLE_TEXT } from '../../src/app/shared/googleProblems';
import type { StoredDecision } from '../../src/app/duplicates/reviewStore';
import type { DecisionKind, DuplicateGroup, GroupMember } from '../../src/app/duplicates/rules';
import { memoryDoneMemory } from '../../src/app/duplicates/monthProgress';
import { memorySizeMemory } from '../../src/app/shared/photoSize';
import { ROTATED_TEXT } from '../../src/app/shared/viewRotation';
import { SourceError } from '../../src/app/scan/source';
import * as usage from '../../src/app/shared/usageClient';
import { checkedUsage } from '../../src/app/shared/usage';
import type { KeptBy } from '../../src/app/shared/kept';
import { mk, dk, NOW } from './fakes';
import type { DedupKey, MediaKey } from '../../src/shared/ids';

function member(key: string, role: GroupMember['role'], opts: Partial<GroupMember> = {}): GroupMember {
  return {
    mediaKey: mk(key), dedupKey: dk(`d-${key}`), takenAtMs: new Date(2026, 9, 14, 13, 0, 0).getTime(), thumbUrl: `thumb-${key}`, role,
    similarity: role === 'KEEPER' ? 1 : 0.951, reasons: role === 'KEEPER' ? ['Sharpest'] : ['Blurrier than the keeper'],
    previouslyReviewed: false, selectable: role !== 'REFERENCE', eligibility: role === 'REFERENCE' ? 'PROTECTED' : 'ELIGIBLE',
    protectionReasons: role === 'REFERENCE' ? ['FAVOURITE'] : [], pixels: 12_000_000, ...opts,
  };
}

function group(id: string, ...members: GroupMember[]): DuplicateGroup {
  return { id, takenAtMs: 0, members, defaultSelection: members.filter((m) => m.role === 'PROPOSED' && !m.previouslyReviewed).map((m) => m.mediaKey) };
}

const g1 = () => group('g1', member('a', 'KEEPER'), member('b', 'PROPOSED'), member('c', 'REFERENCE'));
const g2 = () => group('g2', member('d', 'KEEPER'), member('e', 'PROPOSED'));

class Fakes implements ReviewDeps {
  pending: DuplicateGroup[] = [g1(), g2()];
  blocked: LoadedQueue['blocked'] = null;
  scanOutOfDate = false;
  notAnalysed = 0;
  decisions: StoredDecision[] = [];
  loads = 0;
  /** Each build's [reuseAnalysis]: whether it used the fingerprints read before. */
  reuses: boolean[] = [];
  /** When set, undo waits for it, so the screen can be checked meanwhile. */
  undoGate: Promise<void> | null = null;
  /** Every "groups left" the review reported, oldest first. */
  groupsLeftReported: number[] = [];
  sizeMemory = memorySizeMemory();
  doneMemory = memoryDoneMemory();
  /** When the analysed photos and those not analysed yet were taken; by default none, so no month is listed but those of the groups. */
  analysedAt: number[] = [];
  notAnalysedAt: number[] = [];
  deferred: string[] = [];
  /** The size of every preview asked for, in order. */
  previewSizes: number[] = [];
  /** No Google Photos tab: every preview fails as it does then. */
  noPhotosTab = false;
  kept = new Map<MediaKey, KeptBy>();
  /** Every Stop keeping, as [group id, media key]. */
  stoppedKeeping: [string, string][] = [];

  async stopKeeping(groupId: string, mediaKey: MediaKey) {
    this.stoppedKeeping.push([groupId, mediaKey]);
    this.kept.delete(mediaKey);
    // As the shared rules then have it: no longer protected, so it can be selected.
    this.pending = this.pending.map((g) => group(g.id, ...g.members.map((m) => (m.mediaKey === mediaKey ? { ...m, role: 'PROPOSED' as const, selectable: true, eligibility: 'ELIGIBLE' as const, protectionReasons: [] } : m))));
  }

  async groupsLeft(count: number) {
    this.groupsLeftReported.push(count);
  }

  async loadQueue(reuseAnalysis = false): Promise<LoadedQueue> {
    this.loads++;
    this.reuses.push(reuseAnalysis);
    const decided = new Set(this.decisions.filter((d) => d.kind !== 'DEFERRED').map((d) => d.groupId));
    const pending = this.blocked ? [] : this.pending.filter((g) => !decided.has(g.id));
    return {
      blocked: this.blocked, scanOutOfDate: this.scanOutOfDate, pending, deferredIds: this.deferred, totalGroups: this.pending.length, decidedGroups: decided.size,
      decidedTakenAtMs: this.pending.filter((g) => decided.has(g.id)).map((g) => g.takenAtMs), analysedTakenAtMs: this.analysedAt, notAnalysedTakenAtMs: this.notAnalysedAt,
      analysedAtMs: null, photosAnalysed: 100, photosNotAnalysed: this.notAnalysed, settings: { threshold: 0.915, windowMs: 120_000 },
      similarityBreaks: { practicallyIdentical: 0.97, veryClose: 0.95 }, kept: new Map(this.kept),
    };
  }

  async record(g: DuplicateGroup, kind: DecisionKind, items: { mediaKey: MediaKey; dedupKey: DedupKey }[]) {
    this.decisions.unshift({ id: this.decisions.length + 1, account: 'acc', groupId: g.id, kind, items, members: g.members.map((m) => m.mediaKey), createdAtMs: this.clock, undoneAtMs: null });
  }

  clock = NOW;
  now = () => this.clock;
  /** As the store works it out from its decisions and jobs. */
  async trashedGroups() {
    return this.decisions.filter((d) => d.kind === 'APPROVED').map((d) => ({
      decisionId: d.id, photos: d.items.length, atMs: d.createdAtMs, takenAtMs: this.pending.find((g) => g.id === d.groupId)?.takenAtMs ?? null,
    }));
  }
  restored: number[][] = [];
  async restore(ids: number[]) {
    this.restored.push(ids);
    const undone = this.decisions.filter((d) => ids.includes(d.id));
    this.decisions = this.decisions.filter((d) => !ids.includes(d.id));
    return undone;
  }

  undoError: Error | null = null;
  async undo() {
    await this.undoGate;
    if (this.undoError) throw this.undoError;
    return this.decisions.shift() ?? null;
  }

  async preview(thumbUrl: string, sizePx: number) {
    this.previewSizes.push(sizePx);
    if (this.noPhotosTab || thumbUrl === 'thumb-no-tab') throw new SourceError('NO_PHOTOS_TAB', 'no Photos tab');
    if (thumbUrl === 'thumb-changed') throw new SourceError('BAD_REQUEST', 'Preview host not allowed');
    return `data:${thumbUrl}@${sizePx}`;
  }
}

/** Lets pending promises (loading, saving) finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function opened(fakes = new Fakes()) {
  const review = new DuplicatesReview(fakes);
  review.gridWidthMeasured(3 * 300 + 2 * 24); // as the screen reports it: three photos a row
  review.show();
  await settle();
  return { review, fakes, view: () => review.getView() };
}

describe('the Duplicates review', () => {
  it('says once per showing whether there are groups, and why it is blocked when it is', async () => {
    const events: { name: string }[] = [];
    vi.spyOn(usage, 'emitUsage').mockImplementation((event) => void events.push(event));
    const ready = () => events.filter((e) => e.name === 'duplicates_ready');
    try {
      const fakes = new Fakes();
      fakes.blocked = 'NOT_SCANNED';
      const { review } = await opened(fakes);
      expect(ready()).toEqual([]); // never while the tab is hidden
      review.setUsageActive(true);
      expect(ready()).toEqual([{ name: 'duplicates_ready', params: { state: 'blocked', blocked_reason: 'not_scanned' } }]);
      review.show();
      await settle();
      expect(ready()).toHaveLength(1); // the same answer isn't said twice
      // A scan started meanwhile: still blocked, for another reason.
      fakes.blocked = 'SCAN_UNFINISHED';
      review.show();
      await settle();
      expect(ready()[1]).toEqual({ name: 'duplicates_ready', params: { state: 'blocked', blocked_reason: 'unfinished_scan' } });
      fakes.blocked = null;
      review.show();
      await settle();
      expect(ready()[2]).toEqual({ name: 'duplicates_ready', params: { state: 'usable', blocked_reason: 'none' } });
      fakes.pending = [];
      review.show();
      await settle();
      expect(ready()[3]).toEqual({ name: 'duplicates_ready', params: { state: 'empty', blocked_reason: 'none' } });
      // Every one of them passes the usage statistics' vocabulary.
      for (const event of ready()) expect(checkedUsage(event)).toEqual(event);
    } finally { vi.restoreAllMocks(); }
  });

  it('groups that cannot be built are said, and counted as a failure in the usage statistics', async () => {
    const events: unknown[] = [];
    vi.spyOn(usage, 'emitUsage').mockImplementation((event) => void events.push(event));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = new Fakes();
    vi.spyOn(fakes, 'loadQueue').mockRejectedValue(new Error('database blocked'));
    try {
      const { view } = await opened(fakes);
      expect(view().problemText).toBe('The duplicate groups could not be built. Reload this tab to try again.');
      expect(events).toContainEqual({ name: 'feature_failed', params: { feature: 'duplicates', reason: 'storage' } });
    } finally { vi.restoreAllMocks(); }
  });

  it('shows the first group with the proposals selected for the trash', async () => {
    const { view } = await opened();
    expect(view()).toMatchObject({
      progress: { goal: { countText: '2 to go', percent: 0 } }, emptyText: null, blockedText: null, notAnalysedText: null, stillLookingText: null,
      ruleText: 'Photos count as duplicates when they are at least 91.5% similar and taken within 2 minutes of each other. ' +
        'A run of such photos is one group, however long, and may have more than one to keep. ' +
        'Each says how close it is to the keeper: practically identical from 97.0%, very close from 95.0%, otherwise similar, check it. ' +
        'Nothing is trashed without your approval.',
    });
    const g = view().group!;
    expect(g.selectionText).toBe('1 of 3 photos selected for the trash');
    expect(g.warningText).toBeNull();
    expect(g.tiles.map((t) => [t.label, t.tone, t.similarityText, t.similarityPercentText])).toEqual([
      ['KEEP (recommended)', 'positive', null, null],
      ['TRASH', 'negative', 'Very close', '95.1% similar'],
      ['KEEP · protected (favourite)', 'neutral', 'Very close', '95.1% similar'],
    ]);
    expect(g.tiles[0]).toMatchObject({ imageUrl: 'data:thumb-a@400', caption: '14 Oct 2026, 13:00:00 · 12.0 MP', link: 'https://photos.google.com/photo/a', focused: true });
    // The first photo is outlined from the start; only it.
    expect(g.tiles.map((t) => t.focused)).toEqual([true, false, false]);
  });

  it('says how close each photo is to the keeper in three words, from the breaks of the detail analysed at', async () => {
    const fakes = new Fakes();
    fakes.pending = [group('g', member('k', 'KEEPER'), member('same', 'PROPOSED', { similarity: 0.97 }), member('close', 'PROPOSED', { similarity: 0.969 }),
      member('just', 'PROPOSED', { similarity: 0.95 }), member('shown', 'PROPOSED', { similarity: 0.9496 }), member('below', 'PROPOSED', { similarity: 0.9494 }),
      member('edge', 'PROPOSED', { similarity: 0.915 }))];
    const { view } = await opened(fakes);
    expect(view().group!.tiles.map((t) => [t.similarityText, t.similarityPercentText])).toEqual([
      [null, null],
      ['Practically identical', '97.0% similar'],
      ['Very close', '96.9% similar'],
      ['Very close', '95.0% similar'],
      // The words follow the number as shown, so they never disagree with it.
      ['Very close', '95.0% similar'],
      ['Similar, check it', '94.9% similar'],
      ['Similar, check it', '91.5% similar'],
    ]);
    // Similarity shows once: the reasons don't repeat it.
    expect(view().group!.tiles.flatMap((t) => t.reasons).filter((r) => r.includes('similar'))).toEqual([]);
  });

  it('says it is finding the groups from the start until they are ready', async () => {
    const review = new DuplicatesReview(new Fakes());
    expect(review.getView().loadingText).toBe('Finding duplicate groups…');
    review.show();
    expect(review.getView().loadingText).toBe('Finding duplicate groups…');
    await settle();
    expect(review.getView().loadingText).toBeNull();
  });

  it('D with nothing selected says what to do; F keeps the group and the next one appears without a message', async () => {
    const { review, fakes, view } = await opened();
    review.focusMove(1, 0);
    review.toggleFocused(); // unselect the only proposal
    review.approve();
    expect(view().notice).toMatchObject({ text: 'Nothing is selected for the trash. Press K to keep these photos.', tone: 'caution', visibleMs: 4_000 + 70 * 64 });
    review.keep();
    await settle();
    expect(fakes.decisions[0]).toMatchObject({ groupId: 'g1', kind: 'KEPT', items: [] });
    expect(view()).toMatchObject({ notice: null, progress: { goal: { countText: '1 to go', percent: 50 } } });
    expect(view().group!.tiles[0]!.mediaKey).toBe('d');
  });

  it('decisions made in Search rebuild the groups, once the tab has opened', async () => {
    const fakes = new Fakes();
    const review = new DuplicatesReview(fakes);
    review.decisionsChangedElsewhere(); // never opened: nothing to rebuild
    await settle();
    expect(fakes.loads).toBe(0);
    review.show();
    await settle();
    expect(review.getView().group!.tiles[0]!.mediaKey).toBe('a');
    fakes.pending = [g2()]; // a sweep took g1's photos
    review.decisionsChangedElsewhere();
    await settle();
    expect(fakes.loads).toBe(2);
    expect(review.getView().group!.tiles[0]!.mediaKey).toBe('d');
  });

  it('decisions elsewhere rebuild with the fingerprints read before; a finished scan or analysis reads them again (2026-12-18)', async () => {
    const { review, fakes } = await opened();
    review.decisionsChangedElsewhere();
    await settle();
    review.show();
    await settle();
    expect(fakes.reuses).toEqual([false, true, false]);
  });

  it('after a build that failed, the next one reads the fingerprints again', async () => {
    const { review, fakes } = await opened();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = fakes.loadQueue.bind(fakes);
    let fail = true;
    vi.spyOn(fakes, 'loadQueue').mockImplementation(async (reuse) => {
      if (!fail) return load(reuse);
      fail = false;
      fakes.reuses.push(reuse ?? false);
      throw new Error('database blocked');
    });
    review.decisionsChangedElsewhere();
    await settle();
    review.decisionsChangedElsewhere();
    await settle();
    expect(fakes.reuses).toEqual([false, true, false]);
  });

  it('analysis that went on: builds the groups again, quietly, reading the analysis again; nothing before the first build', async () => {
    const fakes = new Fakes();
    const review = new DuplicatesReview(fakes);
    review.gridWidthMeasured(3 * 300 + 2 * 24);
    review.analysisGrew();
    await settle();
    expect(fakes.loads).toBe(0);
    review.show();
    await settle();
    expect(fakes.loads).toBe(1);
    const working: (string | null)[] = [];
    review.subscribe(() => working.push(review.getView().workingText));
    review.analysisGrew();
    await settle();
    expect(fakes.reuses).toEqual([false, false]);
    expect(working.every((text) => text === null)).toBe(true);
    // Groups made meanwhile are there, and the one being looked at stays.
    const before = review.getView().group!.tiles.map((t) => t.mediaKey);
    fakes.pending = [...fakes.pending, group('late-group', member('late-a', 'KEEPER'), member('late-b', 'PROPOSED'))];
    review.analysisGrew();
    await settle();
    expect(fakes.loads).toBe(3);
    expect(review.getView().group!.tiles.map((t) => t.mediaKey)).toEqual(before);
  });

  it('tells Search when it decides or undoes, not when there was nothing to undo', async () => {
    const { review, fakes } = await opened();
    const heard = vi.fn();
    review.onDecisionsChanged(heard);
    review.keep();
    await settle();
    expect(heard).toHaveBeenCalledTimes(1);
    review.undo();
    await settle();
    expect(heard).toHaveBeenCalledTimes(2);
    fakes.decisions = [];
    review.undo();
    await settle();
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('D trashes exactly the selection', async () => {
    const { review, fakes } = await opened();
    review.approve();
    await settle();
    expect(fakes.decisions[0]).toMatchObject({ groupId: 'g1', kind: 'APPROVED', items: [{ mediaKey: 'b', dedupKey: 'd-b' }] });
  });

  it('Space acts on the outlined photo straight away; arrows move the outline', async () => {
    const { review, view } = await opened();
    review.toggleFocused(); // the first photo, outlined from the start
    expect(view().group!.tiles[0]).toMatchObject({ focused: true, label: 'TRASH (was the recommended keeper)' });
    expect(view().group!.selectionText).toBe('2 of 3 photos selected for the trash');
    review.focusMove(1, 0);
    review.toggleFocused();
    expect(view().group!.tiles[1]).toMatchObject({ focused: true, label: 'KEEP (your choice)' });
    review.focusMove(1, 0);
    review.focusMove(1, 0); // the end of the row: stays
    expect(view().group!.tiles[2]!.focused).toBe(true);
    review.toggleFocused();
    expect(view().notice!.text).toBe('This photo is a favourite, so it is always kept.');
  });

  it('A again goes back to the single outline and leaves the marks as they are', async () => {
    const { review, view } = await opened();
    review.focusMove(1, 0);
    expect(view().markState).toBe('all'); // Space's checkbox: b, outlined, is proposed for the trash
    review.focusAll();
    expect(view().markState).toBe('some'); // a and b can go, only b is for the trash: half ticked
    review.toggleFocused(); // marks a and b
    expect(view().markState).toBe('all');
    review.focusAll();
    expect(view().group!.tiles.map((t) => t.focused)).toEqual([false, true, false]);
    expect(view().group!.selectionText).toBe('2 of 3 photos selected for the trash');
    review.toggleFocused(); // the single outlined photo again, not the whole group
    expect(view().group!.selectionText).toBe('1 of 3 photos selected for the trash');
    expect(view().markState).toBe('none');
  });

  it('the next group starts with its first photo outlined', async () => {
    const { review, view } = await opened();
    review.focusMove(1, 0);
    review.keep();
    await settle();
    expect(view().group!.tiles.map((t) => t.focused)).toEqual([true, false]);
  });

  it('A then Space marks every photo that can go, and again keeps them all', async () => {
    const { review, view } = await opened();
    review.focusAll();
    expect(view().group!.tiles.every((t) => t.focused)).toBe(true);
    review.toggleFocused();
    expect(view().group!.tiles.map((t) => t.label)).toEqual(['TRASH (was the recommended keeper)', 'TRASH', 'KEEP · protected (favourite)']);
    review.toggleFocused();
    expect(view().group!.selectionText).toBe('0 of 3 photos selected for the trash');
  });

  it('warns when no photo of the moment would be kept', async () => {
    const fakes = new Fakes();
    fakes.pending = [g2()];
    const { review, view } = await opened(fakes);
    review.focusAll();
    review.toggleFocused();
    expect(view().group!.warningText).toBe('No photo of this moment will be kept.');
  });

  it('left and right stop at the ends of a row instead of wrapping into the next', async () => {
    const fakes = new Fakes();
    fakes.pending = [group('big', member('k', 'KEEPER'), ...['p1', 'p2', 'p3', 'p4'].map((k) => member(k, 'PROPOSED')))];
    const { review, view } = await opened(fakes);
    review.gridWidthMeasured(2 * 300 + 24); // two columns: [k p1] [p2 p3] [p4]
    const at = () => view().group!.tiles.findIndex((t) => t.current);
    review.focusMove(-1, 0); // start of the first row
    expect(at()).toBe(0);
    review.focusMove(1, 0);
    review.focusMove(1, 0); // end of the row: stays, no wrap to p2
    expect(at()).toBe(1);
    review.focusMove(0, 1);
    review.focusMove(-1, 0);
    review.focusMove(-1, 0); // start of the second row: stays, no wrap to p1
    expect(at()).toBe(2);
    review.focusMove(0, 1);
    review.focusMove(1, 0); // the last photo, alone on its row
    expect(at()).toBe(4);
  });

  it('A outlines every photo without moving the photo the keys act on; each focus action pulses', async () => {
    const { review, view } = await opened();
    const pulse = view().group!.focusPulse;
    review.focusMove(1, 0);
    expect(view().group!.focusPulse).toBe(pulse + 1);
    review.focusAll();
    expect(view().group!.tiles.map((t) => [t.focused, t.current])).toEqual([[true, false], [true, false], [true, false]]);
    expect(view().group!.focusPulse).toBe(pulse + 2);
    review.focusAll();
    expect(view().group!.tiles.map((t) => t.current)).toEqual([false, true, false]);
    expect(view().group!.focusPulse).toBe(pulse + 3);
  });

  it('a blank-grid click removes every outline without changing trash marks; Shift+Arrow selects a range', async () => {
    const { review, view } = await opened();
    const outlined = () => view().group!.tiles.flatMap((t, i) => (t.focused ? [i] : []));
    review.focusMove(1, 0, false, true);
    expect(outlined()).toEqual([0, 1]);
    review.focusMove(1, 0, false, true);
    expect(outlined()).toEqual([0, 1, 2]);
    review.focusMove(-1, 0, false, true);
    expect(outlined()).toEqual([0, 1]);
    expect(view().group!.selectionText).toBe('1 of 3 photos selected for the trash');

    review.clearOutline();
    expect(outlined()).toEqual([]);
    expect(view().group!.selectionText).toBe('1 of 3 photos selected for the trash');
    review.toggleFocused();
    expect(view().notice!.text).toBe('Select photos to toggle between keep and trash first.');
    review.focusMove(1, 0); // first unshifted arrow restores the outline at the last position
    expect(outlined()).toEqual([1]);
  });

  it('a plain click outlines one photo and toggles its trash mark, bouncing only when the outline changes', async () => {
    const { review, view } = await opened();
    const pulse = view().group!.focusPulse;
    review.tileClicked(mk('a')); // already the one outlined: only its trash mark changes
    expect(view().group!.focusPulse).toBe(pulse);
    expect(view().group!.tiles[0]!.label).toBe('TRASH (was the recommended keeper)');
    review.tileClicked(mk('b')); // moves the outline and keeps b
    expect(view().group!.focusPulse).toBe(pulse + 1);
    expect(view().group!.tiles.map((t) => [t.focused, t.current])).toEqual([[false, false], [true, true], [false, false]]);
    review.focusAll();
    review.tileClicked(mk('b')); // from the whole group back to one photo, and marks b again
    expect(view().group!.focusPulse).toBe(pulse + 3);
    expect(view().group!.selectionText).toBe('2 of 3 photos selected for the trash');
    expect(view().group!.tiles.map((t) => t.label)).toEqual(['TRASH (was the recommended keeper)', 'TRASH', 'KEEP · protected (favourite)']);
  });

  it('a plain click on an always-kept photo focuses it and explains why it cannot be trashed', async () => {
    const { review, view } = await opened();
    review.tileClicked(mk('c'));
    expect(view().group!.tiles.map((t) => t.focused)).toEqual([false, false, true]);
    expect(view().notice!.text).toBe('This photo is a favourite, so it is always kept.');
    expect(view().group!.selectionText).toBe('1 of 3 photos selected for the trash');
  });

  it('Ctrl/Cmd-click adds or removes a photo from the outline, never the last one; Space then marks them all', async () => {
    const { review, view } = await opened();
    const outlined = () => view().group!.tiles.map((t) => t.focused);
    review.tileClicked(mk('b'), false, true);
    expect(outlined()).toEqual([true, true, false]);
    expect(view().group!.tiles.map((t) => t.current)).toEqual([false, false, false]); // several: nothing is scrolled to
    review.tileClicked(mk('a'), false, true);
    expect(outlined()).toEqual([false, true, false]);
    review.tileClicked(mk('b'), false, true); // the last outlined photo stays
    expect(outlined()).toEqual([false, true, false]);
    review.tileClicked(mk('a'), false, true);
    review.toggleFocused(); // a and b: not all marked yet, so both are
    expect(view().group!.tiles.map((t) => t.label)).toEqual(['TRASH (was the recommended keeper)', 'TRASH', 'KEEP · protected (favourite)']);
    review.toggleFocused(); // all marked: both kept
    expect(view().group!.selectionText).toBe('0 of 3 photos selected for the trash');
  });

  it('Shift-click outlines the range from the photo last clicked; Ctrl/Cmd-Shift adds it; the next arrow goes back to one photo', async () => {
    const fakes = new Fakes();
    fakes.pending = [group('big', member('k', 'KEEPER'), ...['p1', 'p2', 'p3', 'p4'].map((k) => member(k, 'PROPOSED')))];
    const { review, view } = await opened(fakes);
    const outlined = () => view().group!.tiles.map((t) => t.focused);
    review.tileClicked(mk('p1'), false, true); // set the range end without changing a trash mark
    review.tileClicked(mk('p3'), true);
    expect(outlined()).toEqual([false, true, true, true, false]);
    review.tileClicked(mk('k'), true); // the range keeps its start
    expect(outlined()).toEqual([true, true, false, false, false]);
    review.tileClicked(mk('p4'), false, true);
    review.tileClicked(mk('p2'), true, true); // added to what is outlined
    expect(outlined()).toEqual([true, true, true, true, true]);
    expect(view().group!.selectionText).toBe('4 of 5 photos selected for the trash'); // outlining marks nothing
    review.focusMove(1, 0); // back to the single outline on the photo last clicked, without moving
    expect(view().group!.tiles.map((t) => [t.focused, t.current])).toEqual([[false, false], [false, false], [true, true], [false, false], [false, false]]);
  });

  it('Space on several photos that are all always kept says so', async () => {
    const fakes = new Fakes();
    fakes.pending = [group('g', member('a', 'KEEPER'), member('r1', 'REFERENCE'), member('r2', 'REFERENCE'))];
    const { review, view } = await opened(fakes);
    review.tileClicked(mk('r1'));
    review.tileClicked(mk('r2'), true);
    review.toggleFocused();
    expect(view().notice!.text).toBe('These photos are always kept: each is protected or has an unknown status.');
    expect(view().group!.selectionText).toBe('0 of 3 photos selected for the trash');
  });

  it('a slide that runs into the edge just stops; a fresh tap at the edge bounces, so the eye finds the outline', async () => {
    const { review, view } = await opened();
    review.focusMove(1, 0);
    review.focusMove(1, 0, true); // held, reaching the end of the row
    const pulse = view().group!.focusPulse;
    for (let i = 0; i < 5; i++) review.focusMove(1, 0, true); // still held against the edge: no bounce
    expect(view().group!.focusPulse).toBe(pulse);
    review.focusMove(1, 0); // a fresh tap at the edge: one bounce
    expect(view().group!.focusPulse).toBe(pulse + 1);
    review.focusMove(1, 0); // and another tap, another bounce
    expect(view().group!.focusPulse).toBe(pulse + 2);
    expect(view().group!.tiles.findIndex((t) => t.current)).toBe(2);
  });

  it('up and down move within the column and stay put at the top and bottom', async () => {
    const fakes = new Fakes();
    fakes.pending = [group('big', member('k', 'KEEPER'), ...['p1', 'p2', 'p3', 'p4'].map((k) => member(k, 'PROPOSED')))];
    const { review, view } = await opened(fakes);
    review.gridWidthMeasured(2 * 300 + 24); // two columns: [k p1] [p2 p3] [p4]
    const at = () => view().group!.tiles.findIndex((t) => t.current);
    review.focusMove(0, -1); // top row: stays
    expect(at()).toBe(0);
    review.focusMove(0, 1);
    expect(at()).toBe(2);
    review.focusMove(0, 1);
    expect(at()).toBe(4);
    review.focusMove(0, 1); // bottom row: stays
    expect(at()).toBe(4);
    review.focusMove(0, -1);
    review.focusMove(1, 0);
    review.focusMove(0, 1); // nothing directly below p3 on the short last row: stays in its column
    expect(at()).toBe(3);
  });

  it('- and + make the photos smaller and larger, step by step: the rows follow, sharper previews come, the size is remembered', async () => {
    const fakes = new Fakes();
    fakes.pending = [group('big', member('k', 'KEEPER'), ...['p1', 'p2', 'p3', 'p4'].map((k) => member(k, 'PROPOSED')))];
    const { review, view } = await opened(fakes);
    expect(view()).toMatchObject({ tilePx: 300, canShrink: true, canGrow: true });
    expect(view().group!.tiles[0]!.imageUrl).toBe('data:thumb-k@400');
    // The grid fits three photos a row of this size, two of the next: [k p1 p2] [p3 p4].
    review.focusMove(0, 1);
    expect(view().group!.tiles.findIndex((t) => t.current)).toBe(3);
    review.focusMove(0, -1);

    const pulse = view().group!.focusPulse;
    review.resize(1);
    expect(view()).toMatchObject({ tilePx: 400, canShrink: true, canGrow: true });
    expect(view().group!.focusPulse).toBe(pulse + 1); // the outlined photo is brought into view
    review.focusMove(0, 1);
    expect(view().group!.tiles.findIndex((t) => t.current)).toBe(2); // two a row now
    // Until the sharper preview comes, the one there is stays.
    expect(view().group!.tiles[0]!.imageUrl).toBe('data:thumb-k@400');
    await settle();
    expect(view().group!.tiles[0]!.imageUrl).toBe('data:thumb-k@600');
    expect(fakes.sizeMemory.load()).toBe(2);

    // Smaller again: what is fetched already is sharp enough.
    const asked = fakes.previewSizes.length;
    review.resize(-1);
    review.resize(-1);
    await settle();
    expect(view()).toMatchObject({ tilePx: 200, canShrink: false, canGrow: true });
    expect(fakes.previewSizes.length).toBe(asked);
    review.resize(-1);
    expect(view()).toMatchObject({ tilePx: 200, notice: { text: 'The photos are at their smallest.', tone: 'caution' } });

    // A new review tab starts at the size chosen last.
    const again = new DuplicatesReview(fakes);
    expect(again.getView().tilePx).toBe(200);
    for (let i = 0; i < 5; i++) again.resize(1);
    expect(again.getView()).toMatchObject({ tilePx: 880, canGrow: false });
    again.resize(1);
    expect(again.getView().notice).toMatchObject({ text: 'The photos are at their largest.' });
  });

  it('S skips: the group goes to the end and says so when it comes round', async () => {
    const { review, view } = await opened();
    review.defer();
    await settle();
    expect(view().progress!.goal).toMatchObject({ countText: '2 to go (1 skipped)', percent: 0 });
    expect(view().group!.tiles[0]!.mediaKey).toBe('d');
    review.keep();
    await settle();
    expect(view().group!.selectionText).toContain(' · skipped earlier');
  });

  describe('by month', () => {
    const dated = (g: DuplicateGroup, year: number, month: number): DuplicateGroup => ({ ...g, takenAtMs: new Date(year, month - 1, 10, 12).getTime() });
    function twoMonths() {
      const fakes = new Fakes();
      fakes.pending = [dated(g1(), 2026, 12), dated(g2(), 2026, 11)];
      fakes.analysedAt = fakes.pending.map((g) => g.takenAtMs);
      return fakes;
    }

    it('finishing a month celebrates it before the next group; D does nothing there, Enter carries on', async () => {
      const { review, fakes, view } = await opened(twoMonths());
      expect(view()).toMatchObject({ milestone: null, progress: { goal: { title: 'December 2026', countText: '1 to go', percent: 0 } } });
      review.approve();
      await settle();
      expect(view()).toMatchObject({ group: null, emptyText: null, milestone: { kind: 'month', title: 'December 2026 is clean!', buttonText: 'Carry on with November 2026 · 1 group' } });
      review.approve(); // pressed once too often: the next group was not seen yet
      review.keep();
      await settle();
      expect(fakes.decisions).toHaveLength(1);
      expect(view().notice!.text).toBe('Press Enter to carry on with November 2026.');
      review.openFocused();
      expect(view()).toMatchObject({ milestone: null, viewer: null, notice: null, progress: { goal: { title: 'November 2026' } } });
      expect(view().group!.tiles[0]!.mediaKey).toBe('d');
      review.keep();
      await settle();
      expect(view().milestone).toMatchObject({ kind: 'all', buttonText: null });
      review.approve();
      expect(view().notice!.text).toBe('No groups left to review.');
    });

    it('restoring a month asks first, brings its groups back to review and takes the celebration back; other months stay', async () => {
      const { review, fakes, view } = await opened(twoMonths());
      expect(view().history).toBeNull(); // nothing trashed yet
      review.approve();
      await settle();
      review.carryOn();
      review.approve();
      await settle();
      expect(view()).toMatchObject({ milestone: { kind: 'all' }, history: { open: false } });
      const december = fakes.decisions.find((d) => d.groupId === fakes.pending[0]!.id)!;
      review.showHistory(true);
      review.askRestore('2026-12');
      expect(view().history!.confirm!.text).toContain('from December 2026? Their group comes back to review.');
      review.cancelRestore();
      expect(view().history).toMatchObject({ open: true, confirm: null });
      expect(fakes.restored).toEqual([]);
      review.askRestore('2026-12');
      review.confirmRestore();
      await settle();
      expect(fakes.restored).toEqual([[december.id]]);
      expect(view()).toMatchObject({ milestone: null, progress: { goal: { title: 'December 2026', countText: '1 to go', percent: 0 } }, history: { open: false } });
      expect(view().notice!.text).toMatch(/^Restoring \d+ photos? from December 2026\. Their groups are back to review\.$/);
      expect(view().progress!.years[0]!.months[10]!.state).toBe('reviewed');
      review.showHistory(true);
      expect(view().history!.years[0]!.months.map((m) => m.name)).toEqual(['November']);
    });

    it('restores only what was asked about, and says when its groups come back later', async () => {
      const { review, fakes, view } = await opened(twoMonths());
      review.approve();
      await settle();
      review.carryOn();
      review.askRestore('2026');
      review.approve(); // more trashed meanwhile
      await settle();
      const first = fakes.decisions.at(-1)!;
      fakes.pending = []; // the library was read again without them
      review.confirmRestore();
      await settle();
      expect(fakes.restored).toEqual([[first.id]]);
      expect(view().notice!.text).toContain('Their groups come back to review after the next check for new photos.');
    });

    it('a year folds and unfolds, and closing the history forgets what was asked', async () => {
      const { review, view } = await opened(twoMonths());
      review.approve();
      await settle();
      review.showHistory(true);
      expect(view().history!.years[0]!.open).toBe(true);
      review.toggleHistoryYear('2026');
      expect(view().history!.years[0]).toMatchObject({ open: false, months: [] });
      review.askRestore('2026');
      review.showHistory(false);
      review.confirmRestore();
      review.showHistory(true);
      expect(view().history).toMatchObject({ confirm: null, years: [{ open: true }] });
    });

    it('undoing the last decision of a month takes the celebration back', async () => {
      const { review, view } = await opened(twoMonths());
      review.keep();
      await settle();
      review.undo();
      await settle();
      expect(view()).toMatchObject({ milestone: null, progress: { goal: { title: 'December 2026', countText: '1 to go', percent: 0 } } });
      expect(view().group!.tiles[0]!.mediaKey).toBe('a');
    });

    it('an older decision undone through the saved data is taken off the month’s count', async () => {
      const fakes = twoMonths();
      fakes.decisions = [{ id: 1, account: 'acc', groupId: 'g1', kind: 'KEPT', items: [], members: [mk('a'), mk('b'), mk('c')], createdAtMs: 0, undoneAtMs: null }];
      const { review, view } = await opened(fakes);
      review.undo();
      await settle();
      expect(view().progress!.goal).toMatchObject({ title: 'December 2026', countText: '1 to go', percent: 0 });
    });

    it('skipping the last group of a month finishes nothing', async () => {
      const { review, view } = await opened(twoMonths());
      review.defer();
      await settle();
      expect(view()).toMatchObject({ milestone: null, progress: { goal: { title: 'November 2026' } } });
      expect(view().progress!.years[0]!.months.slice(10).map((m) => m!.badge)).toEqual(['1', '1']);
    });

    it('the map of months opens, goes to the month clicked and closes; a month with nothing to go leads nowhere', async () => {
      const fakes = twoMonths();
      fakes.analysedAt.push(new Date(2025, 5, 1, 12).getTime());
      const { review, view } = await opened(fakes);
      expect(view().monthsOpen).toBe(false);
      review.showMonths(true);
      expect(view().monthsOpen).toBe(true);
      review.openMonth('2026-11');
      expect(view().monthsOpen).toBe(false);
      expect(view().group!.tiles[0]!.mediaKey).toBe('d');
      review.showMonths(true);
      review.openMonth('2025-06'); // no duplicates
      expect(view().monthsOpen).toBe(true);
      expect(view().group!.tiles[0]!.mediaKey).toBe('d');
      review.showMonths(false);
      expect(view().monthsOpen).toBe(false);
    });

    it('choosing the month being reviewed leaves the group on screen, though a larger one waits', async () => {
      const fakes = twoMonths();
      const { review, view } = await opened(fakes);
      fakes.pending.push(dated(group('g3', member('x', 'KEEPER'), member('y', 'PROPOSED'), member('z', 'PROPOSED'), member('w', 'PROPOSED')), 2026, 12));
      review.analysisGrew();
      await settle();
      review.showMonths(true);
      review.openMonth('2026-12');
      expect(view().monthsOpen).toBe(false);
      expect(view().group!.id).toBe('g1');
    });

    it('built again meanwhile, the group on screen stays, also when a larger one of its month turned up or it gained a photo', async () => {
      const { review, fakes, view } = await opened(twoMonths());
      const larger = dated(group('g3', member('x', 'KEEPER'), member('y', 'PROPOSED'), member('z', 'PROPOSED'), member('w', 'PROPOSED')), 2026, 12);
      fakes.pending = [larger, { ...dated(group('g1b', ...g1().members, member('new', 'PROPOSED')), 2026, 12) }, fakes.pending[1]!];
      review.analysisGrew();
      await settle();
      expect(view().group!.id).toBe('g1b');
      expect(view().progress!.goal).toMatchObject({ countText: '2 to go', percent: 0 });
    });

    it('a celebration goes when more duplicates of that month turn up', async () => {
      const { review, fakes, view } = await opened(twoMonths());
      review.keep();
      await settle();
      expect(view().milestone).not.toBeNull();
      fakes.pending.push(dated(group('g4', member('x', 'KEEPER'), member('y', 'PROPOSED')), 2026, 12));
      review.analysisGrew();
      await settle();
      expect(view()).toMatchObject({ milestone: null });
      expect(view().group).not.toBeNull();
    });
  });

  it('Z brings the group back first with its previous selection', async () => {
    const { review, view } = await opened();
    review.focusAll();
    review.toggleFocused(); // a and b selected
    review.approve();
    await settle();
    expect(view().group!.tiles[0]!.mediaKey).toBe('d');
    review.undo();
    await settle();
    expect(view().notice).toMatchObject({ text: 'Undid the trashing: photos not yet sent are cancelled and any already trashed are restored', tone: 'positive' });
    expect(view().group!.selectionText).toBe('2 of 3 photos selected for the trash');
    review.undo();
    await settle();
    expect(view().notice!.text).toBe('Nothing to undo.');
  });

  it('undoing a decision made since the groups were built is instant: nothing is built again', async () => {
    const { review, fakes, view } = await opened();
    const loads = fakes.loads;
    review.keep();
    await settle();
    review.defer(); // g2 goes to the end
    await settle();
    expect(view().progress!.goal).toMatchObject({ countText: '1 to go (1 skipped)', percent: 50 });
    review.undo(); // the skip
    await settle();
    expect(view().progress!.goal).toMatchObject({ countText: '1 to go', percent: 50 });
    expect(view().group!.tiles[0]!.mediaKey).toBe('d');
    review.undo(); // the keep
    await settle();
    expect(view().progress!.goal).toMatchObject({ countText: '2 to go', percent: 0 });
    expect(view().group!.tiles[0]!.mediaKey).toBe('a');
    expect(fakes.loads).toBe(loads);
  });

  it('an older decision is undone through the saved data, with a spinner meanwhile', async () => {
    const fakes = new Fakes();
    fakes.decisions = [{ id: 1, account: 'acc', groupId: 'g1', kind: 'KEPT', items: [], members: [mk('a'), mk('b'), mk('c')], createdAtMs: 0, undoneAtMs: null }];
    const { review, view } = await opened(fakes);
    expect(view().group!.tiles[0]!.mediaKey).toBe('d');
    let open!: () => void;
    fakes.undoGate = new Promise((resolve) => (open = resolve));
    const loads = fakes.loads;
    review.undo();
    expect(view().workingText).toBe('Undoing…');
    open();
    await settle();
    expect(view().workingText).toBeNull();
    expect(fakes.loads).toBe(loads + 1);
    expect(view().group!.tiles[0]!.mediaKey).toBe('a');
    expect(view().progress!.goal).toMatchObject({ countText: '2 to go', percent: 0 });
  });

  it('the viewer steps through the group, toggles, and leaves the focus on the last photo shown', async () => {
    const { review, view } = await opened();
    review.openViewer(mk('a'));
    await settle();
    expect(view().viewer).toMatchObject({
      imageUrl: 'data:thumb-a@1024', infoText: '1 of 3 · Recommended keeper · 14 Oct 2026, 13:00:00', selectionText: 'Kept (not selected)', tone: 'positive',
      detailText: null, detailNote: null,
    });
    review.viewerStep(1);
    // How close it is to the keeper, in words, with the exact number beside them.
    expect(view().viewer).toMatchObject({ selectionText: 'Selected for the trash', tone: 'negative', detailText: 'Very close to the keeper', detailNote: '95.1% similar' });
    review.viewerToggle();
    expect(view().viewer!.selectionText).toBe('Kept (not selected)');
    review.viewerStep(5);
    expect(view().viewer).toMatchObject({ infoText: expect.stringContaining('3 of 3 · Always kept: protected (favourite)'), tone: 'neutral' });
    review.viewerClose();
    expect(view().viewer).toBeNull();
    expect(view().group!.tiles[2]!.focused).toBe(true);
  });

  it('the viewer turns a photo for viewing only: each photo keeps its turn, nothing is saved or decided', async () => {
    const { review, view, fakes } = await opened();
    review.openViewer(mk('a'));
    expect(view().viewer).toMatchObject({ rotationDeg: 0, sideways: false, rotationText: null });
    review.viewerRotate(1);
    expect(view().viewer).toMatchObject({ rotationDeg: 90, sideways: true, rotationText: ROTATED_TEXT });
    review.viewerStep(1);
    expect(view().viewer).toMatchObject({ rotationDeg: 0, sideways: false, rotationText: null }); // another photo: as it is
    review.viewerRotate(-1);
    expect(view().viewer).toMatchObject({ rotationDeg: 270, sideways: true });
    review.viewerStep(-1);
    review.viewerRotate(1);
    expect(view().viewer).toMatchObject({ rotationDeg: 180, sideways: false, rotationText: ROTATED_TEXT });
    review.viewerRotate(1);
    review.viewerRotate(1);
    expect(view().viewer).toMatchObject({ rotationDeg: 0, rotationText: null }); // a full turn: as it is
    review.viewerClose();
    review.viewerRotate(1); // closed: nothing to turn
    review.openViewer(mk('b'));
    expect(view().viewer!.rotationDeg).toBe(270);
    expect(fakes.decisions).toEqual([]);
    expect(view().group!.selectionText).toBe('1 of 3 photos selected for the trash');
  });

  it('a blocked review says why, also when a key is pressed', async () => {
    const fakes = new Fakes();
    fakes.blocked = 'SCAN_UNFINISHED';
    const { review, view } = await opened(fakes);
    expect(view()).toMatchObject({ blockedText: 'The library scan is unfinished, so no photo can be proposed. Finish it on the Scan tab.', group: null, emptyText: null });
    // The reason takes the place of the counts, which mean nothing without a usable scan.
    expect(view()).toMatchObject({ progress: null, ruleText: null });
    review.approve();
    expect(view().notice!.text).toBe(view().blockedText);
  });

  // Changed on 2026-12-08 at the owner's wish: D used to refuse. The trash queue checks for new photos first (trash.ts).
  // Changed on 2026-12-09 at the owner's wish: no warning here; the review tab's banner says so while photos wait (queueProblems.ts).
  it('a scan more than a day old can be reviewed, kept, skipped and approved, without a warning', async () => {
    const fakes = new Fakes();
    fakes.scanOutOfDate = true;
    const { review, view } = await opened(fakes);
    expect(view()).toMatchObject({ blockedText: null, progress: { goal: { countText: '2 to go', percent: 0 } } });
    expect(view().group!.selectionText).toBe('1 of 3 photos selected for the trash');
    review.approve();
    await settle();
    expect(fakes.decisions.map((d) => [d.groupId, d.kind])).toEqual([['g1', 'APPROVED']]);
    review.keep();
    await settle();
    expect(fakes.decisions.map((d) => [d.groupId, d.kind])).toEqual([['g2', 'KEPT'], ['g1', 'APPROVED']]); // newest first
  });

  it('says how many photos are not analysed yet, since their moments can come back with them', async () => {
    const fakes = new Fakes();
    fakes.notAnalysed = 437;
    const { review, view } = await opened(fakes);
    expect(view().notAnalysedText).toBe(
      '437 photos are not analysed yet, so a moment you have decided on may come back with a photo you haven’t seen. Resume the scan from the Scan tab whenever you like.',
    );
    fakes.notAnalysed = 1;
    review.show();
    await settle();
    expect(view().notAnalysedText).toMatch(/^1 photo is not analysed yet,/);
    // Gone once every photo is analysed.
    fakes.notAnalysed = 0;
    review.show();
    await settle();
    expect(view().notAnalysedText).toBeNull();
    // While the review is blocked, the reason is what counts.
    fakes.notAnalysed = 5;
    fakes.blocked = 'SCAN_UNFINISHED';
    review.show();
    await settle();
    expect(view().notAnalysedText).toBeNull();
  });

  it('while the analysis runs, a quiet "still looking" note (with a spinner) stands in for the warning about photos not analysed yet', async () => {
    const fakes = new Fakes();
    fakes.notAnalysed = 437;
    const { review, view } = await opened(fakes);
    expect(view().stillLookingText).toBeNull();
    review.setAnalysing(true);
    expect(view().stillLookingText).toBe('Still scanning your photos, more may turn up.');
    expect(view().notAnalysedText).toBeNull();
    review.setAnalysing(false);
    expect(view().stillLookingText).toBeNull();
    expect(view().notAnalysedText).toMatch(/^437 photos are not analysed yet,/);
  });

  it('a missing preview says so; the trash queue line counts the jobs', async () => {
    const fakes = new Fakes();
    fakes.pending = [group('g', member('a', 'KEEPER'), member('b', 'PROPOSED', { thumbUrl: 'thumb-no-tab' }), member('c', 'PROPOSED', { thumbUrl: 'thumb-changed' }))];
    const { review, view } = await opened(fakes);
    expect(view().group!.tiles[1]).toMatchObject({ imageUrl: null, error: 'Preview unavailable: open Google Photos' });
    expect(view().group!.tiles[2]).toMatchObject({ imageUrl: null, error: 'Preview unavailable: Photo Cleaner needs an update' });
    review.setQueueStatus({ counts: { QUEUED: 1, COMPLETED: 3, RESTORED: 1 }, waitingReason: null, checkingFirst: false, paused: false });
    expect(view().queueText).toBe('Trash queue: 1 queued · 3 in trash · 0 blocked · 0 failed · 0 cancelled · 1 restored');
  });

  it('previews that failed without Google Photos come once a Google Photos tab answers, for this group and the next', async () => {
    const fakes = new Fakes();
    fakes.noPhotosTab = true;
    const { review, view } = await opened(fakes);
    expect(view().group!.tiles.map((t) => t.error)).toEqual(Array(3).fill('Preview unavailable: open Google Photos'));
    // Google Photos is opened, but nothing says so yet: a failed preview is not asked for again on its own, not even by +.
    fakes.noPhotosTab = false;
    const asked = fakes.previewSizes.length;
    review.resize(1);
    await settle();
    expect(fakes.previewSizes.length).toBe(asked);
    // The page learns that a tab signed in to the account answers.
    review.photosReachable();
    await settle();
    expect(view().group!.tiles.map((t) => [t.imageUrl !== null, t.error])).toEqual(Array(3).fill([true, null]));
    // The next group's previews came too, so deciding doesn't wait.
    review.keep();
    await settle();
    expect(view().group!.tiles.map((t) => [t.imageUrl !== null, t.error])).toEqual(Array(2).fill([true, null]));
    // With nothing failed, it asks for nothing.
    const after = fakes.previewSizes.length;
    review.photosReachable();
    await settle();
    expect(fakes.previewSizes.length).toBe(after);
  });

  it('says what went wrong in the trash queue, above the tabs: failed photos, failing restores, a stop, a queue that could not be read', async () => {
    const { review, view } = await opened(new Fakes());
    const problems = new QueueProblemsModel();
    const counts = { QUEUED: 2, FAILED: 3, RESTORE_REQUESTED: 1 };
    const status = { counts, waitingReason: null, checkingFirst: false, paused: false };
    review.setQueueStatus(status);
    problems.set({
      stopped: false, failed: 3, failedReason: 'Google Photos accepted the request, but the photo is not in its trash', restoreFailing: 1, restoreReason: 'network.', deletedForGood: 0,
    }, status);
    expect(problems.getView().lines).toEqual([
      '3 photos could not be moved to the trash (Google Photos accepted the request, but the photo is not in its trash).',
      '1 photo could not be restored from the trash yet; trying again (network).',
    ]);
    expect(view().queueText).not.toContain('deleted for good');

    // Undone after the user emptied Google Photos' trash: deleted for good, said plainly, not "restored".
    const emptied = { counts: { COMPLETED: 1, RESTORED: 1, DELETED_FOR_GOOD: 2 }, waitingReason: null, checkingFirst: false, paused: false };
    review.setQueueStatus(emptied);
    problems.set({ ...NO_QUEUE_PROBLEMS, deletedForGood: 2 }, emptied);
    expect(problems.getView().lines).toEqual([
      "2 photos whose trashing you undid were deleted for good from Google Photos' trash (it was emptied), so they can't be restored.",
    ]);
    expect(deletedForGoodText(1)).toBe("1 photo whose trashing you undid was deleted for good from Google Photos' trash (it was emptied), so it can't be restored.");
    expect(view().queueText).toMatch(/1 restored · 2 deleted for good, can't be restored$/);

    // Stopped at an answer from Google it can't use: the shared words, once (not again in Duplicates as why it waits).
    review.setQueueStatus({ counts, waitingReason: INCOMPATIBLE_TEXT, checkingFirst: false, paused: false }, true);
    problems.set({ ...NO_QUEUE_PROBLEMS, stopped: true }, status);
    expect(problems.getView().lines).toEqual([QUEUE_STOPPED_TEXT]);
    expect(QUEUE_STOPPED_TEXT).toContain(INCOMPATIBLE_TEXT);
    expect(view().queueWaitingText).toBeNull();

    // Not read: the counts last read stay, and the banner says they may be out of date; the next read clears it.
    problems.readFailed();
    expect(problems.getView().lines).toEqual([QUEUE_UNREADABLE_TEXT, QUEUE_STOPPED_TEXT]);
    expect(view().queueText).toContain('3 failed');
    const waiting = { counts: { QUEUED: 1 }, waitingReason: 'Waiting: no library scan.', checkingFirst: false, paused: false };
    review.setQueueStatus(waiting);
    problems.set(NO_QUEUE_PROBLEMS, waiting);
    expect(problems.getView().lines).toEqual([]);
    expect(view().queueWaitingText).toBe('Waiting: no library scan.');
  });

  it('while the queue checks for new photos first, the banner says how many photos wait and to keep Google Photos open, once', async () => {
    const { review, view } = await opened(new Fakes());
    const problems = new QueueProblemsModel();
    const checking = { counts: { QUEUED: 3, COMPLETED: 1 }, waitingReason: CHECKING_FIRST_TEXT, checkingFirst: true, paused: false };
    review.setQueueStatus(checking);
    problems.set(NO_QUEUE_PROBLEMS, checking);
    expect(problems.getView().lines).toEqual([checkingFirstText(3)]);
    expect(checkingFirstText(3)).toBe("Checking for new photos before moving 3 photos to the trash. Keep Google Photos open until they're in the trash.");
    // Not again inside Duplicates.
    expect(view().queueWaitingText).toBeNull();
    // Once the check is done and they are sent, the line goes.
    const sent = { counts: { COMPLETED: 4 }, waitingReason: null, checkingFirst: false, paused: false };
    review.setQueueStatus(sent);
    problems.set(NO_QUEUE_PROBLEMS, sent);
    expect(problems.getView().lines).toEqual([]);
  });

  it('a failed undo says so and leaves the review usable', async () => {
    const fakes = new Fakes();
    fakes.undoError = new Error('database closed');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { review, view } = await opened(fakes);
    review.undo();
    await settle();
    expect(view().notice).toMatchObject({ text: ACTION_FAILED, tone: 'negative' });
    expect(view().workingText).toBeNull();
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it('says how many groups are left as they change, for the popup; nothing while the groups are blocked', async () => {
    const fakes = new Fakes();
    const { review } = await opened(fakes);
    expect(fakes.groupsLeftReported).toEqual([2]);
    review.keep();
    await settle();
    expect(fakes.groupsLeftReported).toEqual([2, 1]);
    review.undo();
    await settle();
    expect(fakes.groupsLeftReported.at(-1)).toBe(2);

    const blocked = new Fakes();
    blocked.blocked = 'SCAN_UNFINISHED';
    await opened(blocked);
    expect(blocked.groupsLeftReported).toEqual([]);
  });
});

describe('kept photos in Duplicates', () => {
  const withKept = (by: KeptBy) => {
    const fakes = new Fakes();
    fakes.pending = [group('g3', member('a', 'KEEPER'), member('k', 'REFERENCE', { protectionReasons: ['KEPT_BY_YOU'], reasons: ['Protected: kept by you'] }), member('b', 'PROPOSED'))];
    fakes.kept.set(mk('k'), by);
    return fakes;
  };

  it('shows a kept photo as kept, and clicking it says so with Stop keeping instead of selecting it', async () => {
    const { review, view } = await opened(withKept('clutter'));
    expect(view().group!.tiles[1]!.label).toBe('KEEP · kept by you');
    expect(view().keptNote).toBeNull();
    review.tileClicked(mk('k'));
    expect(view().keptNote).toEqual({ text: KEPT_NOTE, buttonText: 'Stop keeping' });
    expect(view().group!.selectionText).toMatch(/^1 of 3 photos selected/);
    review.dismissKeptNote();
    expect(view().keptNote).toBeNull();
  });

  it('says it is the last copy of its moment when it was kept because the others were trashed', async () => {
    const { review, view } = await opened(withKept('leftBehind'));
    review.tileClicked(mk('k'));
    expect(view().keptNote!.text).toBe(`${KEPT_NOTE} ${LAST_COPY_NOTE}`);
  });

  it('Stop keeping lifts the keep, tells the other tabs, and the photo can then be selected for the trash', async () => {
    const { review, fakes, view } = await opened(withKept('duplicatesKeep'));
    let heard = 0;
    review.onDecisionsChanged(() => heard++);
    review.tileClicked(mk('k'));
    review.stopKeeping();
    await settle();
    expect(fakes.stoppedKeeping).toEqual([['g3', 'k']]);
    expect(heard).toBe(1);
    expect(view().keptNote).toBeNull();
    expect(view().notice!.text).toBe('You no longer keep this photo: it can be selected for the trash.');
    expect(view().group!.tiles[1]).toMatchObject({ selectable: true });
    review.tileClicked(mk('k'));
    expect(view().group!.selectionText).toMatch(/^2 of 3 photos selected/);
  });
});

describe('a long run of shots in one group', () => {
  it('gets every preview, only so many at once, and none is dropped for another while the group shows', async () => {
    let [now, most] = [0, 0];
    class Slow extends Fakes {
      override async preview(thumbUrl: string, sizePx: number) {
        most = Math.max(most, ++now);
        await settle();
        now--;
        return super.preview(thumbUrl, sizePx);
      }
    }
    const fakes = new Slow();
    const keys = Array.from({ length: 150 }, (_, i) => `s${i}`);
    const next = Array.from({ length: 40 }, (_, i) => `n${i}`);
    fakes.pending = [
      group('long', ...keys.map((k, i) => member(k, i === 0 || i === 100 ? 'KEEPER' : 'PROPOSED'))),
      group('next', ...next.map((k, i) => member(k, i === 0 ? 'KEEPER' : 'PROPOSED'))),
    ];
    const { review, view } = await opened(fakes);
    await vi.waitFor(() => expect(fakes.previewSizes.length).toBe(150 + 12)); // and the next group's first ones
    await settle();
    expect(most).toBeLessThanOrEqual(24);
    expect(view().group!.tiles.filter((t) => t.imageUrl === null)).toEqual([]);
    expect(view().group!.selectionText).toBe('148 of 150 photos selected for the trash');
    // Both keepers stay, wherever they are in the group.
    expect(view().group!.tiles.filter((t) => t.label === 'KEEP (recommended)').map((t) => t.mediaKey)).toEqual(['s0', 's100']);
    // The rest of the next group comes once it is on.
    review.approve();
    await vi.waitFor(() => expect(view().group!.id).toBe('next'));
    await vi.waitFor(() => expect(view().group!.tiles.filter((t) => t.imageUrl === null)).toEqual([]));
  });
});
