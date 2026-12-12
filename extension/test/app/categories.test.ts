// The Categories tab's rules: where each photo goes (one category, any tags), working the categories out for a
// whole library a chunk at a time, the shipped fingerprints file, the choices store, the list users see, and the
// virtualised grid's arithmetic.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { ABOUT } from '../../src/app/categories/about';
import { IndexedDbChoicesStore, setAsideByPlace, trashedLabels, type Choice, type NewChoice } from '../../src/app/categories/choices';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FINGERPRINTS_FILE, packFingerprints, readFingerprints, TEXT_MODEL } from '../../src/app/categories/fingerprints';
import { GOOGLE_SCREENSHOT_CLOSEST, GOOGLE_SURENESS, HARD_TO_SAY, placeOf } from '../../src/app/categories/places';
import { listVersion, placesOf, reasonsWithAllOn } from '../../src/app/categories/session';
import { FACE_CLOSEST, scoredList, sortLibrary } from '../../src/app/categories/sorting';
import type { Face } from '../../src/app/ai/faces';
import { FACE_DESCRIPTION, facedOf, withFaceVote } from '../../src/app/search/clutterFaces';
import { descriptionNorms, descriptionScores, evenedRow } from '../../src/app/search/clutter';
import { apart, AXIS_LIST, descriptionOverlap, kindOf, matchAxes, PLAIN_AXIS_SETTINGS, STARTING_AXIS_SETTINGS, type AxisCategory, type AxisList, type ScoredAxis } from '../../src/app/search/clutterAxes';
import { matchLibrary } from '../../src/app/search/clutterTrips';
import { CHANGES_CHANNEL } from '../../src/app/shared/constants';
import { CATEGORY_IDS } from '../../src/app/shared/usage';
import { columnsFor, OVERSCAN_ROWS, rowsFor, scrollToShow, visibleRows } from '../../src/app/ui/gridRows';
import { barAway, barBackAfterScroll, GLIDE, glideStep, splitScroll, wheelPx } from '../../src/app/ui/scrollFrames';
import { mk } from './fakes';

const v = (...xs: number[]) => Float32Array.from(xs);
const cat = (id: string, axis: 'subject' | 'setting' | 'form', verdict: 'clutter' | 'keep' | 'neutral', description: string, tag?: string): AxisCategory =>
  ({ id, label: id[0]!.toUpperCase() + id.slice(1), kind: kindOf(verdict), axis, verdict, descriptions: [description], ...(tag ? { tag } : {}) });

// Subjects: receipts (clutter), people (keep), food (neutral). Settings: shops (neutral), carparks (clutter).
// The Screenshots check: screenshots (clutter) against photos (Not a screenshot). One description each.
const LIST: AxisList = {
  categories: [
    cat('receipts', 'subject', 'clutter', 'a receipt'),
    cat('people', 'subject', 'keep', 'a selfie'),
    cat('food', 'subject', 'neutral', 'a meal'),
    cat('shops', 'setting', 'neutral', 'a supermarket aisle'),
    cat('carparks', 'setting', 'clutter', 'a car park'),
    cat('screenshots', 'form', 'clutter', 'a screenshot of a chat', 'Screenshots'),
    cat('photos', 'form', 'neutral', 'a person holding a phone', 'Screenshots'),
  ],
  exceptions: [],
};
const WIDTH = LIST.categories.length;
/** Each description a direction of its own: a photo's scores are its vector's numbers. */
const FINGERPRINTS = new Map(LIST.categories.map((c, i) => [c.descriptions[0]!, v(...LIST.categories.map((_, j) => (i === j ? 1 : 0)))]));
const SCORED: ScoredAxis[] = scoredList(LIST, FINGERPRINTS);
const SETTINGS = PLAIN_AXIS_SETTINGS.raw;
/** Scores in the list's order: receipts, people, food | shops, carparks | screenshots, photos. */
const place = (row: Float32Array) => placeOf(matchAxes(mk('p'), row, SCORED, apart(WIDTH), SETTINGS), LIST.categories, LIST.exceptions);

describe('one photo, one category', () => {
  it('clutter or kept: the category the rules name, as sure as its lead', () => {
    const receipt = place(v(0.7, 0.4, 0.3, 0.7, 0.3, 0.3, 0.5));
    expect(receipt.category).toEqual({ id: 'receipts', sureness: expect.closeTo(0.3, 5), closest: expect.any(String) });
    expect(place(v(0.3, 0.7, 0.4, 0.7, 0.3, 0.3, 0.5)).category).toMatchObject({ id: 'people', sureness: expect.closeTo(0.3, 5) });
  });

  it('a keeper heard close behind the top: its category, sureness 0 or less (how far short of the top)', () => {
    // Food 0.686 just ahead of People 0.684, in a car park that counts: People keeps.
    const party = place(v(0.3, 0.684, 0.686, 0.3, 0.641, 0.3, 0.5));
    expect(party.category).toMatchObject({ id: 'people', sureness: expect.closeTo(-0.002, 5) });
  });

  it('neither clutter nor kept: the best neutral category that counts, the subject before the setting', () => {
    expect(place(v(0.3, 0.3, 0.7, 0.7, 0.3, 0.3, 0.5)).category).toMatchObject({ id: 'food', sureness: expect.closeTo(0.4, 5) });
    // Receipts too close to Food on the subject, which says nothing: the shop is where it goes.
    expect(place(v(0.6, 0.3, 0.59, 0.7, 0.3, 0.3, 0.5)).category).toMatchObject({ id: 'shops', sureness: expect.closeTo(0.4, 5) });
  });

  it('nothing clear: Hard to say, as sure as its best subject scores; never a doubtful clutter category', () => {
    // Receipts best but within the lead of Food, and the shop and car park too close to call.
    const unclear = place(v(0.5, 0.3, 0.49, 0.5, 0.49, 0.3, 0.5));
    expect(unclear.category).toMatchObject({ id: HARD_TO_SAY, sureness: expect.closeTo(0.5, 5) });
  });

  it('tags: each clutter form the photo is clearly in, whatever its category', () => {
    expect(place(v(0.3, 0.7, 0.4, 0.7, 0.3, 0.7, 0.5)).tags).toEqual([{ id: 'screenshots', sureness: expect.closeTo(0.2, 5), closest: expect.any(String) }]);
    // Not a screenshot wins: no tag, and Not a screenshot is never one.
    expect(place(v(0.3, 0.7, 0.4, 0.7, 0.3, 0.5, 0.7)).tags).toEqual([]);
  });

  it("in Google's screenshot album: in the Screenshots tag whatever the AI says, surest of all; its category stays the AI's", () => {
    const googleTag = { id: 'screenshots', sureness: GOOGLE_SURENESS, closest: GOOGLE_SCREENSHOT_CLOSEST };
    const googlePlace = (row: Float32Array) => placeOf(matchAxes(mk('p'), row, SCORED, apart(WIDTH), SETTINGS), LIST.categories, LIST.exceptions, true);
    // Not a screenshot, says the AI: Google's word puts it in the tag.
    const notShot = v(0.3, 0.7, 0.4, 0.7, 0.3, 0.5, 0.7);
    expect(googlePlace(notShot)).toEqual({ ...place(notShot), tags: [googleTag] });
    // A screenshot either way: once, as Google's.
    expect(googlePlace(v(0.3, 0.7, 0.4, 0.7, 0.3, 0.7, 0.5)).tags).toEqual([googleTag]);
    // A receipt stays a receipt (and selected for the trash only as its protection allows, like any photo).
    expect(googlePlace(v(0.7, 0.4, 0.3, 0.7, 0.3, 0.3, 0.5)).category).toMatchObject({ id: 'receipts' });
  });

  it("refuses Google's screenshots with a list that has no Screenshots form to put them in", () => {
    const without = LIST.categories.filter((c) => c.tag === undefined);
    const scored = scoredList({ categories: without, exceptions: [] }, FINGERPRINTS);
    const match = matchAxes(mk('p'), v(0.7, 0.4, 0.3, 0.7, 0.3), scored, apart(without.length), SETTINGS);
    expect(placeOf(match, without, []).tags).toEqual([]);
    expect(() => placeOf(match, without, [], true)).toThrow('Google’s screenshots need the list’s clutter form “screenshots” in a tag');
  });
});

describe('working the categories out for a library', () => {
  /** [count] photos with made-up vectors (the same every run), a day apart. */
  const photos = (count: number) => Array.from({ length: count }, (_, i) => ({
    mediaKey: mk(`p-${i}`),
    vector: v(...Array.from({ length: WIDTH }, (_, j) => ((i * 7 + j * 13) % 17) / 17)),
    takenAtMs: new Date(2026, 0, 1 + i, 12).getTime(),
    takenOffsetMs: null,
    faces: [] as Face[],
    googleScreenshot: false,
    quality: { sharpness: 500, brightness: 120, clippedDark: 0, clippedBright: 0, width: 512, height: 384 },
  }));
  /** A sure, large face looking at the camera. */
  const FACE: Face = { x: 0.3, y: 0.2, w: 0.4, h: 0.5, score: 0.98, cut: 0, marks: [0.42, 0.4, 0.58, 0.4, 0.5, 0.5, 0.44, 0.6, 0.56, 0.6] };
  const people = (places: { category: { id: string } }[]) => places.filter((p) => p.category.id === 'people').length;

  it('a chunk at a time, places the photos exactly as the developer page matches them in one go', async () => {
    const library = photos(1_100);
    const progress: number[] = [];
    const places = await sortLibrary(library, LIST, SETTINGS, FINGERPRINTS, (done, of) => progress.push(done / of), async () => {});
    expect(progress.map((p) => Math.round(p * 1_100))).toEqual([500, 1_000, 1_100]);

    const rows = new Map(library.map((p) => [p.mediaKey, descriptionScores(p.vector, SCORED)]));
    const norms = descriptionNorms([...rows.values()]);
    const overlap = descriptionOverlap([...rows.values()].map((r) => evenedRow(r, norms)));
    const { matches } = matchLibrary(rows, SCORED, overlap, SETTINGS, new Map(library.map((p) => [p.mediaKey, p])));
    expect(places).toEqual(matches.map((m) => placeOf(m, LIST.categories, LIST.exceptions)));
    expect(new Set(places.map((p) => p.category.id)).size).toBeGreaterThan(1);
  });

  it('with the face vote on, places the photos as the developer page does with the faces found, and faces count for People', async () => {
    // Every third photo has a face; the others were looked at and have none.
    const library = photos(600).map((p, i) => ({ ...p, faces: i % 3 === 0 ? [FACE] : [] }));
    const vote = { ...STARTING_AXIS_SETTINGS.raw.faces, notAgainst: [] };
    expect(vote.weight).toBeGreaterThan(0);
    const settings = { ...SETTINGS, faces: vote };
    const places = await sortLibrary(library, LIST, settings, FINGERPRINTS, () => {}, async () => {});

    // The developer page: scores, the face as one more of People's descriptions, then matching with the faces known.
    const rows = new Map(library.map((p) => [p.mediaKey, descriptionScores(p.vector, SCORED)]));
    const norms = descriptionNorms([...rows.values()]);
    const overlap = descriptionOverlap([...rows.values()].map((r) => evenedRow(r, norms)));
    const faces = new Map(library.map((p) => [p.mediaKey, p.faces]));
    const voted = withFaceVote(SCORED, overlap, rows, faces, vote);
    const { matches } = matchLibrary(voted.rows, voted.scored, voted.overlap, settings, new Map(library.map((p) => [p.mediaKey, p])), (key) => facedOf(faces.get(key), vote));
    const categories = voted.scored.map((s) => ({ ...s.category, descriptions: s.category.descriptions.map((d) => (d === FACE_DESCRIPTION ? FACE_CLOSEST : d)) }));
    expect(places).toEqual(matches.map((m) => placeOf(m, categories, LIST.exceptions)));

    const without = await sortLibrary(library, LIST, SETTINGS, FINGERPRINTS, () => {}, async () => {});
    expect(people(places)).toBeGreaterThan(people(without));
    // Users read the face as "a face", never the developer page's words.
    expect(places.some((p) => p.category.closest === FACE_CLOSEST)).toBe(true);
    expect(places.some((p) => p.category.closest === FACE_DESCRIPTION)).toBe(false);
  });

  it('matches and places a chunk at a time too, with the same places as matching in one go (face vote and trips on)', async () => {
    // 2026-12-12: the matching ran in one go after the last pause, 11–13 s on 46,500 photos, and froze the review tab.
    const library = photos(1_100).map((p, i) => ({ ...p, faces: i % 3 === 0 ? [FACE] : [] }));
    const vote = { ...STARTING_AXIS_SETTINGS.raw.faces, notAgainst: [] };
    const settings = { ...SETTINGS, faces: vote, trips: { ...STARTING_AXIS_SETTINGS.raw.trips, on: true } };
    const events: string[] = [];
    const places = await sortLibrary(library, LIST, settings, FINGERPRINTS, () => events.push('progress'), async () => {
      events.push('pause');
    });
    // After the last of the scoring: the evening out, the matching and the placing each pause at least once per 500 photos.
    const afterScoring = events.slice(events.lastIndexOf('progress') + 1);
    expect(afterScoring.every((e) => e === 'pause')).toBe(true);
    expect(afterScoring.length).toBeGreaterThanOrEqual(3 * Math.ceil(library.length / 500));

    const rows = new Map(library.map((p) => [p.mediaKey, descriptionScores(p.vector, SCORED)]));
    const norms = descriptionNorms([...rows.values()]);
    const overlap = descriptionOverlap([...rows.values()].map((r) => evenedRow(r, norms)));
    const faces = new Map(library.map((p) => [p.mediaKey, p.faces]));
    const voted = withFaceVote(SCORED, overlap, rows, faces, vote);
    const { matches } = matchLibrary(voted.rows, voted.scored, voted.overlap, settings, new Map(library.map((p) => [p.mediaKey, p])), (key) => facedOf(faces.get(key), vote));
    const categories = voted.scored.map((s) => ({ ...s.category, descriptions: s.category.descriptions.map((d) => (d === FACE_DESCRIPTION ? FACE_CLOSEST : d)) }));
    expect(places).toEqual(matches.map((m) => placeOf(m, categories, LIST.exceptions)));
  });

  it('a category that needs a face drops out of photos without one, as on the developer page', async () => {
    const needing: AxisList = { ...LIST, categories: LIST.categories.map((c) => (c.id === 'people' ? { ...c, needsFace: true } : c)) };
    const library = photos(300);
    const faceless = await sortLibrary(library, needing, SETTINGS, FINGERPRINTS, () => {}, async () => {});
    expect(people(faceless)).toBe(0);
    const withFaces = await sortLibrary(library.map((p) => ({ ...p, faces: [FACE] })), needing, SETTINGS, FINGERPRINTS, () => {}, async () => {});
    expect(people(withFaces)).toBeGreaterThan(0);
  });

  it("puts the photos in Google's screenshot album in the Screenshots tag, and changes nothing else", async () => {
    const library = photos(300);
    const plain = await sortLibrary(library, LIST, SETTINGS, FINGERPRINTS, () => {}, async () => {});
    const google = new Set(['p-3', 'p-40', 'p-299']);
    const marked = await sortLibrary(library.map((p) => ({ ...p, googleScreenshot: google.has(p.mediaKey) })), LIST, SETTINGS, FINGERPRINTS, () => {}, async () => {});
    const googleTag = { id: 'screenshots', sureness: GOOGLE_SURENESS, closest: GOOGLE_SCREENSHOT_CLOSEST };
    expect(marked).toEqual(plain.map((p) => (google.has(p.mediaKey) ? { ...p, tags: [googleTag] } : p)));
    // Not all of them were screenshots to the AI: Google's word added some.
    expect(plain.filter((p) => google.has(p.mediaKey) && p.tags.length === 0).length).toBeGreaterThan(0);
  });

  it('with the sharpness check on (as shipped), places the photos as the developer page does with the quality the scan measured', async () => {
    // 2026-12-10: the tab sorted without the photos' quality, and the shipped check failed on every library.
    const shots: AxisList = { ...LIST, categories: [...LIST.categories, cat('accidental', 'form', 'clutter', 'a blurry photo of a floor', 'Quality'), cat('intended', 'form', 'neutral', 'a well framed photo', 'Quality')] };
    const width = shots.categories.length;
    const fingerprints = new Map(shots.categories.map((c, i) => [c.descriptions[0]!, v(...shots.categories.map((_, j) => (i === j ? 1 : 0)))]));
    const scored = scoredList(shots, fingerprints);
    const check = STARTING_AXIS_SETTINGS.raw.sharpness;
    expect(check.forms).toEqual(['accidental']);
    const settings = { ...SETTINGS, sharpness: check };
    // Accidental shots leads Intended photos in every photo, by 0.04 or more; every third is sharp, every third almost pure blur.
    const sharpnessOf = (i: number) => [check.sharpAbove + 100, check.blurBelow, (check.sharpAbove + check.blurBelow) / 2][i % 3]!;
    const library = photos(300).map((p, i) => ({
      ...p,
      vector: v(...Array.from({ length: width }, (_, j) => (j === width - 2 ? 0.6 + (i % 5) / 100 : j === width - 1 ? 0.5 + (i % 7) / 100 : ((i * 7 + j * 13) % 17) / 17))),
      quality: { ...p.quality, sharpness: sharpnessOf(i) },
    }));
    const places = await sortLibrary(library, shots, settings, fingerprints, () => {}, async () => {});

    const rows = new Map(library.map((p) => [p.mediaKey, descriptionScores(p.vector, scored)]));
    const norms = descriptionNorms([...rows.values()]);
    const overlap = descriptionOverlap([...rows.values()].map((r) => evenedRow(r, norms)));
    const { matches } = matchLibrary(rows, scored, overlap, settings, new Map(library.map((p) => [p.mediaKey, p])));
    expect(places).toEqual(matches.map((m) => placeOf(m, shots.categories, shots.exceptions)));
    // A sharp photo wasn't taken by accident; the others are.
    const accidental = (i: number) => places[i]!.tags.some((t) => t.id === 'accidental');
    expect([0, 3, 6].map(accidental)).toEqual([false, false, false]);
    expect([1, 2, 4, 5].map(accidental)).toEqual([true, true, true, true]);
  });

  it('works for a single photo (no overlap to measure) and for none', async () => {
    expect(await sortLibrary(photos(1), LIST, SETTINGS, FINGERPRINTS, () => {}, async () => {})).toHaveLength(1);
    expect(await sortLibrary([], LIST, SETTINGS, FINGERPRINTS, () => {}, async () => {})).toEqual([]);
    // With the face vote on too (as shipped): a library whose faces aren't found yet has no photo to sort.
    const voting = { ...SETTINGS, faces: STARTING_AXIS_SETTINGS.raw.faces };
    expect(await sortLibrary([], LIST, voting, FINGERPRINTS, () => {}, async () => {})).toEqual([]);
    expect(await sortLibrary(photos(1), LIST, voting, FINGERPRINTS, () => {}, async () => {})).toHaveLength(1);
  });

  it('refuses a description without a fingerprint rather than sort without it', async () => {
    const missing = new Map(FINGERPRINTS);
    missing.delete('a meal');
    await expect(sortLibrary(photos(3), LIST, SETTINGS, missing, () => {}, async () => {})).rejects.toThrow('The description “a meal” has no fingerprint');
  });
});

describe('the shipped fingerprints file', () => {
  it('reads back what was packed, descriptions in text order', () => {
    const packed = packFingerprints(new Map([['b', v(0.25, -1.5)], ['a', v(3.125)]]));
    expect(packed.model).toBe(TEXT_MODEL);
    expect(Object.keys(packed.descriptions)).toEqual(['a', 'b']);
    expect(readFingerprints(JSON.parse(JSON.stringify(packed)))).toEqual(new Map([['a', v(3.125)], ['b', v(0.25, -1.5)]]));
  });

  it('ships, of the model the photos are analysed with, with a fingerprint for exactly the descriptions of the shipped list', () => {
    // Chrome fails a fetch of a file the extension lacks outright, so the file must always ship.
    const file = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../static-app', FINGERPRINTS_FILE), 'utf8'));
    expect(file.model).toBe(TEXT_MODEL);
    const shipped = readFingerprints(file);
    const described = new Set(AXIS_LIST.categories.flatMap((c) => c.descriptions));
    for (const text of shipped.keys()) expect(described).toContain(text);
    // A description without one would make every user download the text model (hundreds of MB) to describe it, the
    // first time they open Categories. Export the list again from the developer page (docs/clutter-lab.md, exportList).
    const missing = [...described].filter((text) => !shipped.has(text));
    expect(missing, 'descriptions without a shipped fingerprint').toEqual([]);
  });

  it('a file of another model gives none (they would be described again); a broken one is refused', () => {
    expect(readFingerprints({ ...packFingerprints(new Map([['a', v(1)]])), model: 'another@1/q8' })).toEqual(new Map());
    expect(() => readFingerprints(null)).toThrow('not a fingerprint file');
    expect(() => readFingerprints({ model: TEXT_MODEL })).toThrow('not a fingerprint file');
    expect(() => readFingerprints({ model: TEXT_MODEL, descriptions: { a: 3 } })).toThrow('not text');
    expect(() => readFingerprints({ model: TEXT_MODEL, descriptions: { a: btoa('abc') } })).toThrow('broken length');
  });
});

describe('the choices store', () => {
  const context = (place: string) => ({ place, list: 'l1', where: 'review' as const });
  const choice = (id: number, mediaKey: string, kind: 'setAside' | 'putBack', place: string): Choice => ({ id, account: 'a', mediaKey: mk(mediaKey), kind, atMs: id, context: context(place) });

  it('set aside: the latest choice for a photo in a place decides, each place apart', () => {
    const aside = setAsideByPlace([
      choice(3, 'p1', 'putBack', 'receipts'),
      choice(1, 'p1', 'setAside', 'receipts'),
      choice(2, 'p2', 'setAside', 'receipts'),
      choice(4, 'p1', 'setAside', 'screenshots'),
    ]);
    expect(aside).toEqual(new Map([['receipts', new Set(['p2'])], ['screenshots', new Set(['p1'])]]));
  });

  it("trashings keep the category's name they were trashed under", () => {
    const trashed: Choice = { id: 1, account: 'a', mediaKey: mk('p1'), kind: 'trashed', atMs: 1, context: { place: 'receipts', list: 'l1', label: 'Receipts', decisionId: 7 } };
    expect(trashedLabels([trashed, choice(2, 'p1', 'setAside', 'receipts')])).toEqual(new Map([[7, 'Receipts']]));
  });

  it("saves each account's choices apart, oldest first, and says so to the other pages", async () => {
    const store = new IndexedDbChoicesStore(new IDBFactory());
    const heard: unknown[] = [];
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    channel.onmessage = (e) => heard.push(e.data);
    const mine: NewChoice[] = [
      { mediaKey: mk('p1'), kind: 'setAside', atMs: 1, context: context('receipts') },
      { mediaKey: mk('p1'), kind: 'putBack', atMs: 2, context: context('receipts') },
    ];
    await store.record('a', mine);
    await store.record('b', [{ mediaKey: mk('p9'), kind: 'setAside', atMs: 3, context: context('food') }]);
    await store.record('a', []);
    expect((await store.all('a')).map((c) => [c.account, c.mediaKey, c.kind])).toEqual([['a', 'p1', 'setAside'], ['a', 'p1', 'putBack']]);
    expect(await store.all('b')).toMatchObject([{ account: 'b', mediaKey: 'p9' }]);
    // A last record from the same store: one sender's messages arrive in order, so once it is heard, any message the empty
    // record had sent would have been heard before it.
    await store.record('c', [{ mediaKey: mk('p5'), kind: 'setAside', atMs: 4, context: context('food') }]);
    await vi.waitFor(() => expect(heard).toContainEqual({ kind: 'choices-changed', account: 'c' }));
    channel.close();
    expect(heard).toEqual([
      { kind: 'choices-changed', account: 'a' },
      { kind: 'choices-changed', account: 'b' },
      { kind: 'choices-changed', account: 'c' },
    ]);
  });
});

describe('what would protect a trashable photo', () => {
  it('is read from the classification with every protection on', () => {
    expect(reasonsWithAllOn(new Map([['p1', ['IN_ALBUM' as const]]]), mk('p1'))).toEqual(['IN_ALBUM']);
    expect(reasonsWithAllOn(new Map([['p1', []]]), mk('p1'))).toEqual([]);
  });

  it('a photo missing from that classification is a bug, not "nothing would protect it"', () => {
    expect(() => reasonsWithAllOn(new Map(), mk('p1'))).toThrow('missing from its classification');
  });
});

describe('the list users see', () => {
  it('every shipped category and tag, then Hard to say, each with its line; counter-forms never show', () => {
    const places = placesOf(AXIS_LIST);
    expect(places.at(-1)).toMatchObject({ id: HARD_TO_SAY, label: 'Hard to say', kind: 'hard' });
    for (const p of places) expect(p.about.length).toBeGreaterThan(10);
    expect(places.filter((p) => p.kind === 'tag').map((p) => p.id)).toEqual(['screenshots', 'accidental']);
    expect(places.map((p) => p.id)).not.toContain('photos');
    expect(places.map((p) => p.id)).not.toContain('custom-intended-photos');
    // Every line in about.ts is for something shown.
    expect(Object.keys(ABOUT).sort()).toEqual(places.map((p) => p.id).sort());
  });

  it('a category without its line for users is refused', () => {
    expect(() => placesOf({ categories: [cat('newthing', 'subject', 'clutter', 'a new thing')], exceptions: [] })).toThrow('The category newthing has no line for users');
  });

  it('usage statistics name exactly the categories users see (the closed list in shared/usage.ts)', () => {
    expect([...CATEGORY_IDS]).toEqual(placesOf(AXIS_LIST).map((p) => p.id));
  });

  it("the list's version changes with the list or its settings, and only then", () => {
    const shipped = { list: AXIS_LIST, settings: STARTING_AXIS_SETTINGS.raw };
    expect(listVersion(shipped)).toBe(listVersion({ list: { ...AXIS_LIST }, settings: { ...STARTING_AXIS_SETTINGS.raw } }));
    expect(listVersion(shipped)).not.toBe(listVersion({ ...shipped, settings: PLAIN_AXIS_SETTINGS.raw }));
    expect(listVersion(shipped)).not.toBe(listVersion({ ...shipped, list: { ...AXIS_LIST, categories: AXIS_LIST.categories.slice(1) } }));
    expect(listVersion(shipped)).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("the virtualised grid's arithmetic", () => {
  it('fits as many photos in a row as the width takes, at least one', () => {
    expect(columnsFor(1_000, 160, 16)).toBe(5); // 5 × 160 + 4 × 16 = 864; 6 would need 1,040
    expect(columnsFor(1_040, 160, 16)).toBe(6);
    expect(columnsFor(100, 160, 16)).toBe(1);
    expect(rowsFor(11, 5)).toBe(3);
    expect(rowsFor(0, 5)).toBe(0);
  });

  it('draws the rows on screen and a few more each side, within the grid', () => {
    // Rows 200 px apart, the grid's top 1,000 px above the screen, an 800 px screen: rows 5 to 9 are on it.
    expect(visibleRows(-1_000, 800, 200, 100)).toEqual({ first: 5 - OVERSCAN_ROWS, last: 9 + OVERSCAN_ROWS });
    expect(visibleRows(300, 800, 200, 100)).toEqual({ first: 0, last: 3 + OVERSCAN_ROWS });
    expect(visibleRows(-1_000, 800, 200, 6)).toEqual({ first: 2, last: 5 });
    expect(visibleRows(2_000, 800, 200, 100).last).toBeLessThan(OVERSCAN_ROWS + 1); // far below the screen
    expect(visibleRows(0, 800, 200, 0)).toEqual({ first: 0, last: -1 });
  });

  it('scrolls a photo into view below the pinned bars, and only when it is not', () => {
    // Under the bars (120 px): up to just below them.
    expect(scrollToShow(50, 188, 1_000, 800, 120)).toBe(930);
    // Below the screen: down until its bottom shows.
    expect(scrollToShow(700, 188, 1_000, 800, 120)).toBe(1_088);
    expect(scrollToShow(300, 188, 1_000, 800, 120)).toBeNull();
  });
});

describe('scrolling: a frame for every tab, one scroll with the header (scrollFrames.tsx)', () => {
  // The header has 120 px still in view, the page is scrolled 40, the frame 500 with 2,000 more below.
  const room = { header: 120, page: 40, frameAbove: 500, frameBelow: 2_000 };

  it('scrolling down hides the header first, and the rest of the same turn moves the frame', () => {
    expect(splitScroll(100, room)).toEqual({ page: 100, frame: 0 });
    expect(splitScroll(300, room)).toEqual({ page: 120, frame: 180 }); // no stop between them
    expect(splitScroll(300, { ...room, header: 0 })).toEqual({ page: 0, frame: 300 });
    expect(splitScroll(300, { ...room, header: 0, frameBelow: 50 })).toEqual({ page: 0, frame: 50 }); // the end
  });

  it('scrolling up brings the frame to its top first, and the rest of the same turn brings the header back', () => {
    expect(splitScroll(-100, room)).toEqual({ page: 0, frame: -100 });
    expect(splitScroll(-560, room)).toEqual({ page: -40, frame: -500 }); // no stop between them
    expect(splitScroll(-100, { ...room, frameAbove: 0, page: 0 })).toEqual({ page: 0, frame: 0 }); // all at the top
  });

  it('less than a pixel of room is none, so a scaled screen never holds the rest back', () => {
    expect(splitScroll(100, { ...room, header: 0.8 })).toEqual({ page: 0, frame: 100 });
    expect(splitScroll(-100, { ...room, frameAbove: 0.6 })).toEqual({ page: -40, frame: 0 });
  });

  it('a turn glides: a share of what is left each screen frame, the last pixel at once', () => {
    expect(glideStep(400)).toBe(400 * GLIDE);
    expect(glideStep(-400)).toBe(-400 * GLIDE);
    expect(glideStep(0.6)).toBe(0.6);
  });

  it('a wheel turned in lines or pages counts in pixels', () => {
    expect(wheelPx(120, 0, 800)).toBe(120);
    expect(wheelPx(3, 1, 800)).toBe(120);
    expect(wheelPx(1, 2, 800)).toBe(800);
  });

  it('the pinned bar steps aside while the wheel moves the frame down, and comes back when it moves up', () => {
    expect(barAway(40, true, false, false)).toBe(true);
    expect(barAway(0, true, true, false)).toBe(true); // the frame at its end: stays away
    expect(barAway(0, true, false, false)).toBe(false);
    expect(barAway(-10, true, true, false)).toBe(false);
    // Not while it sits in the page, not yet stuck at the frame's top (scrolling down hides the header first).
    expect(barAway(40, false, false, false)).toBe(false);
    expect(barAway(0, false, true, false)).toBe(false);
  });

  it('a key keeps the bar while the last turn of the wheel glides on down', () => {
    expect(barAway(40, true, false, true)).toBe(false);
    expect(barAway(0, true, true, true)).toBe(false);
  });

  it('any scroll up brings the bar back, however the frame was scrolled; a scroll down alone never hides it', () => {
    expect(barBackAfterScroll(-1, true)).toBe(true);
    expect(barBackAfterScroll(40, false)).toBe(true); // back where it sits in the page
    expect(barBackAfterScroll(40, true)).toBe(false);
    expect(barBackAfterScroll(0, true)).toBe(false);
  });
});
