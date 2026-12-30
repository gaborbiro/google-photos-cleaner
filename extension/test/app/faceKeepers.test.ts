import { describe, expect, it } from 'vitest';
import type { Face } from '../../src/app/ai/faces';
import { FACE_MODEL } from '../../src/app/ai/faces';
import { IndexedDbAnalysisStore } from '../../src/app/ai/analysisStore';
import { modelKey } from '../../src/app/ai/model';
import { byFaces, choicesOf, facesText, look, STARTING_RULE, trial, trialLines, verdictKey, type Compared, type PhotoFaces } from '../../src/app/dev/faceKeepers';
import { loadFaceTrial } from '../../src/app/dev/faceKeepersWork';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import type { ActiveDecision, DuplicateGroup, GroupMember } from '../../src/app/duplicates/rules';
import { IndexedDbInventoryStore } from '../../src/app/scan/inventoryStore';
import { fakeDedupKey, fakeItem, FakePhotos, mk, NOW, scan } from './fakes';

/** A face looking straight at the camera: eyes 0.1 apart, mouth 0.1 below, the nose [aside] of the middle and [down] the way. */
const face = (aside = 0, down = 0.55, more: Partial<Face> = {}): Face => ({
  x: 0.2, y: 0.2, w: 0.2, h: 0.2, score: 0.95, cut: 0,
  marks: [0.3, 0.3, 0.4, 0.3, 0.35 + aside, 0.3 + 0.1 * down, 0.31, 0.4, 0.39, 0.4], ...more,
});
const photo = (faces: Face[] | null, more: Partial<PhotoFaces> = {}): PhotoFaces => ({ sharpness: 100, aspect: 1, faces, screenshot: false, ...more });
const member = (id: string, role: GroupMember['role'], more: Partial<GroupMember> = {}): GroupMember => ({
  mediaKey: mk(id), dedupKey: fakeDedupKey(0), takenAtMs: NOW, thumbUrl: null, role, similarity: 1, reasons: [], previouslyReviewed: false,
  selectable: true, eligibility: 'ELIGIBLE', protectionReasons: [], pixels: 1, ...more,
});
const group = (...members: GroupMember[]): DuplicateGroup => ({ id: 'g', takenAtMs: NOW, defaultSelection: [], members });
const pair = group(member('a', 'KEEPER'), member('b', 'PROPOSED'));
const facts = (a: PhotoFaces, b: PhotoFaces) => new Map([[mk('a'), a], [mk('b'), b]]);
const pick = (a: PhotoFaces, b: PhotoFaces, g = pair) => {
  const c = byFaces(choicesOf(g)[0]!, facts(a, b), STARTING_RULE);
  return typeof c === 'string' ? c : c.byFaces.mediaKey;
};
const DOWN = face(0, 0.9);

describe('how a face looks at the camera', () => {
  it('says how far it is turned aside and how level it is held', () => {
    expect(look(face(), 1).turned).toBeCloseTo(1, 6);
    expect(look(face(), 1).level).toBeCloseTo(1, 6);
    expect(look(face(0.025), 1).turned).toBeCloseTo(0.5, 6);
    expect(look(face(0.05), 1).turned).toBeCloseTo(0, 6);
    expect(look(DOWN, 1).level).toBeCloseTo(0, 6);
    expect(() => look(face(0, 0, { marks: [] }), 1)).toThrow('without its marks');
  });

  it('is the same for a leaning head and in a photo of any shape', () => {
    const f = face(0.02, 0.7);
    const [sin, cos] = [Math.sin(0.5), Math.cos(0.5)];
    const leaning = f.marks.map((_, i) => {
      const [x, y] = [f.marks[i - (i % 2)]! - 0.35, f.marks[i - (i % 2) + 1]! - 0.35];
      return i % 2 === 0 ? 0.35 + x * cos - y * sin : 0.35 + x * sin + y * cos;
    });
    const wide = f.marks.map((m, i) => (i % 2 === 0 ? m / 2 : m));
    for (const l of [look({ ...f, marks: leaning }, 1), look({ ...f, marks: wide }, 2)]) {
      expect(l.turned).toBeCloseTo(look(f, 1).turned, 6);
      expect(l.level).toBeCloseTo(look(f, 1).level, 6);
    }
  });
});

describe('the keeper by its faces', () => {
  it('a face to the camera beats a sharper photo looking down, unless it is much blurrier', () => {
    expect(pick(photo([DOWN]), photo([face()], { sharpness: 60 }))).toBe('b');
    expect(pick(photo([DOWN]), photo([face()], { sharpness: 40 }))).toBe('a');
    expect(pick(photo([face(0.004)]), photo([face()]))).toBe('a'); // hardly better
  });

  it('a photo with everybody in it beats one with a face missing', () => {
    expect(pick(photo([face()]), photo([face(), face(0.004)]))).toBe('b');
  });

  it('leaves alone a protected, edited or screenshot keeper, and says when faces can’t tell', () => {
    const better = [photo([DOWN]), photo([face()])] as const;
    expect(pick(...better, group(member('a', 'KEEPER', { selectable: false }), member('b', 'PROPOSED')))).toBe('fixed');
    expect(pick(...better, group(member('a', 'KEEPER', { reasons: ['Edited or cropped copy, uploaded later'] }), member('b', 'PROPOSED')))).toBe('fixed');
    expect(pick(photo([DOWN], { screenshot: true }), better[1])).toBe('fixed');
    expect(pick(photo([]), photo([face(0, 0.55, { score: 0.5 })]))).toBe('no-faces');
    expect(pick(photo([DOWN]), photo(null))).toBe('not-looked-at');
  });
});

describe('the trial against the user’s picks', () => {
  const f = facts(photo([DOWN]), photo([face()]));
  const decision = (kind: ActiveDecision['kind'], trashed: string[], groupId = 'g'): ActiveDecision => ({
    id: 1, groupId, kind, items: trashed.map((k) => ({ mediaKey: mk(k), dedupKey: fakeDedupKey(0) })), members: [mk('a'), mk('b')], createdAtMs: NOW,
  });
  const kept = (...d: ActiveDecision[]) => trial([pair], d, f, STARTING_RULE).past.map((p) => p.kept);

  it('counts which of the two the user kept', () => {
    expect(kept(decision('APPROVED', ['a']))).toEqual(['faces']);
    expect(kept(decision('APPROVED', ['b']))).toEqual(['today']);
    expect(kept(decision('APPROVED', ['a', 'b']))).toEqual(['both-or-neither']);
    expect(kept(decision('KEPT', []))).toEqual(['both-or-neither']);
  });

  it('asks about groups not decided on: skipped ones and ones only touched elsewhere count as such', () => {
    for (const d of [[], [decision('DEFERRED', [])], [decision('APPROVED', ['a'], 'category:food:1')]]) {
      const t = trial([pair], d, f, STARTING_RULE);
      expect([t.past.length, t.waiting.length]).toEqual([0, 1]);
    }
  });

  it('copies only counts and settings, never a photo’s key', () => {
    const t = trial([pair], [], f, STARTING_RULE);
    const text = trialLines(t, STARTING_RULE, new Map([[verdictKey(t.waiting[0] as Compared), 'faces']])).join('\n');
    expect(text).toContain('of 1 group still to review: face pick better 1, today\'s better 0');
    expect(text).not.toMatch(/\b[ab]\b\|/);
    expect(facesText(photo([]), STARTING_RULE)).toBe('No clear face');
    expect(facesText(photo([face()]), STARTING_RULE)).toBe('turned to the camera 100%, level 100%');
  });
});

it('reads the library with the photos trashed from Duplicates put back, and changes nothing', async () => {
  const factory = new IDBFactory();
  await expect(loadFaceTrial('account-a', factory)).rejects.toThrow('Scan this library first');
  await scan(new FakePhotos([fakeItem(0)]), new IndexedDbInventoryStore(factory)); // photo 1 is in the trash, so not in the library
  const analysis = new IndexedDbAnalysisStore(factory);
  await analysis.saveSettings({ account: 'account-a', detail: 140, modelKey: modelKey(140), measuredPhotosPerSecond: 5, chosenAtMs: NOW });
  const [left, gone] = [fakeItem(0), fakeItem(1)];
  for (const [item, sharpness, found] of [[left, 100, face()], [gone, 150, DOWN]] as const) {
    await analysis.saveEmbedding({
      modelKey: modelKey(140), mediaKey: item.mediaKey, account: 'account-a', vector: Float32Array.from([1, 0]), createdAtMs: NOW,
      quality: { sharpness, brightness: 100, contrast: 50, clippedDark: 0, clippedBright: 0 } as never,
    });
    await analysis.saveFaces({ account: 'account-a', model: FACE_MODEL, mediaKey: item.mediaKey, faces: [found] });
  }
  const review = new IndexedDbReviewStore(factory);
  await review.recordDecision('account-a', 'g', 'APPROVED', [gone], [left.mediaKey, gone.mediaKey], NOW);
  const before = await review.jobCounts('account-a');
  const data = await loadFaceTrial('account-a', factory);
  expect(data.groups.map((g) => g.members.map((m) => m.mediaKey))).toEqual([[gone.mediaKey, left.mediaKey]]);
  expect(trial(data.groups, data.decisions, data.facts, STARTING_RULE).past.map((p) => p.kept)).toEqual(['faces']);
  expect(await review.jobCounts('account-a')).toEqual(before);
  expect(await review.activeDecisions('account-a')).toHaveLength(1);
});
