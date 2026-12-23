import { describe, expect, it } from 'vitest';
import type { Face } from '../../src/app/ai/faces';
import { apart, axisBreakdown, axisComparison, countAxes, kindOf, matchAxes, PLAIN_AXIS_SETTINGS, reviewText, type AxisCategory, type ScoredAxis } from '../../src/app/search/clutterAxes';
import { FACE_DESCRIPTION, FACE_VOTE_OFF, facedOf, faceNote, faceRange, faceScore, facesLine, facesMissing, faceStrength, faceVoteLine, faceVoteProblem, facing, withFaceVote, type FaceVote } from '../../src/app/search/clutterFaces';
import { mk } from './fakes';

// A face of [size] share of the photo (a square), looking straight at the camera unless the nose is moved.
const face = (size: number, more: Partial<Face> = {}): Face => {
  const side = Math.sqrt(size);
  return { x: 0.2, y: 0.2, w: side, h: side, score: 0.95, cut: 0, marks: [0.3, 0.3, 0.4, 0.3, 0.35, 0.35, 0.31, 0.4, 0.39, 0.4], ...more };
};
const on: FaceVote = { ...FACE_VOTE_OFF, weight: 1 };

describe('a face for the categories that need one (2026-11-29)', () => {
  it('says whether a photo has a face that passes the face vote’s checks, whatever its weight; unknown when not looked at', () => {
    expect(facedOf([face(0.05)], FACE_VOTE_OFF)).toBe(true);
    expect(facedOf([face(0.001)], FACE_VOTE_OFF)).toBe(false);
    expect(facedOf([face(0.05, { score: 0.7 })], FACE_VOTE_OFF)).toBe(false);
    expect(facedOf([], FACE_VOTE_OFF)).toBe(false);
    expect(facedOf(null, FACE_VOTE_OFF)).toBeNull();
    expect(facedOf(undefined, FACE_VOTE_OFF)).toBeNull();
  });
});

describe('the face vote: a face as one more description of People', () => {
  it('says how much a face looks at the camera, from where its nose is between its eyes', () => {
    expect(facing(face(0.05))).toBe(1);
    // The nose halfway to an eye: half; at an eye or beyond (a profile): none.
    expect(facing(face(0.05, { marks: [0.3, 0.3, 0.4, 0.3, 0.375, 0.35] }))).toBeCloseTo(0.5, 9);
    expect(facing(face(0.05, { marks: [0.3, 0.3, 0.4, 0.3, 0.45, 0.35] }))).toBe(0);
    expect(facing(face(0.05, { marks: [0.3, 0.3, 0.3, 0.3, 0.3, 0.35] }))).toBe(0);
    expect(() => facing(face(0.05, { marks: [] }))).toThrow('without its marks');
  });

  it('counts only faces sure, large and whole enough, and takes the strongest', () => {
    // Too unsure, too small, too cut off: none counts.
    expect(faceStrength([face(0.05, { score: 0.8 }), face(0.005), face(0.05, { cut: 0.4 })], on)).toBeNull();
    expect(faceStrength([], on)).toBeNull();
    // The least that counts: 0; a whole vote from fullAt on, a sure face looking at the camera: 1.
    expect(faceStrength([face(on.minSize, { score: 1 })], on)).toBeCloseTo(0, 9);
    expect(faceStrength([face(0.2, { score: 1 })], on)).toBe(1);
    // Halfway in size: half.
    expect(faceStrength([face((on.minSize + on.fullAt) / 2, { score: 1 })], on)).toBeCloseTo(0.5, 9);
    // A little less for one barely sure enough (×0.8), cut off (×(1 − cut)), turned away (down to ×0.7).
    expect(faceStrength([face(0.2, { score: on.minCertainty })], on)).toBeCloseTo(0.8, 9);
    expect(faceStrength([face(0.2, { score: 1, cut: 0.2 })], on)).toBeCloseTo(0.8, 9);
    expect(faceStrength([face(0.2, { score: 1, marks: [0.3, 0.3, 0.4, 0.3, 0.45, 0.35] })], on)).toBeCloseTo(0.7, 9);
    // Of several, the strongest.
    expect(faceStrength([face(0.02, { score: 1 }), face(0.2, { score: 1 }), face(0.005)], on)).toBe(1);
    // A minimum facing leaves out a face turned further away (here half); at 0, a profile counts.
    const half = face(0.2, { score: 1, marks: [0.3, 0.3, 0.4, 0.3, 0.375, 0.35] });
    expect(faceStrength([half], { ...on, minFacing: 0.6 })).toBeNull();
    expect(faceStrength([half], { ...on, minFacing: 0.45 })).toBeCloseTo(0.85, 9);
  });

  it('sets a face’s score in the range People’s descriptions score in the library', () => {
    // People's descriptions at places 1 and 2; each photo's best of them: 0.2, 0.3, 0.4, 0.5.
    const rows = [[0, 0.2, 0.1], [0, 0.3, 0.25], [0, 0.15, 0.4], [9, 0.5, 0.05]].map((r) => Float32Array.from(r));
    const range = faceRange(rows, [1, 2]);
    expect(range.typical).toBeCloseTo(0.4, 6);
    expect(range.strongest).toBeCloseTo(0.5, 6);
    // Below every People score in the library, the other descriptions aside.
    expect(range.floor).toBeCloseTo(0.05 - 1, 6);
    expect(faceScore(null, range, 1)).toBe(range.floor);
    expect(faceScore(0, range, 1)).toBeCloseTo(0.4, 6);
    expect(faceScore(1, range, 1)).toBeCloseTo(0.5, 6);
    expect(faceScore(1, range, 2)).toBeCloseTo(0.6, 6);
    expect(() => faceRange(rows, [])).toThrow('People has no descriptions');
    expect(() => faceRange([], [1])).toThrow('needs scored photos');
  });

  it('adds the face to People’s descriptions, its own vote, so a clear face can win the photo for People', () => {
    const cat = (id: string, verdict: 'clutter' | 'keep', descriptions: string[], axis: 'subject' | 'setting' = 'subject'): AxisCategory => ({ id, label: id, kind: kindOf(verdict), axis, verdict, descriptions });
    const list = [cat('screens', 'clutter', ['a screen']), cat('people', 'keep', ['a selfie', 'a portrait']), cat('home', 'keep', ['a room'], 'setting')];
    const scored: ScoredAxis[] = list.map((category) => ({ category, vectors: category.descriptions.map(() => Float32Array.from([1, 0])) }));
    const rows = new Map([
      [mk('desk'), Float32Array.from([0.33, 0.3, 0.28, 0.2])], // a selfie at a desk: Screens just ahead
      [mk('tv'), Float32Array.from([0.4, 0.25, 0.2, 0.2])], // a singer on a TV
      [mk('a'), Float32Array.from([0.1, 0.3, 0.2, 0.2])],
      [mk('b'), Float32Array.from([0.1, 0.32, 0.2, 0.2])],
      [mk('c'), Float32Array.from([0.1, 0.34, 0.2, 0.2])],
    ]);
    const faces = new Map([[mk('desk'), [face(0.2, { score: 1 })]], [mk('tv'), [face(0.2, { score: 1 })]], [mk('a'), []]]);
    const settings = { ...PLAIN_AXIS_SETTINGS.raw, faces: on };
    const before = matchAxes(mk('desk'), rows.get(mk('desk'))!, scored, apart(4), settings);
    expect(list[before.subject.best]!.id).toBe('screens');
    const w = withFaceVote(scored, apart(4), rows, faces, on);
    // The face is People's last description, apart from every other.
    expect(w.scored[1]!.category.descriptions).toEqual(['a selfie', 'a portrait', FACE_DESCRIPTION]);
    expect(w.scored[0]).toBe(scored[0]);
    expect(w.overlap.width).toBe(5);
    expect([...w.overlap.values.slice(3 * 5, 4 * 5)]).toEqual([0, 0, 0, 1, 0]);
    expect(w.looked).toBe(3);
    // People's best scores: 0.3 0.25 0.3 0.32 0.34: typical 0.3, strongest 0.34. A whole face scores 0.34.
    const desk = w.rows.get(mk('desk'))!;
    expect([...desk.slice(0, 3)].map((x) => +x.toFixed(2))).toEqual([0.33, 0.3, 0.28]);
    expect(desk[3]).toBeCloseTo(0.34, 6);
    expect(desk[4]).toBeCloseTo(0.2, 6);
    // Without a face, or not looked at: below everything.
    expect(w.rows.get(mk('a'))![3]).toBeLessThan(0);
    expect(w.rows.get(mk('b'))![3]).toBe(w.rows.get(mk('a'))![3]);
    // The selfie at the desk is People's now; the singer on the TV still Screens', which leads by more.
    expect(list[matchAxes(mk('desk'), desk, w.scored, w.overlap, settings).subject.best]!.id).toBe('people');
    expect(list[matchAxes(mk('tv'), w.rows.get(mk('tv'))!, w.scored, w.overlap, settings).subject.best]!.id).toBe('screens');
    // Not against Screens (2026-11-29: a face on an ID card or a TV is the clutter's): the selfie at the desk, where
    // Screens is the best without the face, goes back to Screens; a photo where People leads anyway is still People's.
    const notScreens = { ...settings, faces: { ...on, notAgainst: ['screens'] } };
    expect(list[matchAxes(mk('desk'), desk, w.scored, w.overlap, notScreens).subject.best]!.id).toBe('screens');
    expect(list[matchAxes(mk('c'), w.rows.get(mk('c'))!, w.scored, w.overlap, notScreens).subject.best]!.id).toBe('people');
    // Counted against the categories with the face (2026-11-29: against the list without it, the face's place named nothing).
    const matches = [...w.rows].map(([k, r]) => matchAxes(k, r, w.scored, w.overlap, settings));
    const photos = new Map([...w.rows.keys()].map((k) => [k, { eligible: true, approved: false }]));
    const people = countAxes(matches, w.scored.map((s) => s.category), [], photos, settings).keepers.find((c) => c.category.id === 'people')!;
    expect(people.trashable.find((p) => p.mediaKey === 'desk')!.description).toBe(FACE_DESCRIPTION);
    expect(() => countAxes(matches, list, [], photos, settings)).toThrow('a description that isn\'t in its category (people, 2)');
    // No People subject, People with the vote already, or a vote it can't use: refused.
    expect(() => withFaceVote(scored.filter((s) => s.category.id !== 'people'), apart(2), new Map([[mk('x'), Float32Array.from([0.1, 0.2])]]), faces, on)).toThrow('needs the People subject');
    expect(() => withFaceVote(w.scored, w.overlap, w.rows, faces, on)).toThrow('already has the face vote');
    expect(() => withFaceVote(scored, apart(4), rows, faces, { ...on, minSize: -1 })).toThrow('minimum size must be from 0 to 1');
  });

  it('says what the face model found after the face’s description: the face that votes, or why none does', () => {
    expect(faceNote(null, on)).toBe('not looked at yet');
    expect(faceNote([], on)).toBe('no face found');
    expect(faceNote([face(0.2, { score: 1, cut: 0.2 })], on)).toBe('strongest: 20% of the photo, 1.00 sure, 20% cut off, 100% facing; strength 0.80');
    // Of several, the one that votes, however small the others.
    expect(faceNote([face(0.005), face(0.2, { score: 1 })], on)).toBe('strongest of 2 faces: 20% of the photo, 1.00 sure, 0% cut off, 100% facing; strength 1.00');
    expect(faceNote([face(0.005, { score: 0.6 })], on)).toBe('a face that doesn’t count: 0.5% of the photo, 0.60 sure, 0% cut off, 100% facing; smaller than 1%, less than 0.85 sure');
    expect(faceNote([face(0.2, { marks: [0.3, 0.3, 0.4, 0.3, 0.45, 0.35] })], { ...on, minFacing: 0.5 })).toBe('a face that doesn’t count: 20% of the photo, 0.95 sure, 0% cut off, 0% facing; facing less than 50%');
    expect(faceNote([face(0.005), face(0.008, { cut: 0.5 })], on)).toBe('none of 2 faces counts; the largest: 0.8% of the photo, 0.95 sure, 50% cut off, 100% facing; smaller than 1%, more than 30% cut off');
  });

  it('puts the note in the face’s row of a hover card, and in the review text, only when the photo’s faces are given', () => {
    const list: AxisCategory[] = [
      { id: 'people', label: 'People', kind: kindOf('keep'), axis: 'subject', verdict: 'keep', descriptions: ['a selfie'] },
      { id: 'home', label: 'Home', kind: kindOf('keep'), axis: 'setting', verdict: 'keep', descriptions: ['a room'] },
    ];
    const scored: ScoredAxis[] = list.map((category) => ({ category, vectors: [Float32Array.from([1, 0])] }));
    const rows = new Map([[mk('a'), Float32Array.from([0.3, 0.2])], [mk('b'), Float32Array.from([0.2, 0.2])]]);
    const faces = new Map([[mk('a'), [face(0.2, { score: 1 })]]]);
    const w = withFaceVote(scored, apart(2), rows, faces, on);
    const settings = { ...PLAIN_AXIS_SETTINGS.raw, faces: on };
    const faceRow = (b: ReturnType<typeof axisBreakdown>) => b.sides[0]!.rows.find((r) => r.description === FACE_DESCRIPTION)!;
    const shown = axisBreakdown(w.rows.get(mk('a'))!, w.scored, w.overlap, settings, [], 'large', faces.get(mk('a')));
    expect(faceRow(shown).note).toBe(faceNote(faces.get(mk('a'))!, on));
    expect(shown.sides[0]!.rows.find((r) => r.description === 'a selfie')!.note).toBeNull();
    expect(faceRow(axisBreakdown(w.rows.get(mk('b'))!, w.scored, w.overlap, settings, [], 'large', null)).note).toBe('not looked at yet');
    expect(faceRow(axisBreakdown(w.rows.get(mk('a'))!, w.scored, w.overlap, settings, [], 'large')).note).toBeNull();
    // A face that doesn't count scores below everything, yet its row is listed, however few rows are shown (2026-12-21).
    const unseen = axisBreakdown(w.rows.get(mk('b'))!, w.scored, w.overlap, settings, [], 1, [face(0.005)]);
    expect(unseen.sides[0]!.rows.map((r) => r.description)).toEqual(['a selfie', FACE_DESCRIPTION]);
    expect(faceRow(unseen).note).toMatch(/^a face that doesn’t count: 0.5% of the photo/);
    // Its score is a floor, not a score: a dash; a face that counts shows its score.
    expect(faceRow(unseen).score).toBe('—');
    expect(faceRow(shown).score).toMatch(/^\d\.\d{3}$/);
    // Without the photo's faces, no face row unless it scores among the shown.
    expect(axisBreakdown(w.rows.get(mk('b'))!, w.scored, w.overlap, settings, [], 1).sides[0]!.rows.map((r) => r.description)).toEqual(['a selfie']);
    expect(reviewText('t', 's', [{ number: 1, sample: 'x', caption: 'c', breakdown: shown }])).toContain(`${FACE_DESCRIPTION} (strongest: 20% of the photo`);
    // Before and after a change alike.
    const c = axisComparison({ row: w.rows.get(mk('a'))!, scored: w.scored, overlap: w.overlap, settings, exceptions: [], faces: faces.get(mk('a')) }, { row: w.rows.get(mk('a'))!, scored: w.scored, overlap: w.overlap, settings: { ...settings, descriptionWeights: { 'a selfie': 0.1 } }, exceptions: [], faces: faces.get(mk('a')) }, ['Now', 'After'], 'large');
    expect(c.changed[0]!.beforeRows.find((r) => r.description === FACE_DESCRIPTION)!.note).toMatch(/^strongest: /);
    expect(c.changed[0]!.rows.find((r) => r.description === FACE_DESCRIPTION)!.note).toMatch(/^strongest: /);
  });

  it('says what the vote is set to, and how far the face model has looked', () => {
    expect(faceVoteLine(FACE_VOTE_OFF)).toBe('off');
    expect(faceVoteLine(on)).toBe('weight 1, whole at 5%, at least 0.85 sure, 1% of the photo, 30% cut off');
    expect(faceVoteLine({ ...on, minFacing: 0.5 })).toBe('weight 1, whole at 5%, at least 0.85 sure, 1% of the photo, 30% cut off, facing at least 50%');
    expect(faceVoteLine({ ...on, notAgainst: ['cards', 'screens'] })).toBe('weight 1, whole at 5%, at least 0.85 sure, 1% of the photo, 30% cut off, not against cards, screens');
    expect(faceVoteProblem(on)).toBeNull();
    expect(faceVoteProblem({ ...on, minFacing: -0.1 })).toMatch(/minimum facing must be from 0 to 1/);
    // Nothing left to look at: Find faces in every photo has nothing to do.
    expect(facesMissing(['a', 'b', 'c'], new Map([['a', []]]))).toBe(2);
    expect(facesMissing(['a'], new Map([['a', []]]))).toBe(0);
    expect(faceVoteProblem(null)).toMatch(/must be/);
    const found = new Map([['a', []]]);
    expect(facesLine(['a', 'b'], new Map(), null)).toMatch(/hasn’t looked at any photo yet/);
    expect(facesLine(['a', 'b'], found, null)).toBe('Faces looked for in 1 of 2 photos; the others count as without a face.');
    expect(facesLine(['a'], found, null)).toBe('Faces looked for in all 1 photos.');
    expect(facesLine(['a', 'b'], found, { done: 25, of: 2 })).toMatch(/^Looking for faces: 25 of 2…/);
  });
});
