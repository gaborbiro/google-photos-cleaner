// The Categories tab's model with a made-up library: the list and its folds, a review page (selection, Keep,
// the confirm and its "least sure" question, Undo), "Trashed from here" with Restore, protected photos, and what it
// tells the other tabs and the usage statistics.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as usage from '../../src/app/shared/usageClient';
import { CategoriesModel, RECENTLY_TRASHED, trashedFromHereId, FEW, SAMPLE_SHOWN, type Batch, type CategoriesDeps, type CategoriesLibrary, type CategoriesPhoto, type PlaceInfo, type ProtectionReason } from '../../src/app/categories/categoriesModel';
import type { Choice, NewChoice } from '../../src/app/categories/choices';
import { keptPhotos } from '../../src/app/shared/kept';
import { HARD_TO_SAY, type Place } from '../../src/app/categories/places';
import { memorySizeMemory } from '../../src/app/shared/photoSize';
import { SourceError } from '../../src/app/scan/source';
import { ALL_PROTECTED } from '../../src/app/shared/preferences';
import { dk, mk } from './fakes';
import type { MediaKey } from '../../src/shared/ids';

const NOW = new Date(2026, 11, 4, 12).getTime();
const DAY = 86_400_000;
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const PLACES: PlaceInfo[] = [
  { id: 'receipts', label: 'Receipts', about: 'Receipts and invoices.', kind: 'clutter' },
  { id: 'parking', label: 'Parking signs', about: 'Where you parked.', kind: 'clutter' },
  { id: 'people', label: 'People', about: 'Friends and family.', kind: 'keep' },
  { id: 'food', label: 'Food', about: 'Meals and drinks.', kind: 'neutral' },
  { id: 'screenshots', label: 'Screenshots', about: 'Pictures of a screen.', kind: 'tag' },
  { id: HARD_TO_SAY, label: 'Hard to say', about: 'Nothing clear.', kind: 'hard' },
];

interface Spec { category: string; count: number; tags?: string[] }
/**
 * The made-up library: 30 receipts (r-0 surest … r-29 least sure; r-1 in an album, r-2 a favourite while favourites
 * are unprotected), 3 parking signs, 25 people, 4 food, 2 hard to say. r-0 and r-5 are screenshots too.
 */
/** Each category's photo keys: r-0, k-0 (parking), p-0 (people), f-0, h-0. */
const PREFIXES: Record<string, string> = { receipts: 'r', parking: 'k', people: 'p', food: 'f', [HARD_TO_SAY]: 'h' };
const SPECS: Spec[] = [{ category: 'receipts', count: 30 }, { category: 'parking', count: 3 }, { category: 'people', count: 25 }, { category: 'food', count: 4 }, { category: HARD_TO_SAY, count: 2 }];

class FakeCategories {
  photos = new Map<MediaKey, CategoriesPhoto>();
  places: Place[] = [];
  approved = new Set<string>();
  choices: Choice[] = [];
  batches: Batch[] = [];
  scanOutOfDate = false;
  blocked: CategoriesLibrary['blocked'] = null;
  /** Photos made protected since the page opened: left out of a trashing. */
  protectedNow = new Set<string>();
  failChoices = false;
  /** No Google Photos tab: every thumbnail fails as it does then. */
  noPhotosTab = false;
  sorts = 0;
  /** The moments of near-duplicates, and how often they were read. */
  moments: string[][] = [];
  momentReads = 0;
  /** How often the library was read. */
  loads = 0;
  /** Each read's [reuseAnalysis]: whether it used the analysed photos read before. */
  reuses: boolean[] = [];
  failLoad = false;
  trashCalls: { place: string; keys: string[] }[] = [];
  /** Each batch's photos, so undoing it takes them out of the trash queue as the real store does. */
  batchKeys = new Map<number, string[]>();
  /** A seeded generator (mulberry32), so a "random" sample is the same in every run. */
  private seed = 1;
  random = () => {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  constructor(specs: Spec[] = SPECS) {
    for (const spec of specs) {
      const prefix = PREFIXES[spec.category]!;
      for (let i = 0; i < spec.count; i++) {
        const key = `${prefix}-${i}`;
        const status = key === 'r-1' ? 'protected' : 'trashable';
        const protectedBy: ProtectionReason[] = key === 'r-1' ? ['IN_ALBUM'] : [];
        const unprotected: ProtectionReason[] = key === 'r-2' ? ['FAVOURITE'] : [];
        this.photos.set(mk(key), {
          mediaKey: mk(key), dedupKey: dk(`d-${key}`), takenAtMs: new Date(2026, 0, 1 + i, 12).getTime(), takenOffsetMs: null, thumbUrl: `thumb:${key}`,
          vector: Float32Array.from([i, 1]), faces: [], status, protectedBy, unprotected, approved: false, googleScreenshot: false,
          quality: { sharpness: 500, brightness: 120, clippedDark: 0, clippedBright: 0, width: 512, height: 384 },
        });
        const tags = key === 'r-0' || key === 'r-5' ? [{ id: 'screenshots', sureness: 0.5 - i / 100, closest: 'a screenshot' }] : [];
        this.places.push({ mediaKey: mk(key), category: { id: spec.category, sureness: 1 - i / 100, closest: `a ${spec.category}` }, tags });
      }
    }
  }

  library(): CategoriesLibrary {
    const photos = new Map([...this.photos].map(([k, p]) => [k, { ...p, approved: this.approved.has(k) }]));
    return { blocked: this.blocked, scanOutOfDate: this.scanOutOfDate, photos, photosInLibrary: photos.size + 6, protection: ALL_PROTECTED, kept: keptPhotos([], this.choices) };
  }

  deps(): CategoriesDeps {
    return {
      places: PLACES,
      listVersion: 'list-1',
      loadLibrary: async (reuseAnalysis = false) => {
        this.loads++;
        this.reuses.push(reuseAnalysis);
        if (this.failLoad) throw new Error('disk gone');
        return this.library();
      },
      sort: async (photos) => {
        this.sorts++;
        const keys = new Set(photos.map((p) => p.mediaKey));
        return this.places.filter((p) => keys.has(p.mediaKey));
      },
      moments: async () => {
        this.momentReads++;
        return this.moments.map((m) => m.map(mk));
      },
      recordChoices: async (choices: NewChoice[]) => {
        if (this.failChoices) throw new Error('disk full');
        for (const c of choices) this.choices.push({ ...c, id: this.choices.length + 1, account: 'a' } as Choice);
      },
      trash: async (place, keys) => {
        this.trashCalls.push({ place: place.id, keys });
        const ok = (k: MediaKey) => this.photos.get(k)?.status === 'trashable' && !this.approved.has(k) && !this.protectedNow.has(k);
        const queued = keys.filter(ok);
        const leftOut = keys.filter((k) => !ok(k));
        if (queued.length === 0) return { queued, leftOut, decisionId: null };
        for (const k of queued) this.approved.add(k);
        const decisionId = this.batches.length + 1;
        this.batchKeys.set(decisionId, queued);
        this.batches.unshift({ decisionId, place: place.id, label: place.label, photos: queued.length, atMs: NOW, undone: false, restoring: 0, restored: 0, cancelled: 0, deletedForGood: 0 });
        return { queued, leftOut, decisionId };
      },
      undoBatch: async (decisionId) => {
        const batch = this.batches.find((b) => b.decisionId === decisionId);
        if (!batch || batch.undone) return false;
        batch.undone = true;
        batch.restoring = batch.photos;
        for (const k of this.batchKeys.get(decisionId) ?? []) this.approved.delete(k);
        return true;
      },
      batches: async () => this.batches.map((b) => ({ ...b })),
      embedQuery: async () => Float32Array.from([1, 0]),
      preview: async (thumbUrl) => {
        if (this.noPhotosTab) throw new SourceError('NO_PHOTOS_TAB', 'no Photos tab');
        return `data:${thumbUrl}`;
      },
      sizeMemory: memorySizeMemory(),
      now: () => NOW,
      random: () => this.random(),
    };
  }
}

let events: unknown[] = [];
beforeEach(() => {
  events = [];
  vi.spyOn(usage, 'emitUsage').mockImplementation((event) => void events.push(event));
});
afterEach(() => { vi.restoreAllMocks(); });

async function opened(specs: Spec[] = SPECS) {
  const fake = new FakeCategories(specs);
  const model = new CategoriesModel(fake.deps());
  model.start();
  await settle();
  return { fake, model, view: () => model.getView() };
}

/** The review page's photos as the grid draws them. */
const tiles = (model: CategoriesModel) => Array.from({ length: model.getView().page!.count }, (_, i) => model.tileAt(i));

describe('the list', () => {
  it('clutter first, largest first, small ones under "A few more", Hard to say last; tags as chips', async () => {
    const { view, fake, model } = await opened();
    expect(view().workingText).toBeNull();
    expect(fake.sorts).toBe(1);
    const { clutter, other } = view();
    expect(clutter!.title).toBe('Probably clutter');
    expect(clutter!.folds.map((f) => [f.name, f.countText])).toEqual([['Receipts', '30 photos · 1 protected'], ['A few more', '1 category · 3 photos']]);
    expect(other!.folds.map((f) => f.name)).toEqual(['People', 'A few more', 'Hard to say']);
    expect(view().chips).toEqual([{ id: 'screenshots', text: 'Screenshots · 2' }]);
    expect(view().coverageText).toBe('6 photos aren’t sorted yet. Resume the scan from the Scan tab whenever you like, to sort them.');
    expect(view().stillLookingText).toBeNull();
    // While the analysis runs the note is a quiet "still looking" (drawn with a spinner) instead.
    model.setAnalysing(true);
    expect(view().stillLookingText).toBe('Still scanning your photos, more may turn up.');
    expect(view().coverageText).toBeNull();
    model.setAnalysing(false);
    expect(view().coverageText).toBe('6 photos aren’t sorted yet. Resume the scan from the Scan tab whenever you like, to sort them.');
    expect(FEW).toBe(20);
  });

  it('the arrows step through the folds; → opens one with its surest and least sure photos; ← closes it', async () => {
    const { model, view } = await opened();
    expect(view().clutter!.folds[0]!.focused).toBe(true);
    model.listOpen();
    const receipts = view().clutter!.folds[0]!;
    expect(receipts.open).toBe(true);
    expect(receipts.previews.map((r) => [r.label, r.tiles.map((t) => t.mediaKey)])).toEqual([
      ['Surest', ['r-0', 'r-1', 'r-2', 'r-3', 'r-4', 'r-5', 'r-6', 'r-7']],
      ['Least sure, worth a look', ['r-29', 'r-28', 'r-27', 'r-26', 'r-25', 'r-24', 'r-23', 'r-22', 'r-21', 'r-20']],
    ]);
    await settle();
    expect(view().clutter!.folds[0]!.previews[0]!.tiles[0]!.imageUrl).toBe('data:thumb:r-0');
    model.listMove(1);
    model.listOpen(); // A few more
    expect(view().clutter!.folds[1]!.folds.map((f) => f.name)).toEqual(['Parking signs']);
    model.listMove(1);
    expect(view().clutter!.folds[1]!.folds[0]!.focused).toBe(true);
    model.listClose(); // inside A few more: closes it
    expect(view().clutter!.folds[1]!).toMatchObject({ open: false, focused: true });
    model.listMove(-1);
    model.listClose();
    expect(view().clutter!.folds[0]!.open).toBe(false);
  });

  it('Hard to say shows a random sample, not its surest and least sure: the same while open, drawn again when reopened', async () => {
    const { model, view } = await opened(SPECS.map((s) => (s.category === HARD_TO_SAY ? { ...s, count: 30 } : s)));
    const hard = () => view().other!.folds.find((f) => f.id === HARD_TO_SAY)!;
    model.toggleFold(HARD_TO_SAY);
    const rows = hard().previews;
    expect(rows.map((r) => r.label)).toEqual(['A random sample']);
    const sample = rows[0]!.tiles.map((t) => t.mediaKey);
    expect(sample).toHaveLength(SAMPLE_SHOWN);
    expect(new Set(sample).size).toBe(SAMPLE_SHOWN);
    expect(sample.every((k) => k.startsWith('h-'))).toBe(true);
    expect(sample).not.toEqual(Array.from({ length: SAMPLE_SHOWN }, (_, i) => `h-${i}`));
    expect(sample.some((k) => Number(k.slice(2)) >= SAMPLE_SHOWN)).toBe(true);

    model.listMove(-1);
    expect(hard().previews[0]!.tiles.map((t) => t.mediaKey)).toEqual(sample);

    model.toggleFold(HARD_TO_SAY);
    expect(hard().previews).toEqual([]);
    model.toggleFold(HARD_TO_SAY);
    expect(hard().previews[0]!.tiles.map((t) => t.mediaKey)).not.toEqual(sample);
  });

  it('Review opens a fold in a tab of its own; the Clutter tab comes back to it, the page staying open, and Esc never leaves it', async () => {
    const { model, view } = await opened();
    expect(view().pageTabs).toEqual([]);
    model.openReview('people');
    expect(view().page).toMatchObject({ id: 'people', title: 'People', count: 25 });
    expect(view().pageTabs).toEqual([{ id: 'people', text: 'People', selected: true, opening: 1 }]);
    // Esc with nothing to cancel or close stays on the page (the user, 2026-12-07: the tabs go back, not Esc).
    model.escape();
    expect(view().page).toMatchObject({ id: 'people' });
    model.showList();
    expect(view().page).toBeNull();
    expect(view().pageTabs.map((t) => [t.text, t.selected])).toEqual([['People', false]]);
    expect(view().other!.folds[0]!).toMatchObject({ name: 'People', focused: true });
    expect(events.filter((e) => (e as { name: string }).name === 'category_reviewed')).toEqual([]);
    // Closing its tab says how the page went.
    model.closePage('people');
    expect(view().pageTabs).toEqual([]);
    expect(events).toContainEqual({ name: 'category_reviewed', params: { category: 'people', verdict: 'keep', size_bucket: '20_99', set_aside: 'none', set_aside_place: 'none', trashed: 'none', least_sure_question: 'not_asked' } });
  });
});

describe('what the shown tab offers (categories_ready)', () => {
  const ready = () => events.filter((e) => (e as { name: string }).name === 'clutter_ready');

  it('says once per showing whether there is clutter to clean, never while the tab is hidden', async () => {
    const { model } = await opened();
    expect(ready()).toEqual([]); // sorted, but not shown
    model.setUsageActive(true);
    expect(ready()).toEqual([{ name: 'clutter_ready', params: { state: 'usable' } }]);
    model.listMove(1); // more drawing while shown says nothing new
    expect(ready()).toHaveLength(1);
    model.setUsageActive(false);
    model.setUsageActive(true);
    expect(ready()).toHaveLength(2);
  });

  it('shown while still reading, it waits for the sorted list', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.setUsageActive(true);
    model.start();
    expect(ready()).toEqual([]);
    await settle();
    expect(ready()).toEqual([{ name: 'clutter_ready', params: { state: 'usable' } }]);
  });

  it('empty when no "Probably clutter" category has photos, however many others do', async () => {
    const { model } = await opened(SPECS.filter((s) => s.category !== 'receipts' && s.category !== 'parking'));
    model.setUsageActive(true);
    expect(ready()).toEqual([{ name: 'clutter_ready', params: { state: 'empty' } }]);
  });

  it('blocked when the photos cannot be sorted yet', async () => {
    const fake = new FakeCategories();
    fake.blocked = 'NOT_SCANNED';
    const model = new CategoriesModel(fake.deps());
    model.start();
    await settle();
    model.setUsageActive(true);
    expect(ready()).toEqual([{ name: 'clutter_ready', params: { state: 'blocked' } }]);
  });
});

describe('the tabs of the open categories', () => {
  it('each open page keeps its selection, order and outline while another shows; opening one again brings it to the front', async () => {
    const { model, view } = await opened();
    model.openReview('people');
    model.tileClicked(2);
    model.markSelected(); // and its marks
    model.setSort('newest');
    model.openReview('receipts');
    expect(view().page).toMatchObject({ id: 'receipts', sort: 'best' });
    model.showPage('people');
    expect(view().page).toMatchObject({ id: 'people', sort: 'newest', barText: '25 photos', trashButtonText: 'Trash marked (1)' });
    model.showList();
    expect(view().page).toBeNull();
    model.openReview('receipts'); // from the list again: the same page, not a second tab
    expect(view().pageTabs.map((t) => t.text)).toEqual(['People', 'Receipts']);
    expect(view().page!.id).toBe('receipts');
  });

  it('closing the tab showing brings up the one before it, or the list; closing another leaves the one showing', async () => {
    const { model, view } = await opened();
    model.openReview('people');
    model.openReview('food');
    model.openReview('receipts');
    model.closePage('food');
    expect(view().page!.id).toBe('receipts');
    model.closePage('receipts');
    expect(view().page!.id).toBe('people');
    model.closePage('people');
    expect(view().page).toBeNull();
    expect(view().pageTabs).toEqual([]);
  });

  it('a page closed and opened again is a new tab, numbered on from the last; the list is 0', async () => {
    const { model, view } = await opened();
    expect(view().shownOpening).toBe(0);
    model.openReview('people');
    model.openReview('receipts');
    expect(view().pageTabs.map((t) => t.opening)).toEqual([1, 2]);
    expect(view().shownOpening).toBe(2);
    model.showPage('people');
    expect(view().shownOpening).toBe(1); // showing a tab again keeps its number
    model.closePage('people');
    model.openReview('people');
    expect(view().pageTabs.map((t) => [t.text, t.opening])).toEqual([['Receipts', 2], ['People', 3]]);
    model.showList();
    expect(view().shownOpening).toBe(0);
  });

  it('a question left unanswered is cancelled when another tab shows; nothing is trashed', async () => {
    const { model, view, fake } = await opened();
    model.openReview('parking');
    model.selectAll();
    model.markSelected();
    model.approve();
    expect(view().page!.confirm).not.toBeNull();
    model.showList();
    model.showPage('parking');
    expect(view().page!.confirm).toBeNull();
    expect(fake.trashCalls).toEqual([]);
  });

  it('a trashing on one page takes its photos off the other open pages (a tag shares photos with categories)', async () => {
    const { model, fake } = await opened();
    model.openReview('screenshots');
    expect(tiles(model).map((t) => t.mediaKey)).toEqual(['r-0', 'r-5']);
    model.openReview('receipts');
    model.rangeShown(0, 29);
    model.selectAll();
    model.markSelected();
    model.approve();
    model.enter();
    await settle();
    expect(fake.trashCalls[0]!.keys).toContain('r-0');
    model.showPage('screenshots');
    expect(tiles(model)).toEqual([]);
  });
});

describe('a clutter page', () => {
  /** The selected photos, in the page's order. */
  const selected = (model: CategoriesModel) => tiles(model).filter((t) => t.selected).map((t) => t.mediaKey);

  it('opens with nothing selected (the user, 2026-12-07); a click selects one photo, and a protected one says why', async () => {
    const { model, view } = await opened();
    model.openReview('receipts');
    expect(view().page).toMatchObject({ barText: '30 photos · 1 protected', trashButtonText: 'Trash marked (0)', kindNote: null, sort: 'best' });
    const all = tiles(model);
    expect(all.map((t) => t.mediaKey)).toEqual(Array.from({ length: 30 }, (_, i) => `r-${i}`));
    expect(selected(model)).toEqual([]);
    expect(all[1]).toMatchObject({ status: 'protected' });
    expect(all[0]).toMatchObject({ status: 'trashable', badges: ['Screenshots'], link: 'https://photos.google.com/photo/r-0' });
    model.tileClicked(1);
    expect(view().protectedNote).toEqual({ text: 'This photo is protected because it’s in an album. To trash it, turn off album protection in Settings.', settings: true, stopKeeping: null });
    expect(selected(model)).toEqual(['r-1']); // selected, so H can act on it; D never trashes it
    expect(model.tileAt(1)).toMatchObject({ selected: true, trash: false, note: null });
    model.markSelected(); // never marked for the trash
    expect(view().notice!.text).toBe('None of the selected photos can be trashed: they are protected or kept.');
    expect(model.tileAt(1)).toMatchObject({ selected: true, trash: false, note: null });
    expect(view().page!.trashButtonText).toBe('Trash marked (0)');
    model.dismissProtectedNote();
    expect(view().protectedNote).toBeNull();
    model.tileClicked(4);
    expect(selected(model)).toEqual(['r-4']);
    // Selected only: the plain outline, nothing for the trash yet.
    expect(model.tileAt(4)).toMatchObject({ selected: true, trash: false, note: null });
    expect(view().page!.trashButtonText).toBe('Trash marked (0)');
    expect(view().protectedNote).toBeNull();
  });

  it('clicks select as in Search: Ctrl/Cmd adds or removes, Shift selects a range, blank space clears; A takes every photo that can be trashed', async () => {
    const { model, view } = await opened();
    model.openReview('receipts');
    model.tileClicked(2);
    model.tileClicked(5, false, true);
    expect(selected(model)).toEqual(['r-2', 'r-5']);
    model.tileClicked(2, false, true);
    expect(selected(model)).toEqual(['r-5']);
    model.tileClicked(7, true); // from the photo last clicked, r-2
    expect(selected(model)).toEqual(['r-2', 'r-3', 'r-4', 'r-5', 'r-6', 'r-7']);
    model.tileClicked(10, false, true);
    model.tileClicked(12, true, true);
    expect(selected(model)).toEqual(['r-2', 'r-3', 'r-4', 'r-5', 'r-6', 'r-7', 'r-10', 'r-11', 'r-12']);
    expect(view().page).toMatchObject({ barText: '30 photos · 1 protected', trashButtonText: 'Trash marked (0)' });
    model.clearSelection();
    expect(selected(model)).toEqual([]);
    model.selectAll();
    expect(selected(model)).toHaveLength(29);
    expect(model.tileAt(1).selected).toBe(false); // protected: A leaves it
    model.selectAll();
    expect(selected(model)).toEqual([]);
  });

  it('K keeps the selected photo (saved, for every tab); K on it again stops keeping it', async () => {
    const { model, view, fake } = await opened();
    let told = 0;
    model.onDecisionsChanged(() => told++);
    model.openReview('receipts');
    model.tileClicked(3);
    model.keepSelected();
    expect(model.tileAt(3)).toMatchObject({ selected: false, kept: true, note: 'Kept by you', title: 'Kept by you: never offered for the trash, in any tab. Select it and press K to stop keeping it.' });
    expect(view().page).toMatchObject({ barText: '30 photos · 1 protected · 1 kept', trashButtonText: 'Trash marked (0)' });
    await settle();
    expect(fake.choices).toMatchObject([{ mediaKey: 'r-3', kind: 'keep', atMs: NOW, context: { tab: 'clutter', place: 'receipts', list: 'list-1', where: 'review' } }]);
    expect(told).toBe(1); // the other tabs read the kept photos again
    expect(model.tileAt(3).kept).toBe(true); // still kept, as read back with the library
    model.tileClicked(3);
    model.keepSelected();
    await settle();
    expect(model.tileAt(3)).toMatchObject({ kept: false, note: null });
    expect(fake.choices.map((c) => c.kind)).toEqual(['keep', 'unkeep']);
    expect(told).toBe(2);
  });

  it('K on several photos asks first, and keeps them at once; protected ones can be kept too', async () => {
    const { model, view, fake } = await opened();
    model.openReview('receipts');
    model.keepSelected();
    expect(view().notice!.text).toBe('Select the photos to keep first.');
    model.tileClicked(0);
    model.tileClicked(2, true); // r-0 to r-2; r-1 is protected
    model.keepSelected();
    expect(view().page!.confirm).toEqual({
      kind: 'keep',
      title: 'Keep these photos?',
      lines: ['Keep 3 photos? They won’t be offered for the trash again, in any tab. Nothing is trashed.'],
      leastSureUnseen: false,
      buttonText: 'Keep',
      className: 'confirm confirm-hide', // calm: nothing is trashed
      buttonClassName: 'primary',
    });
    model.cancel();
    await settle();
    expect(view().page!.confirm).toBeNull();
    expect(fake.choices).toEqual([]);
    model.keepSelected();
    model.enter();
    await settle();
    expect(tiles(model).slice(0, 3).map((t) => [t.kept, t.selected])).toEqual([[true, false], [true, false], [true, false]]);
    expect(fake.choices.map((c) => c.mediaKey)).toEqual(['r-0', 'r-1', 'r-2']);
    expect(view().notice!.text).toBe('3 photos kept: they won’t be offered for the trash again. Nothing was trashed.');
    expect(fake.trashCalls).toEqual([]);
    expect(events.filter((e) => (e as { name: string }).name === 'trash_confirmation')).toEqual([]);
    // All kept: K stops keeping them, without asking.
    model.tileClicked(0);
    model.tileClicked(2, true);
    model.keepSelected();
    expect(view().page!.confirm).toBeNull();
    await settle();
    expect(view().notice!.text).toBe('3 photos are no longer kept.');
    expect(tiles(model).slice(0, 3).map((t) => t.kept)).toEqual([false, false, false]);
  });

  it('a keep that could not be saved is undone on the page, and says so', async () => {
    const { model, view, fake } = await opened();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fake.failChoices = true;
    model.openReview('receipts');
    model.tileClicked(0);
    model.keepSelected();
    expect(model.tileAt(0).kept).toBe(true);
    await settle();
    expect(model.tileAt(0).kept).toBe(false);
    expect(view().notice!.text).toBe('That could not be saved, so nothing changed. Try again.');
  });

  it('a keep counts everywhere: its tags too; on the list it is counted apart, and Show puts the kept photos first', async () => {
    const { model, view } = await opened();
    model.openReview('receipts');
    model.tileClicked(5);
    model.keepSelected(); // r-5, a screenshot too
    await settle();
    model.closePage('receipts');
    expect(view().clutter!.folds[0]!.countText).toBe('29 photos · 1 protected · 1 kept');
    expect(view().chips).toEqual([{ id: 'screenshots', text: 'Screenshots · 1' }]);
    model.openReview('receipts');
    expect(view().page).toMatchObject({ count: 29, keptText: 'Kept: 1' });
    expect(tiles(model).map((t) => t.mediaKey)).not.toContain('r-5');
    model.showKept();
    expect(view().page).toMatchObject({ count: 30, keptText: null, showingKept: true });
    expect(model.tileAt(0)).toMatchObject({ mediaKey: 'r-5', kept: true, selected: false });
  });

  it('a photo kept in another tab is left out here as it opens; clicking it says why, and Stop keeping lets it be trashed', async () => {
    const fake = new FakeCategories();
    fake.choices.push({ id: 1, account: 'a', mediaKey: 'r-4', kind: 'keep', atMs: NOW - DAY, context: { tab: 'duplicates', groupId: 'g' } } as Choice);
    const model = new CategoriesModel(fake.deps());
    model.start();
    await settle();
    model.openReview('receipts');
    expect(model.getView().page).toMatchObject({ count: 29, keptText: 'Kept: 1' });
    model.showKept();
    expect(model.tileAt(0)).toMatchObject({ mediaKey: 'r-4', kept: true });
    model.tileClicked(0);
    expect(model.getView().protectedNote).toEqual({ text: 'You kept this photo, so it is never trashed. To trash it, press Stop keeping (or K).', settings: false, stopKeeping: 'Stop keeping' });
    model.stopKeepingNoted();
    await settle();
    expect(model.getView().protectedNote).toBeNull();
    expect(model.tileAt(0)).toMatchObject({ mediaKey: 'r-4', kept: false });
    expect(fake.choices.at(-1)).toMatchObject({ mediaKey: 'r-4', kind: 'unkeep', context: { tab: 'clutter', place: 'receipts' } });
    model.tileClicked(0);
    model.markSelected();
    expect(model.tileAt(0).trash).toBe(true);
  });

  it('a copy kept because the others of its moment were trashed says it is the last copy', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel({ ...fake.deps(), loadLibrary: async () => ({ ...fake.library(), kept: new Map([[mk('r-4'), 'leftBehind' as const]]) }) });
    model.start();
    await settle();
    model.openReview('receipts');
    model.showKept();
    model.tileClicked(0);
    expect(model.getView().protectedNote!.text).toBe('You kept this photo, so it is never trashed. It’s the last copy left of this moment. To trash it, press Stop keeping (or K).');
  });

  it('D asks first: how many, for how long they can be restored, and that the least sure are not looked at yet', async () => {
    const { model, view, fake } = await opened();
    model.openReview('receipts');
    model.approve();
    expect(view().notice!.text).toBe('Mark photos for the trash first: select them and press Space.');
    model.selectAll();
    model.markSelected();
    model.approve();
    expect(view().page!.confirm).toEqual({
      kind: 'trash',
      title: 'Move to the trash?',
      lines: ['Trash 29 photos from Receipts? They stay in Google Photos’ trash for 30 days, and you can restore them from here.', 'You haven’t looked at the least sure ones yet.', 'Includes 1 favourite (favourite protection is off).'],
      leastSureUnseen: true,
      buttonText: 'Trash anyway',
      className: 'confirm',
      buttonClassName: 'danger',
    });
    expect(fake.trashCalls).toEqual([]);
    // Show them: the end of the Best order, where the least sure are; once drawn, they count as seen.
    model.showLeastSure();
    expect(view().page).toMatchObject({ confirm: null, focusIndex: 29, barText: '30 photos · 1 protected', trashButtonText: 'Trash marked (29)' });
    model.rangeShown(18, 29);
    model.approve();
    expect(view().page!.confirm).toMatchObject({ leastSureUnseen: false, buttonText: 'Trash' });
    model.cancel();
    expect(view().page!.confirm).toBeNull();
    expect(fake.trashCalls).toEqual([]);
  });

  it('Space marks for the trash only the selected photos that can be; D trashes the marked ones, wherever the selection is', async () => {
    const { model, view, fake } = await opened();
    model.openReview('receipts');
    expect(view().page!.markState).toBeNull(); // nothing selected: Space's checkbox isn't shown (the user, 2026-12-07)
    model.tileClicked(4, true); // r-0 to r-4; r-1 is protected
    model.markSelected();
    expect(tiles(model).filter((t) => t.trash).map((t) => t.mediaKey)).toEqual(['r-0', 'r-2', 'r-3', 'r-4']);
    // Space's checkbox: ticked, as every selected photo that can be trashed is marked (r-1 can't be).
    expect(view().page!.markState).toBe('all');
    // A click elsewhere selects again, and the marks stay (the user, 2026-12-07).
    model.tileClicked(8);
    model.tileClicked(10, true, true); // Ctrl+Shift: another stretch, added to the selection
    expect(selected(model)).toEqual(['r-8', 'r-9', 'r-10']);
    expect(view().page!.markState).toBe('none');
    expect(tiles(model).filter((t) => t.trash).map((t) => t.mediaKey)).toEqual(['r-0', 'r-2', 'r-3', 'r-4']);
    model.markSelected();
    expect(view().page!.trashButtonText).toBe('Trash marked (7)');
    // Space again on photos all marked unmarks them; on a mix, it marks the rest.
    model.tileClicked(9);
    model.markSelected();
    expect(model.tileAt(9)).toMatchObject({ trash: false, note: null });
    model.tileClicked(10, true);
    expect(view().page!.markState).toBe('some'); // r-10 marked, r-9 not: half ticked, Space marks the rest
    model.markSelected();
    expect(view().page!.markState).toBe('all');
    expect(tiles(model).filter((t) => t.trash).map((t) => t.mediaKey)).toEqual(['r-0', 'r-2', 'r-3', 'r-4', 'r-8', 'r-9', 'r-10']);
    // A kept photo is unmarked: it is never trashed.
    model.tileClicked(0);
    model.keepSelected();
    expect(model.tileAt(0)).toMatchObject({ kept: true, trash: false });
    expect(view().page!.trashButtonText).toBe('Trash marked (6)');
    model.clearSelection();
    model.approve();
    expect(view().page!.confirm!.lines[0]).toBe('Trash 6 photos from Receipts? They stay in Google Photos’ trash for 30 days, and you can restore them from here.');
    model.enter();
    await settle();
    expect(fake.trashCalls.map((c) => c.keys)).toEqual([['r-2', 'r-3', 'r-4', 'r-8', 'r-9', 'r-10']]);
    expect(selected(model)).toEqual([]); // as after Search's sweep
    expect(view().page!.trashButtonText).toBe('Trash marked (0)');
  });

  it('Space with nothing selected says what to do', async () => {
    const { model, view } = await opened();
    model.openReview('receipts');
    model.markSelected();
    expect(view().notice!.text).toBe('Select photos first, then press Space to mark them for the trash.');
  });

  it('Enter trashes what is selected, in one batch; the page and the other tabs lose them; Undo brings them back', async () => {
    const { model, view, fake } = await opened();
    let told = 0;
    model.onDecisionsChanged(() => told++);
    model.openReview('receipts');
    model.tileClicked(3);
    model.keepSelected(); // kept: stays
    model.rangeShown(0, 29);
    model.selectAll();
    model.markSelected();
    model.approve();
    model.enter();
    await settle();
    expect(fake.trashCalls).toHaveLength(1);
    expect(fake.trashCalls[0]!.place).toBe('receipts');
    expect(fake.trashCalls[0]!.keys).toHaveLength(28);
    expect(fake.trashCalls[0]!.keys).not.toContain('r-1'); // protected
    expect(fake.trashCalls[0]!.keys).not.toContain('r-3'); // kept
    expect(told).toBe(2); // the keep (a keep is news to the other tabs too), then the trashing
    expect(view().page).toMatchObject({ count: 2, trashed: { text: 'Moved 28 photos from Receipts to the trash. You can restore them from the Clutter list for 30 days.', canUndo: true } });
    expect(tiles(model).map((t) => t.mediaKey)).toEqual(['r-1', 'r-3']);
    model.undoTrash();
    await settle();
    expect(fake.batches[0]!.undone).toBe(true);
    expect(view().page!.trashed).toMatchObject({ canUndo: false, text: 'Undone: the photos are back here, and any already in Google Photos’ trash are being restored.' });
    // They are back on the page, not selected (nothing is after a trashing); the kept one stays, labelled.
    expect(view().page!.count).toBe(30);
    expect(selected(model)).toEqual([]);
    expect(tiles(model).find((t) => t.mediaKey === 'r-3')).toMatchObject({ kept: true, selected: false, note: 'Kept by you' });
    expect(tiles(model).find((t) => t.mediaKey === 'r-4')!.note).toBeNull();
    expect(told).toBe(3);
    // The banner's ×: it goes, and nothing else changes.
    model.dismissTrashed();
    expect(view().page!.trashed).toBeNull();
    expect(view().page!.count).toBe(30);
  });

  it('closing the banner after trashing keeps the trashing, which can still be restored', async () => {
    const { model, fake, view } = await opened();
    model.openReview('receipts');
    model.rangeShown(0, 29);
    model.selectAll();
    model.markSelected();
    model.approve();
    model.enter();
    await settle();
    expect(view().page!.trashed).not.toBeNull();
    model.dismissTrashed();
    expect(view().page!.trashed).toBeNull();
    expect(fake.batches[0]!.undone).toBe(false); // closing is not undoing
    model.undoTrash(); // nothing to undo from: the banner is gone
    await settle();
    expect(fake.batches[0]!.undone).toBe(false);
    model.restore(fake.batches[0]!.decisionId);
    await settle();
    expect(fake.batches[0]!.undone).toBe(true);
  });

  it('Recently trashed, at the top of the list, holds every trashing still in Google’s trash; a category trashed empty leaves the list', async () => {
    const { model, view, fake } = await opened();
    expect(view().recentlyTrashed).toBeNull();
    model.openReview('parking');
    model.rangeShown(0, 2);
    model.selectAll();
    model.markSelected();
    model.approve();
    model.enter();
    await settle();
    // On the page, its trashings are behind the history icon, closed until clicked (the user, 2026-12-07).
    expect(view().page).toMatchObject({
      count: 0,
      history: {
        id: trashedFromHereId('parking'), title: 'Trashed from here', countText: '1 trashing · 3 photos can be restored', badge: '1',
        tooltip: 'Trashed from here: 1 trashing · 3 photos can be restored', open: false, batches: [],
      },
    });
    model.toggleHistory(trashedFromHereId('parking'));
    expect(view().page!.history).toMatchObject({ open: true, batches: [{ text: '3 photos · 4 Dec · restore until 3 Jan', canRestore: true }] });
    // Esc closes it, and then stays on the page.
    model.escape();
    expect(view().page!.history!.open).toBe(false);
    model.escape();
    expect(view().page).toMatchObject({ id: 'parking' });
    model.closePage('parking');
    // Its only small clutter category, so "A few more" is gone with it.
    expect(view().clutter!.folds.map((f) => f.id)).toEqual(['receipts']);

    // A tag's trashing joins it, newest first, each line named after where it came from.
    model.openReview('screenshots');
    model.rangeShown(0, 1);
    model.selectAll();
    model.markSelected();
    model.approve();
    model.enter();
    await settle();
    model.closePage('screenshots');
    expect(view().recentlyTrashed).toMatchObject({ id: RECENTLY_TRASHED, countText: '2 trashings · 5 photos can be restored', badge: '2', open: false, buttonClassName: 'history-button', batches: [] });
    // Behind the list's history icon: the arrows don't stop on it (the first stop is the first category), a click opens it.
    for (let i = 0; i < 10; i++) model.listMove(-1);
    expect(view().clutter!.folds[0]!).toMatchObject({ id: 'receipts', focused: true });
    model.toggleHistory(RECENTLY_TRASHED);
    expect(view().clutter!.folds[0]!.focused).toBe(true);
    expect(view().recentlyTrashed).toMatchObject({ open: true, buttonClassName: 'history-button open' });
    expect(view().recentlyTrashed!.batches).toEqual([
      { decisionId: 2, text: 'Screenshots · 2 photos · 4 Dec · restore until 3 Jan', canRestore: true },
      { decisionId: 1, text: 'Parking signs · 3 photos · 4 Dec · restore until 3 Jan', canRestore: true },
    ]);
    model.restore(1);
    await settle();
    expect(fake.batches.find((b) => b.decisionId === 1)!.undone).toBe(true);
    expect(view().recentlyTrashed).toMatchObject({ countText: '1 trashing · 2 photos can be restored', badge: '1' });
    expect(view().recentlyTrashed!.batches[1]!).toMatchObject({ text: 'Parking signs · 3 photos · 4 Dec · undone: restoring, 0 of 3 back in Google Photos so far', canRestore: false });
  });

  it('Recently trashed leaves once Google has emptied its trash of every trashing', async () => {
    const fake = new FakeCategories();
    fake.batches.push({ decisionId: 7, place: 'parking', label: 'Parking signs', photos: 3, atMs: NOW - 31 * 86_400_000, undone: false, restoring: 0, restored: 0, cancelled: 0, deletedForGood: 0 });
    const model = new CategoriesModel(fake.deps());
    model.start();
    await settle();
    expect(model.getView().recentlyTrashed).toBeNull();
  });
  it('photos protected since the page opened are left out, and the page says so', async () => {
    const { model, view, fake } = await opened();
    model.openReview('parking');
    fake.protectedNow.add('k-0');
    model.rangeShown(0, 2);
    model.selectAll();
    model.markSelected();
    model.approve();
    model.enter();
    await settle();
    expect(view().page!.trashed!.text).toBe('Moved 2 photos from Parking signs to the trash. You can restore them from the Clutter list for 30 days. 1 photo was left out: it is protected now, gone from the library or already in the trash queue.');
  });

  // Changed on 2026-12-08 at the owner's wish: D used to refuse. The trash queue checks for new photos first (trash.ts).
  it('a scan more than a day old: a batch is asked about and queued all the same, not refused', async () => {
    const { model, view, fake } = await opened();
    fake.scanOutOfDate = true;
    model.libraryChanged();
    await settle();
    // No warning (changed on 2026-12-09 at the owner's wish): the review tab's banner says so while photos wait.
    expect(view().blockedText).toBeNull();
    model.openReview('parking');
    model.selectAll();
    model.markSelected();
    model.approve();
    expect(view().page!.confirm).toMatchObject({ kind: 'trash' });
    model.enter();
    await settle();
    expect(fake.trashCalls).toMatchObject([{ place: 'parking' }]);
    expect(events).not.toContainEqual({ name: 'feature_blocked', params: { feature: 'clutter', reason: 'stale_scan' } });
  });

  it('leaving says how the page went, in buckets only', async () => {
    const { model } = await opened();
    model.openReview('receipts');
    model.focusEdge('last'); // selects r-29, the least sure
    model.keepSelected(); // set_aside counts the photos kept here (named before Keep replaced Doesn't belong)
    model.selectAll();
    model.markSelected();
    model.approve();
    model.enter(); // trash anyway
    await settle();
    model.closePage('receipts');
    expect(events).toContainEqual({ name: 'category_reviewed', params: { category: 'receipts', verdict: 'clutter', size_bucket: '20_99', set_aside: '1', set_aside_place: 'least_sure', trashed: 'some', least_sure_question: 'trash_anyway' } });
  });
});

describe('keep, neutral and Hard to say pages', () => {
  it('nothing is selected; clicks and A select; the confirm warns that these are not suggestions', async () => {
    const { model, view } = await opened();
    model.openReview('people');
    expect(view().page).toMatchObject({ barText: '25 photos', trashButtonText: 'Trash marked (0)', kindNote: 'Most people keep photos like these.' });
    model.approve();
    expect(view().notice!.text).toBe('Mark photos for the trash first: select them and press Space.');
    model.tileClicked(2);
    expect(model.tileAt(2).selected).toBe(true);
    model.markSelected();
    model.approve();
    expect(view().page!.confirm!.lines).toEqual(['Trash 1 photo from People? They stay in Google Photos’ trash for 30 days, and you can restore them from here.', 'Most people keep photos like these: check them before you trash them.']);
    model.cancel();
    model.selectAll();
    model.markSelected();
    expect(view().page!.trashButtonText).toBe('Trash marked (25)');
    model.markSelected();
    expect(view().page!.trashButtonText).toBe('Trash marked (0)');

    model.showList();
    model.openReview(HARD_TO_SAY);
    model.selectAll();
    model.markSelected();
    model.approve();
    expect(view().page!.confirm!.lines[1]).toBe('These aren’t suggestions: most people don’t trash photos like these.');
  });

  it('a tag page opens with nothing selected too, with their category in the caption', async () => {
    const { model, view } = await opened();
    model.openReview('screenshots');
    expect(view().page).toMatchObject({ count: 2, barText: '2 photos', trashButtonText: 'Trash marked (0)', kindNote: null });
    expect(model.tileAt(0)).toMatchObject({ mediaKey: 'r-0', badges: [], caption: expect.stringMatching(/ · Receipts$/) });
  });
});

describe('order and moving around', () => {
  it('Best, Least sure first, Newest and Oldest; Like sorts by a description and hides nothing', async () => {
    const { model, view } = await opened();
    model.openReview('food');
    const order = () => tiles(model).map((t) => t.mediaKey);
    expect(order()).toEqual(['f-0', 'f-1', 'f-2', 'f-3']);
    model.setSort('least');
    expect(order()).toEqual(['f-3', 'f-2', 'f-1', 'f-0']);
    model.setSort('newest');
    expect(order()).toEqual(['f-3', 'f-2', 'f-1', 'f-0']);
    model.setSort('oldest');
    expect(order()).toEqual(['f-0', 'f-1', 'f-2', 'f-3']);
    model.setLikeText('a big bowl');
    model.sortLike();
    await settle();
    // Vectors are [i, 1] against [1, 0]: the larger i, the more like.
    expect(view().page).toMatchObject({ sort: 'like', likeStatus: 'Most like “a big bowl” first; nothing is hidden.', count: 4 });
    expect(order()).toEqual(['f-3', 'f-2', 'f-1', 'f-0']);
  });

  it('the photos of a moment of near-duplicates are together, where the first of them is in each order (the user, 2026-12-18)', async () => {
    const fake = new FakeCategories();
    // r-3, r-9 and r-20 are near-duplicates, with p-4 (People: never brought onto the receipts' page); r-6 and r-7 another.
    fake.moments = [['r-20', 'p-4', 'r-3', 'r-9'], ['r-7', 'r-6']];
    const model = new CategoriesModel(fake.deps());
    model.start();
    await settle();
    model.openReview('receipts');
    const order = () => tiles(model).map((t) => t.mediaKey);
    const rest = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `r-${from + i}`);
    const best = ['r-0', 'r-1', 'r-2', 'r-3', 'r-9', 'r-20', 'r-4', 'r-5', 'r-6', 'r-7', 'r-8', ...rest(10, 19), ...rest(21, 29)];
    expect(order()).toEqual(best);
    model.setSort('least');
    const least = [...rest(21, 29).reverse(), 'r-20', 'r-9', 'r-3', ...rest(10, 19).reverse(), 'r-8', 'r-7', 'r-6', 'r-5', 'r-4', 'r-2', 'r-1', 'r-0'];
    expect(order()).toEqual(least);
    // Each photo is taken a day after the one before: Newest is Least sure's order here, Oldest Best's.
    model.setSort('newest');
    expect(order()).toEqual(least);
    model.setSort('oldest');
    expect(order()).toEqual(best);
    model.setLikeText('a receipt');
    model.sortLike();
    await settle();
    expect(order()).toEqual(least);
    // Read with the places, once: a trashing elsewhere moves nothing and reads them not again.
    fake.approved.add(mk('r-9'));
    model.libraryChanged();
    await settle();
    expect(order()).toEqual(least.filter((k) => k !== 'r-9'));
    expect(fake.momentReads).toBe(1);
    // The list's previews are about how sure it is: the surest and least sure photos, whatever their moments.
    model.closePage('receipts');
    model.toggleFold('receipts');
    expect(model.getView().clutter!.folds[0]!.previews.map((r) => r.tiles.map((t) => t.mediaKey))).toEqual([
      ['r-0', 'r-1', 'r-2', 'r-3', 'r-4', 'r-5', 'r-6', 'r-7'],
      ['r-29', 'r-28', 'r-27', 'r-26', 'r-25', 'r-24', 'r-23', 'r-22', 'r-21', 'r-20'],
    ]);
  });

  it('a new order fetches the thumbnails of the photos it brings on screen, without waiting for a scroll', async () => {
    const { model } = await opened();
    model.openReview('food');
    // The grid draws the first photo, and doesn't report again: its places haven't changed.
    model.rangeShown(0, 0);
    await settle();
    expect(model.tileAt(0)).toMatchObject({ mediaKey: 'f-0', imageUrl: 'data:thumb:f-0' });
    model.setLikeText('a big bowl');
    model.sortLike();
    await settle();
    expect(model.tileAt(0)).toMatchObject({ mediaKey: 'f-3', imageUrl: 'data:thumb:f-3' });
    model.closeLike();
    model.setSort('oldest');
    model.setSort('least');
    await settle();
    expect(model.tileAt(0)).toMatchObject({ mediaKey: 'f-3', imageUrl: 'data:thumb:f-3' });
    model.setSort('newest');
    await settle();
    // Nothing outside the drawn places is fetched.
    expect(model.tileAt(1)).toMatchObject({ mediaKey: 'f-2', imageUrl: null });
  });

  it('thumbnails that failed without Google Photos come once a Google Photos tab answers: on a review page, then in the list', async () => {
    const { model, view, fake } = await opened();
    fake.noPhotosTab = true;
    model.listOpen(); // Receipts' fold, with its previews
    model.openReview('food');
    model.rangeShown(0, 1);
    await settle();
    expect([model.tileAt(0).error, model.tileAt(1).error]).toEqual(['Preview unavailable: open Google Photos', 'Preview unavailable: open Google Photos']);
    fake.noPhotosTab = false;
    model.photosReachable();
    await settle();
    expect([model.tileAt(0), model.tileAt(1)]).toMatchObject([{ imageUrl: 'data:thumb:f-0', error: null }, { imageUrl: 'data:thumb:f-1', error: null }]);
    // The list's open fold had failed too, before the page opened; it is fetched again when the list comes back.
    model.showList();
    await settle();
    expect(view().clutter!.folds[0]!.previews[0]!.tiles[0]).toMatchObject({ imageUrl: 'data:thumb:r-0', error: null });
    // On the list itself: a fold opened without Google Photos fills once a tab answers.
    fake.noPhotosTab = true;
    model.listMove(1);
    model.listOpen(); // A few more
    model.listMove(1);
    model.listOpen(); // Parking signs
    await settle();
    const parking = () => view().clutter!.folds[1]!.folds[0]!.previews[0]!.tiles[0]!;
    expect(parking()).toMatchObject({ imageUrl: null, error: 'Preview unavailable: open Google Photos' });
    fake.noPhotosTab = false;
    model.photosReachable();
    await settle();
    expect(parking()).toMatchObject({ imageUrl: 'data:thumb:k-0', error: null });
  });

  it('the magnifier opens the Like box in place of the order; × closes it, emptied, back to the order before', async () => {
    const { model, view } = await opened();
    model.openReview('food');
    const order = () => tiles(model).map((t) => t.mediaKey);
    model.setSort('oldest');
    expect(view().page).toMatchObject({ likeOpen: false, sort: 'oldest' });
    model.openLike();
    expect(view().page).toMatchObject({ likeOpen: true, sort: 'oldest', likeText: '' });
    model.setLikeText('a big bowl');
    model.sortLike();
    await settle();
    expect(view().page).toMatchObject({ likeOpen: true, sort: 'like' });
    expect(order()).toEqual(['f-3', 'f-2', 'f-1', 'f-0']);
    model.closeLike();
    expect(view().page).toMatchObject({ likeOpen: false, sort: 'oldest', likeText: '', likeStatus: null, focusIndex: 0 });
    expect(order()).toEqual(['f-0', 'f-1', 'f-2', 'f-3']);

    // Esc closes the box, even with the cursor out of it after Enter; the next Esc stays on the page.
    model.openLike();
    model.setLikeText('a big bowl');
    model.sortLike();
    await settle();
    expect(view().page).toMatchObject({ likeOpen: true, sort: 'like' });
    model.escape();
    expect(view().page).toMatchObject({ likeOpen: false, sort: 'oldest' });
    model.escape();
    expect(view().page).toMatchObject({ id: 'food', likeOpen: false, sort: 'oldest' });

    // Enter on an empty box closes it too; opened and closed without sorting, the order stays as it was.
    model.setSort('least');
    model.openLike();
    model.sortLike();
    expect(view().page).toMatchObject({ likeOpen: false, sort: 'least' });
  });

  it('closing the Like box while the AI model is still working: its answer, when it comes, changes nothing', async () => {
    const fake = new FakeCategories();
    let answer!: (vector: Float32Array) => void;
    const model = new CategoriesModel({ ...fake.deps(), embedQuery: () => new Promise<Float32Array>((resolve) => { answer = resolve; }) });
    model.start();
    await settle();
    model.openReview('food');
    model.setSort('newest');
    model.openLike();
    model.setLikeText('a big bowl');
    model.sortLike();
    expect(model.getView().page).toMatchObject({ likeStatus: 'Getting the AI model ready (about 10–20 s the first time)…' });
    model.closeLike();
    expect(model.getView().page).toMatchObject({ likeOpen: false, likeStatus: null, sort: 'newest' });
    answer(Float32Array.from([1, 0]));
    await settle();
    expect(model.getView().page).toMatchObject({ likeOpen: false, likeStatus: null, sort: 'newest' });
    // And the box works again afterwards: nothing is still loading.
    model.openLike();
    expect(model.getView().page).toMatchObject({ likeOpen: true, likeStatus: null });
  });

  it('the Like box says how far the AI model has downloaded, then which words order the photos; a failure says so', async () => {
    const fake = new FakeCategories();
    let progress!: (fraction: number) => void;
    let answer!: (vector: Float32Array) => void;
    let fail!: (error: Error) => void;
    const model = new CategoriesModel({
      ...fake.deps(),
      embedQuery: (_text, onProgress) => new Promise<Float32Array>((resolve, reject) => { progress = onProgress; answer = resolve; fail = reject; }),
    });
    model.start();
    await settle();
    model.openReview('food');
    model.setSort('oldest');
    model.openLike();
    model.setLikeText('  a big bowl ');
    model.sortLike();
    expect(model.getView().page).toMatchObject({ likeOpen: true, likeStatus: 'Getting the AI model ready (about 10–20 s the first time)…', sort: 'oldest' });
    model.sortLike(); // Enter again while it works: nothing more starts
    progress(0.426);
    expect(model.getView().page!.likeStatus).toBe('Downloading the AI model (once): 42%');
    progress(1);
    expect(model.getView().page!.likeStatus).toBe('Getting the AI model ready (about 10–20 s the first time)…');
    answer(Float32Array.from([1, 0]));
    await settle();
    expect(model.getView().page).toMatchObject({ likeOpen: true, sort: 'like', likeText: '  a big bowl ', likeStatus: 'Most like “a big bowl” first; nothing is hidden.', focusIndex: 0 });

    // New words, and the AI model fails: the order stays, and the user is told.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    model.setLikeText('a dog');
    model.sortLike();
    fail(new Error('no graphics card'));
    await settle();
    expect(model.getView().notice).toMatchObject({ text: 'Sorting by description failed: the AI model could not be loaded.', tone: 'negative' });
    expect(model.getView().page).toMatchObject({ likeOpen: true, sort: 'like' });
    model.closeLike();
    expect(model.getView().page).toMatchObject({ likeOpen: false, sort: 'oldest', likeStatus: null });
  });

  it('arrows move the selection within the rows the grid measured, Shift extends it; Home and End select; Enter views the photo large', async () => {
    const { model, view } = await opened();
    model.openReview('receipts');
    model.columnsMeasured(5);
    const selected = () => tiles(model).filter((t) => t.selected).map((t) => t.mediaKey);
    model.focusMove(0, 1); // nothing selected: the first press selects the first photo, as in Search
    expect(selected()).toEqual(['r-0']);
    model.focusMove(0, 1);
    expect(view().page!.focusIndex).toBe(5);
    expect(selected()).toEqual(['r-5']);
    model.focusMove(1, 0, false, true);
    expect(selected()).toEqual(['r-5', 'r-6']);
    model.focusMove(-1, 0);
    expect(selected()).toEqual(['r-5']);
    model.focusMove(-1, 0); // the row's start: stays
    expect(view().page!.focusIndex).toBe(5);
    model.focusEdge('last');
    expect(view().page!.focusIndex).toBe(29);
    expect(selected()).toEqual(['r-29']);
    model.focusEdge('first');
    model.enter();
    await settle();
    expect(view().viewer).toMatchObject({ mediaKey: 'r-0', imageUrl: 'data:thumb:r-0', selectionText: 'Not marked for the trash', toggleText: 'Toggle trash', tone: 'neutral' });
    model.viewerToggle(); // Space: marked for the trash, as Space on the page
    expect(view().viewer).toMatchObject({ selectionText: 'Marked for the trash', tone: 'negative' });
    expect(view().page!.trashButtonText).toBe('Trash marked (1)');
    model.viewerToggle();
    expect(view().viewer!.selectionText).toBe('Not marked for the trash');
    model.viewerKeep(); // K: the photo shown is kept
    expect(view().viewer!.selectionText).toBe('Kept by you: not offered for the trash');
    model.viewerStep(1);
    expect(view().viewer!.mediaKey).toBe('r-1');
    model.viewerClose();
    expect(view().page!.focusIndex).toBe(1);
  });
});

describe('Trashed from here', () => {
  it('lists the page\'s batches with until when they can be restored; Restore brings one back', async () => {
    const { model, view, fake } = await opened();
    fake.batches = [
      { decisionId: 7, place: 'receipts', label: 'Receipts', photos: 12, atMs: NOW - 2 * DAY, undone: false, restoring: 0, restored: 0, cancelled: 0, deletedForGood: 0 },
      { decisionId: 6, place: 'receipts', label: 'Receipts', photos: 3, atMs: NOW - 70 * DAY, undone: false, restoring: 0, restored: 0, cancelled: 0, deletedForGood: 0 },
      { decisionId: 5, place: 'receipts', label: 'Receipts', photos: 4, atMs: NOW - 3 * DAY, undone: true, restoring: 1, restored: 3, cancelled: 0, deletedForGood: 0 },
      { decisionId: 4, place: 'people', label: 'People', photos: 1, atMs: NOW, undone: false, restoring: 0, restored: 0, cancelled: 0, deletedForGood: 0 },
    ];
    model.libraryChanged();
    await settle();
    model.openReview('receipts');
    // Closed until clicked, saying how much can still come back: only #7 (#6 was emptied by Google, #5 undone).
    expect(view().page!.history).toMatchObject({ title: 'Trashed from here', countText: '1 trashing · 12 photos can be restored', badge: '1', open: false, batches: [] });
    model.toggleHistory(trashedFromHereId('receipts'));
    const history = view().page!.history!.batches;
    expect(history.map((b) => [b.decisionId, b.canRestore])).toEqual([[7, true], [6, false], [5, false]]);
    expect(history[0]!.text).toMatch(/^12 photos · .+ · restore until .+$/);
    expect(history[1]!.text).toMatch(/Google Photos has emptied its trash$/);
    expect(history[2]!.text).toMatch(/undone: restoring, 3 of 4 back in Google Photos so far$/);
    let told = 0;
    model.onDecisionsChanged(() => told++);
    model.restore(7);
    await settle();
    expect(fake.batches[0]!.undone).toBe(true);
    expect(told).toBe(1);
    expect(view().notice!.text).toMatch(/^Restored:/);
    expect(view().page!.history!.batches[0]!.canRestore).toBe(false);
    expect(view().page!.history).toMatchObject({ countText: 'Nothing left to restore', badge: null });
  });

  it('follows the trash queue without working the categories out again', async () => {
    const { model, view, fake } = await opened();
    fake.batches = [{ decisionId: 1, place: 'receipts', label: 'Receipts', photos: 2, atMs: NOW, undone: true, restoring: 2, restored: 0, cancelled: 0, deletedForGood: 0 }];
    model.openReview('receipts');
    model.toggleHistory(trashedFromHereId('receipts'));
    model.queueChanged();
    model.queueChanged();
    await settle();
    expect(view().page!.history!.batches[0]!.text).toMatch(/restoring, 0 of 2 back in Google Photos so far$/);
    fake.batches[0]!.restoring = 0;
    fake.batches[0]!.restored = 2;
    model.queueChanged();
    await settle();
    expect(view().page!.history!.batches[0]!.text).toMatch(/undone: all back in Google Photos$/);
    // Those an undo took back before they were sent never left: 13 restored and 13 never sent is all 26 back.
    fake.batches[0] = { ...fake.batches[0]!, photos: 26, restored: 13, cancelled: 13 };
    model.queueChanged();
    await settle();
    expect(view().page!.history!.batches[0]!.text).toMatch(/^26 photos · .+ · undone: all back in Google Photos$/);
    fake.batches[0] = { ...fake.batches[0]!, cancelled: 12 };
    model.queueChanged();
    await settle();
    expect(view().page!.history!.batches[0]!.text).toMatch(/undone: 25 of 26 back in Google Photos$/);
    // The user had emptied Google Photos' trash: those photos are deleted for good, never "back".
    fake.batches[0] = { ...fake.batches[0]!, restored: 10, cancelled: 13, deletedForGood: 3 };
    model.queueChanged();
    await settle();
    expect(view().page!.history!.batches[0]!.text)
      .toMatch(/undone: 23 of 26 back in Google Photos · 3 deleted for good from Google Photos' trash, so they can't be restored$/);
    fake.batches[0] = { ...fake.batches[0]!, restored: 12, deletedForGood: 1 };
    model.queueChanged();
    await settle();
    expect(view().page!.history!.batches[0]!.text).toMatch(/· 1 deleted for good from Google Photos' trash, so it can't be restored$/);
    fake.batches[0] = { ...fake.batches[0]!, photos: 2, restored: 0, cancelled: 0, deletedForGood: 2 };
    model.queueChanged();
    await settle();
    expect(view().page!.history!.batches[0]!.text).toMatch(/^2 photos · .+ · undone, but they were deleted for good from Google Photos' trash, so can't be restored$/);
    expect(fake.sorts).toBe(1);
  });
});

describe('ready before the tab is opened (the user, 2026-12-07)', () => {
  it('the review tab open on another tab works the categories out while the background page is free; opening Clutter then shows them', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.backgroundIdle(true);
    await settle();
    expect(fake.sorts).toBe(1);
    model.start();
    await settle();
    expect(model.getView().workingText).toBeNull();
    expect(model.getView().clutter!.folds.map((f) => f.name)).toEqual(['Receipts', 'A few more']);
    expect(fake.sorts).toBe(1);
    expect(fake.loads).toBe(1);
  });

  it('waits while a scan or the analysis runs, and starts when it ends; no second start after that', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.backgroundIdle(false);
    model.libraryChanged(); // a scan finished, and the analysis is starting
    await settle();
    expect(fake.loads).toBe(0);
    model.backgroundIdle(true);
    await settle();
    expect(fake.sorts).toBe(1);
    model.backgroundIdle(false);
    model.backgroundIdle(true);
    await settle();
    expect(fake.loads).toBe(1);
  });

  it('photos analysed while it waits are sorted once the analysis is done, not as each scan or batch finishes', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.backgroundIdle(true);
    await settle();
    model.backgroundIdle(false);
    fake.photos.delete(mk('h-1'));
    model.libraryChanged();
    model.libraryChanged();
    await settle();
    expect(fake.sorts).toBe(1);
    model.backgroundIdle(true);
    await settle();
    expect(fake.sorts).toBe(2);
    expect(fake.loads).toBe(2);
  });

  it('sorts at milestones while the analysis runs, tab opened or not, and not at every batch', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.backgroundIdle(false);
    model.setAnalysing(true);
    model.analysisProgress(999);
    await settle();
    expect(fake.sorts).toBe(0);
    model.analysisProgress(1_000);
    await settle();
    expect(fake.sorts).toBe(1);
    expect(fake.reuses).toEqual([false]);
    expect(model.getView().clutter!.folds.map((f) => f.name)).toEqual(['Receipts', 'A few more']);
    // Photos are analysed meanwhile: nothing until a step (1,000 under 10,000 photos) has passed since the sorting.
    fake.photos.delete(mk('h-1'));
    model.analysisProgress(1_999);
    await settle();
    expect(fake.sorts).toBe(1);
    model.analysisProgress(2_000);
    await settle();
    expect(fake.sorts).toBe(2);
    expect(fake.reuses).toEqual([false, false]);
  });

  it('says nothing of a big category until a clutter category has 200 photos, then keeps what it found', async () => {
    const small = await opened();
    expect(small.model.biggestClutterPhotos()).toBe(30);
    expect(small.model.bigCategoryText()).toBeNull();
    const { model, fake } = await opened(SPECS.map((s) => (s.category === 'receipts' ? { ...s, count: 200 } : s)));
    expect(model.biggestClutterPhotos()).toBe(200);
    expect(model.bigCategoryText()).toBe('Clutter found its first big category: Receipts, 200 photos so far.');
    // Photos leaving it later don't change what was said, nor take the message back.
    fake.photos.delete(mk('r-3'));
    model.libraryChanged();
    await settle();
    expect(model.biggestClutterPhotos()).toBe(199);
    expect(model.bigCategoryText()).toBe('Clutter found its first big category: Receipts, 200 photos so far.');
  });

  // 2026-12-28: the status bar says a sorting nobody asked for, and what it found (shared/statusBar.ts).
  it('says to the status bar a sorting that starts by itself, not one that opening the tab asked for; neither finds the clutter there was already', async () => {
    const seen: ('first' | 'later' | null)[] = [];
    const idle = new FakeCategories();
    const model = new CategoriesModel(idle.deps());
    model.subscribe(() => seen.push(model.workStatus().sorting));
    expect(model.workStatus()).toEqual({ sorting: null, found: null });
    model.backgroundIdle(true);
    await settle();
    expect(seen).toContain('first');
    // There is clutter, but it was there before the page opened: no find (it was announced at every reload).
    expect(model.biggestClutterPhotos()).toBeGreaterThan(0);
    expect(model.workStatus()).toEqual({ sorting: null, found: null });
    // Opening the tab shows its own progress: the status bar hears nothing of that sorting.
    const opening: ('first' | 'later' | null)[] = [];
    const { model: opened } = await (async () => {
      const fake = new FakeCategories();
      const m = new CategoriesModel(fake.deps());
      m.subscribe(() => opening.push(m.workStatus().sorting));
      m.start();
      await settle();
      return { model: m };
    })();
    expect(opening.filter((s) => s !== null)).toEqual([]);
    expect(opened.biggestClutterPhotos()).toBeGreaterThan(0);
    expect(opened.workStatus().found).toBeNull();
  });

  it('counts only new clutter photos a later sorting found, not photos of the categories to keep, and says nothing when none', async () => {
    const fake = new FakeCategories();
    const later = [...fake.photos.entries()].filter(([key]) => /^r-(2\d)$/.test(key));
    const people = [...fake.photos.entries()].filter(([key]) => key.startsWith('p-'));
    for (const [key] of [...later, ...people]) fake.photos.delete(key);
    const model = new CategoriesModel(fake.deps());
    const seen: ('first' | 'later' | null)[] = [];
    model.subscribe(() => seen.push(model.workStatus().sorting));
    model.backgroundIdle(false);
    model.setAnalysing(true);
    model.analysisProgress(1_000);
    await settle();
    expect(seen).toContain('first');
    expect(model.workStatus()).toEqual({ sorting: null, found: null });
    // Ten receipts (clutter) and 25 photos of people (a category to keep) arrive: only the receipts are found.
    for (const [key, photo] of [...later, ...people]) fake.photos.set(key, photo);
    model.analysisProgress(2_000);
    await settle();
    expect(seen).toContain('later');
    expect(model.workStatus().sorting).toBeNull();
    expect(model.workStatus().found).toEqual({ photos: later.length });
    // A sorting that finds nothing new leaves no find to say.
    fake.photos.delete(mk('r-3'));
    model.analysisProgress(3_000);
    await settle();
    expect(model.workStatus()).toEqual({ sorting: null, found: null });
  });

  it('does not sort at a milestone when the analysis is not running, and does not try a failing sorting at every batch', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.analysisProgress(5_000);
    await settle();
    expect(fake.loads).toBe(0);
    model.setAnalysing(true);
    fake.failLoad = true;
    model.analysisProgress(1_000);
    await settle();
    expect(fake.loads).toBe(1);
    model.analysisProgress(1_100);
    model.analysisProgress(1_900);
    await settle();
    expect(fake.loads).toBe(1);
    model.analysisProgress(2_000);
    await settle();
    expect(fake.loads).toBe(2);
  });

  it('opening Clutter starts at once whatever runs, and from then on follows every change, as before', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.backgroundIdle(false);
    model.start();
    await settle();
    expect(fake.sorts).toBe(1);
    fake.photos.delete(mk('h-1'));
    model.libraryChanged();
    await settle();
    expect(fake.sorts).toBe(2);
  });

  it('a change held back while the analysis ran is read as soon as Clutter is opened', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.backgroundIdle(true);
    await settle();
    model.backgroundIdle(false);
    fake.photos.delete(mk('h-1'));
    model.libraryChanged();
    await settle();
    model.start();
    await settle();
    expect(fake.sorts).toBe(2);
    expect(fake.loads).toBe(2);
  });
});

describe('other tabs', () => {
  it('a trashing elsewhere takes the photos off the list and an open page, without sorting again', async () => {
    const { model, view, fake } = await opened();
    model.openReview('parking');
    fake.approved.add('k-1');
    model.libraryChanged();
    await settle();
    expect(tiles(model).map((t) => t.mediaKey)).toEqual(['k-0', 'k-2']);
    model.showList();
    expect(view().clutter!.folds[1]!.countText).toBe('1 category · 2 photos');
    expect(fake.sorts).toBe(1);
  });

  it('a decision elsewhere reads the library again with the analysed photos read before; a finished scan or analysis reads them too', async () => {
    // Reading a large library's fingerprints at each decision in Duplicates froze the review tab for seconds (2026-12-18).
    const { model, fake } = await opened();
    model.openReview('parking');
    fake.approved.add('k-1');
    model.decisionsChangedElsewhere();
    await settle();
    expect(tiles(model).map((t) => t.mediaKey)).toEqual(['k-0', 'k-2']);
    model.libraryChanged();
    await settle();
    expect(fake.reuses).toEqual([false, true, false]);
  });

  it('after a read that failed, the next one reads the analysed photos again', async () => {
    const { model, fake } = await opened();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fake.failLoad = true;
    model.decisionsChangedElsewhere();
    await settle();
    fake.failLoad = false;
    model.decisionsChangedElsewhere();
    await settle();
    expect(fake.reuses).toEqual([false, true, false]);
  });

  it('newly analysed photos sort the library again', async () => {
    const { model, fake } = await opened();
    fake.photos.delete(mk('h-1'));
    model.libraryChanged();
    await settle();
    expect(fake.sorts).toBe(2);
  });

  it("a scan that finds a photo newly in Google's screenshot album sorts the library again", async () => {
    const { model, fake } = await opened();
    fake.photos.set(mk('h-1'), { ...fake.photos.get(mk('h-1'))!, googleScreenshot: true });
    model.libraryChanged();
    await settle();
    expect(fake.sorts).toBe(2);
    // The same again: nothing to sort.
    model.libraryChanged();
    await settle();
    expect(fake.sorts).toBe(2);
  });

  it('a trashing elsewhere is read once the background page is free, after a start before the tab was opened', async () => {
    const fake = new FakeCategories();
    const model = new CategoriesModel(fake.deps());
    model.backgroundIdle(true);
    await settle();
    model.backgroundIdle(false); // Check for new photos: a scan, then the analysis
    fake.approved.add('k-1');
    model.libraryChanged();
    await settle();
    expect(fake.loads).toBe(1);
    model.backgroundIdle(true);
    await settle();
    expect(fake.loads).toBe(2);
    model.start();
    await settle();
    expect(model.getView().clutter!.folds[1]!.countText).toBe('1 category · 2 photos');
    expect(fake.loads).toBe(2);
  });

  it('a failure to work the categories out is said, and counted', async () => {
    const fake = new FakeCategories();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const model = new CategoriesModel({ ...fake.deps(), sort: async () => { throw new Error('out of memory'); } });
    model.start();
    await settle();
    expect(model.getView().failureText).toBe('The categories could not be worked out: out of memory');
    expect(events).toContainEqual({ name: 'feature_failed', params: { feature: 'clutter', reason: 'out_of_memory' } });
  });
});

describe('photos that leave the library while a review page is open (diagnostics 2026-12-23, "clutter: sorting")', () => {
  it('the page drops them before the "Sorting…" state is drawn, with no error, and never offers a protected or unknown photo', async () => {
    const { fake, model, view } = await opened();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    model.openReview('receipts');
    expect(view().page!.count).toBe(30);
    // A scan finished: r-10 and r-11 are no longer in the library, so the categories are sorted again.
    for (const key of ['r-10', 'r-11']) { fake.photos.delete(mk(key)); fake.places = fake.places.filter((p) => p.mediaKey !== mk(key)); }
    const seen: (number | undefined)[] = [];
    model.subscribe(() => seen.push(model.getView().page?.count));
    model.libraryChanged();
    await settle();
    expect(errors).not.toHaveBeenCalled();
    expect(view().failureText).toBeNull();
    expect(view().page!.count).toBe(28);
    expect(seen.every((c) => c === 28)).toBe(true);
    // Protection is still checked: the album photo and the (unprotected) favourite are not trashable, the rest are.
    model.selectAll();
    model.markSelected();
    expect(view().page!.trashButtonText).toBe('Trash marked (27)');
  });
});
