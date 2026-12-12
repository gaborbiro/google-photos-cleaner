// Working the categories out for a library (docs/categories-tab.md, "Working the categories out"): every analysed
// photo scored against the shipped list's descriptions, evened out to measure how the descriptions overlap, then
// matched with the shipped settings as on the developer page (search/clutterTrips.ts' matchLibrary, trips and the
// face vote included), a chunk at a time so the page keeps drawing.

import { descriptionNorms, descriptionScores, evenedRow } from '../search/clutter';
import { apart, matchAxes, OverlapSums, type AxisList, type AxisSettings, type Overlap, type ScoredAxis } from '../search/clutterAxes';
import { FACE_DESCRIPTION, facedOf, faceVoter } from '../search/clutterFaces';
import { finishLibrary, type Dated } from '../search/clutterTrips';
import type { Face } from '../ai/faces';
import type { Quality } from '../ai/quality';
import { placeOf, type Place } from './places';
import type { MediaKey } from '../../shared/ids';

/** An analysed photo as sorting reads it. */
export interface SortedPhoto extends Dated {
  mediaKey: MediaKey;
  vector: Float32Array;
  /** The faces the face model found in it (none: looked at, no face). */
  faces: readonly Face[];
  /** In Google's own screenshot album, as the latest scan read it: in the Screenshots tag whatever the AI says. */
  googleScreenshot: boolean;
  /** As the analysis measured it beside the fingerprint: the shipped sharpness check reads it (search/clutterSharpness.ts). */
  quality: Quality;
}

/** How a photo's closest match reads when it is the face vote ([FACE_DESCRIPTION] is the developer page's word). */
export const FACE_CLOSEST = 'a face';

/**
 * How many photos are scored, matched or placed between two pauses. 2026-12-12: the matching once ran in one go after
 * the last pause, 11–13 s on a library of 46,500 photos, and froze the review tab whichever tab was shown.
 */
const CHUNK = 500;
/** How many photos are matched between two pauses: matching one takes about twice as long as scoring it. */
const MATCH_CHUNK = 200;

/** Lets the page draw. */
export type Pause = () => Promise<void>;
export const breathe: Pause = () => new Promise((resolve) => setTimeout(resolve, 0));

/** [list]'s categories with their descriptions' fingerprints; throws when one is missing. */
export function scoredList(list: AxisList, fingerprints: ReadonlyMap<string, Float32Array>): ScoredAxis[] {
  return list.categories.map((category) => ({
    category,
    vectors: category.descriptions.map((d) => {
      const vector = fingerprints.get(d);
      if (!vector) throw new Error(`The description “${d}” has no fingerprint`);
      return vector;
    }),
  }));
}

/**
 * Every photo's place ([placeOf]) with [list] and [settings]. [onProgress]: photos scored so far, of all; then
 * the matching, which says nothing more. Photos and descriptions must have fingerprints of the same model.
 */
export async function sortLibrary(photos: readonly SortedPhoto[], list: AxisList, settings: AxisSettings, fingerprints: ReadonlyMap<string, Float32Array>, onProgress: (done: number, of: number) => void, pause: Pause = breathe): Promise<Place[]> {
  const scored = scoredList(list, fingerprints);
  // Nothing analysed yet (faces included): nothing to place, and nothing to measure the face vote against.
  if (photos.length === 0) return [];
  const rows = new Map<MediaKey, Float32Array>();
  for (let i = 0; i < photos.length; i += CHUNK) {
    for (const p of photos.slice(i, i + CHUNK)) rows.set(p.mediaKey, descriptionScores(p.vector, scored));
    onProgress(rows.size, photos.length);
    await pause();
  }
  const overlap = await overlapOf([...rows.values()], scored, pause);
  const dated = new Map(photos.map((p) => [p.mediaKey, p]));
  // As on the developer page (search/clutterTrips.ts' matchLibrary), a photo at a time: with the vote on, a face is one
  // more of People's descriptions (search/clutterFaces.ts' withFaceVote), then the photo is matched.
  const voter = settings.faces.weight > 0 ? faceVoter(scored, overlap, rows.values(), settings.faces) : null;
  const voted = voter ?? { scored, overlap };
  const faces = new Map(photos.map((p) => [p.mediaKey, p.faces]));
  await pause();
  const matched = await chunked([...rows], MATCH_CHUNK, pause, ([key, row]) => {
    const found = faces.get(key);
    return matchAxes(key, voter ? voter.row(row, found) : row, voted.scored, voted.overlap, settings, facedOf(found, settings.faces));
  });
  const categories = voted.scored.map((s) => s.category);
  const { matches } = finishLibrary(matched, categories, settings, dated);
  await pause();
  const shown = categories.map((c) => ({ ...c, descriptions: c.descriptions.map((d) => (d === FACE_DESCRIPTION ? FACE_CLOSEST : d)) }));
  const google = new Set(photos.filter((p) => p.googleScreenshot).map((p) => p.mediaKey));
  return chunked(matches, CHUNK, pause, (m) => placeOf(m, shown, list.exceptions, google.has(m.mediaKey)));
}

/** [each] of [items] in order, [size] at a time with a [pause] after each chunk. */
async function chunked<T, R>(items: readonly T[], size: number, pause: Pause, each: (item: T) => R): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    for (let j = i; j < Math.min(i + size, items.length); j++) out.push(each(items[j]!));
    await pause();
  }
  return out;
}

/** How the descriptions overlap over [rows] evened out, as the developer page measures it; none with fewer than two photos. */
async function overlapOf(rows: Float32Array[], scored: ScoredAxis[], pause: Pause): Promise<Overlap> {
  const width = scored.reduce((sum, s) => sum + s.vectors.length, 0);
  if (rows.length < 2) return apart(width);
  const norms = descriptionNorms(rows);
  const sums = new OverlapSums(width);
  for (let i = 0; i < rows.length; i += CHUNK) {
    for (const row of rows.slice(i, i + CHUNK)) sums.add(evenedRow(row, norms));
    await pause();
  }
  return sums.overlap();
}
