// The developer clutter page's data and AI work (dev-clutter.html): what it keeps in this browser, the descriptions
// described to the AI model, every photo's scores, and the faces found. Kept from one visit to the next in the
// page's cache (clutterCache.ts).

import { descriptionScores, directionFrom, evenedRows, withoutDirections, type Direction, type Scoring } from '../search/clutter';
import { AXIS_LIST, STARTING_AXIS_TUNING, descriptionOverlap, readAxisTuning, removedWords, type AxisCategory, type AxisSettings, type AxisTuning, type Overlap, type PairException, type ScoredAxis } from '../search/clutterAxes';
import { readAxisList } from '../search/clutterEdits';
import { emptyBook } from '../search/labelBook';
import type { LibraryPhoto } from '../search/searchModel';
import type { TripFacts } from '../search/trips';
import { searchDeps } from '../search/session';
import { FACE_MODEL, type Face } from '../ai/faces';
import { IndexedDbAnalysisStore, type StoredFaces } from '../ai/analysisStore';
import { facedOf, withFaceVote, type FaceVote } from '../search/clutterFaces';
import { cachedRows, ClutterCache, packScores, scoresKey } from './clutterCache';
import { CHUNK, pause } from './clutterUi';
import { byMediaKey } from './devKeys';

/** Where the page keeps its list (with exceptions) and its settings in this browser. */
export const LIST_KEY = 'dev-clutter-axes-list';
export const SAVED_KEY = 'dev-clutter-axes-tuning';
/** Where the page keeps how the labelling screen asks ([LabelMode]); all kinds unless switched to simple. */
export const LABEL_MODE_KEY = 'dev-clutter-label-mode';
/** Where the page keeps the photos of its latest blind draws (rememberBlindDraw), for relabelling by number. */
export const BLIND_DRAWS_KEY = 'dev-clutter-blind-draws';
/** Where the page keeps a go-through of Review labels ([ReviewRun]), to carry on after the page closes. */
export const REVIEW_RUN_KEY = 'dev-clutter-review-run';
/** Photos Review labels shows before Show all. */
export const REVIEW_SHOWN = 200;
export const EMPTY_BOOK = emptyBook();
/** Rows of each axis in a photo's hover card, best first. */
export const SIDE_ROWS = 7;
/** Pairs listed in the grid of subject and setting, most photos first. */
export const PAIR_ROWS = 60;

export type Deps = ReturnType<typeof searchDeps>;

export interface AxisWorked {
  photos: Map<string, LibraryPhoto>;
  scored: ScoredAxis[];
  /** Every photo's score for every description, raw and evened out, kept so a change of settings needs no AI work. */
  rows: Record<Scoring, Map<string, Float32Array>>;
  /** How the descriptions overlap over this library, for pooling. */
  overlap: Overlap;
}

/** The categories and the exceptions, as the page edits and keeps them. */
export interface AxisList {
  categories: AxisCategory[];
  exceptions: PairException[];
}

/** The list and tuning kept in this browser, or the shipped ones; [notes] says what couldn't be used. */
export function loadSaved(): { list: AxisList; tuning: AxisTuning; notes: string[] } {
  let listText: string | null;
  let text: string | null;
  try {
    listText = localStorage.getItem(LIST_KEY);
    text = localStorage.getItem(SAVED_KEY);
  } catch (error) {
    return { list: AXIS_LIST, tuning: STARTING_AXIS_TUNING, notes: [`This browser keeps no settings for the page (${String(error)}); they start afresh.`] };
  }
  const { list, notes } = readAxisList(listText, AXIS_LIST);
  try {
    const read = readAxisTuning(text, list.categories);
    return { list, tuning: read.tuning, notes: [...notes, ...read.notes] };
  } catch (error) {
    return { list, tuning: STARTING_AXIS_TUNING, notes: [...notes, `The saved settings couldn't be read (${error instanceof Error ? error.message : String(error)}); they start afresh.`] };
  }
}

/** Each description's words as the AI model reads them, kept so an edit only describes what is new. */
export const described = new Map<string, Float32Array>();

/**
 * The AI work kept from one visit to the next (clutterCache.ts): a cache that can't be read or written
 * only costs time, so the page says so in the console and does the work.
 */
// globalThis: where there's no database at all, opening it fails as a read or write would, not the page.
export const cache = () => new ClutterCache(globalThis.indexedDB);
export const cacheProblem = (what: string) => (error: unknown) => console.warn(`Photo Cleaner: the clutter page's cache couldn't ${what}; the AI work is done afresh`, error);

export async function describe(deps: Deps, categories: readonly AxisCategory[], say: (text: string) => void): Promise<ScoredAxis[]> {
  await describeWords(deps, categories.flatMap((c) => c.descriptions), say);
  return categories.map((category) => ({ category, vectors: category.descriptions.map((d) => described.get(d)!) }));
}

/** Has [texts] described to the AI model (or found kept from before), into [described]. */
export async function describeWords(deps: Deps, texts: readonly string[], say: (text: string) => void): Promise<void> {
  const wanted = [...new Set(texts)].filter((d) => !described.has(d));
  if (wanted.length > 0) {
    const kept = await cache().texts(wanted).catch((error: unknown) => (cacheProblem('be read')(error), new Map<string, Float32Array>()));
    for (const [d, v] of kept) described.set(d, v);
  }
  const fresh = wanted.filter((d) => !described.has(d));
  const made = new Map<string, Float32Array>();
  for (const [i, d] of fresh.entries()) {
    const vector = await deps.embedQuery(d, (f) => say(`Loading the AI model… ${Math.round(f * 100)}%`));
    described.set(d, vector);
    made.set(d, vector);
    say(`Describing the categories to the AI model: ${i + 1} of ${fresh.length}`);
  }
  if (made.size > 0) await cache().keepTexts(made).catch(cacheProblem('keep the descriptions'));
}

/** Has the words of every direction [tuning] takes out described, so [rowsOf] can use them. */
export const describeRemoved = (deps: Deps, tuning: AxisTuning, say: (text: string) => void) => describeWords(deps, removedWords([...tuning.settings.raw.removed, ...tuning.settings.evened.removed]), say);

/** The directions [settings] takes out, with their words' fingerprints ([describeRemoved] first). */
function directionsOf(settings: AxisSettings): Direction[] {
  const vector = (d: string) => {
    const v = described.get(d);
    if (!v) throw new Error(`“${d}” wasn't described to the AI model before being taken out`);
    return v;
  };
  return settings.removed.map((r) => ({ label: r.label, vector: directionFrom(r.toward.map(vector), r.away.map(vector)), strength: r.strength }));
}

/** Scores with directions taken out, per worked-out scores and by the directions' words, so each is worked out once. */
const withoutKept = new WeakMap<AxisWorked, Map<string, Map<string, Float32Array>>>();

/**
 * [worked]'s scores for [scoring] with what [settings] takes out of every fingerprint ([withoutDirections]); the
 * scores themselves when it takes out nothing. How the descriptions overlap stays as without: pools are about the descriptions.
 */
function rowsOf(worked: AxisWorked, scoring: Scoring, settings: AxisSettings): Map<string, Float32Array> {
  if (settings.removed.length === 0) return worked.rows[scoring];
  if (scoring !== 'raw') throw new Error('Directions can only be taken out of raw scores');
  const key = JSON.stringify(settings.removed);
  let kept = withoutKept.get(worked);
  if (!kept) withoutKept.set(worked, (kept = new Map()));
  let rows = kept.get(key);
  if (!rows) {
    rows = withoutDirections(worked.rows.raw, worked.photos, worked.scored.flatMap((s) => s.vectors), directionsOf(settings));
    kept.set(key, rows);
  }
  return rows;
}

/**
 * The scores to match with, and the descriptions and overlaps that fit them: [rowsOf], and with the face vote on,
 * the face as one more of People's descriptions (search/clutterFaces.ts). [looked]: how many photos the face model
 * has looked at, the others counting as without a face; null with the vote off.
 */
export interface Scores {
  rows: Map<string, Float32Array>;
  scored: ScoredAxis[];
  overlap: Overlap;
  looked: number | null;
}

/**
 * The faces found per photo: the Scan's analysis's (the Clutter tab's), else the page's own (its cache, "Find faces in
 * every photo"); and how many times more were added.
 */
export const facesFound = new Map<string, Face[]>();
let facesAdded = 0;
/** Says more faces were found ([facesFound]), so the face vote counts them: its scores are worked out again. */
export const noteFacesAdded = () => {
  facesAdded++;
};

/** Where [loadFaces] reads: the page's cache, and the Scan's analysis by account. */
export interface FaceSources {
  cached(): Promise<ReadonlyMap<string, readonly Face[]>>;
  analysed(account: string): Promise<readonly StoredFaces[]>;
}

/**
 * The faces found before into [facesFound] (2026-12-21): the page's cache, then, with an [account], the faces the
 * Scan's analysis found with the same face model, which win, so the page counts the faces the Clutter tab does; before,
 * it read only its own and said "not looked at yet" of every photo the Scan had looked at. Either failing, the other
 * still counts and the failure is passed to [onProblem]. Says how many photos each gave.
 */
export async function loadFaces(sources: FaceSources, account: string | null, onProblem: (what: string, error: unknown) => void): Promise<{ cached: number; analysed: number }> {
  const [cached, analysed] = await Promise.all([
    sources.cached().catch((error: unknown) => {
      onProblem('be read for faces', error);
      return new Map<string, readonly Face[]>();
    }),
    account === null
      ? Promise.resolve([] as readonly StoredFaces[])
      : sources.analysed(account).catch((error: unknown) => {
        onProblem('read the faces the Scan found', error);
        return [] as readonly StoredFaces[];
      }),
  ]);
  for (const [key, faces] of cached) facesFound.set(key, [...faces]);
  for (const f of analysed) facesFound.set(f.mediaKey, f.faces);
  noteFacesAdded();
  return { cached: cached.size, analysed: analysed.length };
}

/** [FaceSources] of this browser: the page's cache and the extension's analysis store. */
export const browserFaceSources = (): FaceSources => ({
  cached: () => cache().faces(),
  analysed: (account) => new IndexedDbAnalysisStore().faces(FACE_MODEL, account),
});
/** A photo's faces for its hover card: null when the face model hasn't looked at it yet. */
export const facesOf = (mediaKey: string): Face[] | null => facesFound.get(mediaKey) ?? null;
/** What trips read of a photo besides its match: its date, time zone and whether it has a location. */
export const factsOf = (photo: LibraryPhoto): TripFacts => ({ takenAtMs: photo.takenAtMs, takenOffsetMs: photo.takenOffsetMs, locationField: photo.locationField });
/** Whether a photo has a face that counts with [vote]'s checks, for the categories that need one; null when not looked at yet. */
export const facedBy = (vote: FaceVote) => (mediaKey: string): boolean | null => facedOf(facesFound.get(mediaKey), vote);
/** Scores with the face vote, per worked-out scores, by the settings and the faces known then. */
const withFacesKept = new WeakMap<AxisWorked, Map<string, Scores>>();

export function scoresOf(worked: AxisWorked, scoring: Scoring, settings: AxisSettings): Scores {
  const rows = rowsOf(worked, scoring, settings);
  if (settings.faces.weight === 0) return { rows, scored: worked.scored, overlap: worked.overlap, looked: null };
  if (scoring !== 'raw') throw new Error('The face vote works on raw scores only');
  const key = `${JSON.stringify(settings.removed)}\n${JSON.stringify(settings.faces)}\n${facesAdded}`;
  let kept = withFacesKept.get(worked);
  if (!kept) withFacesKept.set(worked, (kept = new Map()));
  let scores = kept.get(key);
  if (!scores) {
    // Only the latest few: a slider dragged makes many.
    if (kept.size >= 6) kept.clear();
    scores = withFaceVote(worked.scored, worked.overlap, byMediaKey(rows), byMediaKey(facesFound), settings.faces);
    kept.set(key, scores);
  }
  return scores;
}

/**
 * Every photo's scores for [scored], raw and evened out, and how the descriptions overlap, a chunk at a time so the page keeps drawing;
 * kept from before when the descriptions and every photo's fingerprint are the same.
 */
export async function work(photos: Map<string, LibraryPhoto>, order: LibraryPhoto[], scored: ScoredAxis[], say: (text: string) => void): Promise<AxisWorked> {
  say('Looking for the scores kept from before…');
  await pause();
  const key = scoresKey(scored.flatMap((s) => s.category.descriptions), order);
  const kept = await cache().scores(key).catch((error: unknown) => (cacheProblem('be read')(error), null));
  if (kept) {
    say('Evening out the scores kept from before…');
    await pause();
    const raw = cachedRows(kept);
    return { photos, scored, rows: { raw, evened: evenedRows(raw) }, overlap: { width: kept.width, values: kept.overlap } };
  }
  const raw = new Map<string, Float32Array>();
  for (let i = 0; i < order.length; i += CHUNK) {
    for (const p of order.slice(i, i + CHUNK)) raw.set(p.mediaKey, descriptionScores(p.vector, scored));
    say(`Scoring photos: ${raw.size.toLocaleString()} of ${order.length.toLocaleString()}`);
    await pause();
  }
  say('Evening out the scores and measuring how the descriptions overlap…');
  await pause();
  const evened = evenedRows(raw);
  const overlap = descriptionOverlap([...evened.values()]);
  await cache().keepScores(packScores(key, raw, overlap.values, Date.now())).catch(cacheProblem('keep the scores'));
  return { photos, scored, rows: { raw, evened }, overlap };
}

/** Faces found are kept in the cache this many photos at a time, so looking can stop and go on later. */
export const FACES_KEPT_AT_ONCE = 100;
/** Photos looked for faces in at once: their previews fetched side by side (2026-11-29: one at a time took ~0.7 s each). */
export const FACES_AT_ONCE = 6;
