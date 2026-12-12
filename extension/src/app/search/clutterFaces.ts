// The face vote (2026-11-29, on the developer page): a face the face model finds (ai/faces.ts) as one more
// description of People, so it competes on the subject axis like any other. A photo with a clear face gets a push
// towards People; a face on a TV still has to beat Screens. Its score is set in the range People's own descriptions
// score in this library, so it never drowns the other votes, whatever a library's scores run at.

import type { Face } from '../ai/faces';
import type { Overlap, ScoredAxis } from './clutterAxes';
import type { MediaKey } from '../../shared/ids';

/** The face vote's settings, part of the raw scores' settings ([AxisSettings.faces]). */
export interface FaceVote {
  /** 0: off. 1: a face counts like one of People's descriptions; more or less tips it either way. */
  weight: number;
  /** The face's share of the photo that earns the whole vote; from [minSize] up to this, it rises. */
  fullAt: number;
  /** The face model's certainty (0–1) a face needs to count. */
  minCertainty: number;
  /** The share of the photo (0–1) a face needs to count. */
  minSize: number;
  /** How much of a face may be cut off at the edge of the photo (0–1) and still count. */
  maxCut: number;
  /** How much a face must look at the camera ([facing], 0–1) to count: 0 counts profiles too (2026-11-29). */
  minFacing: number;
  /**
   * Clutter categories (ids) whose photos carry faces, an ID card's or a TV's (2026-11-29): with one of them the best
   * subject without the face, the face doesn't vote, so a face on a driving licence can't keep it.
   */
  notAgainst: string[];
}

/**
 * Off, with what it starts at when turned on: certainty 0.85 (the face model's mistakes in the trial, a bag of apples
 * and a hand, were 0.6–0.8), 1% of the photo (smaller: mostly faces on screens and cards, or far away), at most 30%
 * cut off, the whole vote from 5% (a selfie is 10–30%), and faces turned any way (a profile is still a person).
 */
export const FACE_VOTE_OFF: FaceVote = { weight: 0, fullAt: 0.05, minCertainty: 0.85, minSize: 0.01, maxCut: 0.3, minFacing: 0, notAgainst: [] };

/** The category a face votes for: the People subject. */
export const FACE_CATEGORY = 'people';
/** How the face's vote is named among People's descriptions (in hover cards, and for a weight). */
export const FACE_DESCRIPTION = 'a face the face model finds';

/** Why [vote] can't be used, or null. */
export function faceVoteProblem(vote: unknown): string | null {
  const v = vote as Partial<FaceVote> | null;
  if (typeof v !== 'object' || v === null) return 'the face vote must be { weight, fullAt, minCertainty, minSize, maxCut, minFacing }';
  const share = (x: unknown) => typeof x === 'number' && x >= 0 && x <= 1;
  if (typeof v.weight !== 'number' || !(v.weight >= 0 && v.weight <= 5)) return 'the face vote’s weight must be from 0 to 5';
  if (!share(v.minCertainty)) return 'the face vote’s minimum certainty must be from 0 to 1';
  if (!share(v.minSize)) return 'the face vote’s minimum size must be from 0 to 1';
  if (!share(v.maxCut)) return 'the face vote’s most cut off must be from 0 to 1';
  // Left out: a vote saved before it came, which counts faces turned any way.
  if (v.minFacing !== undefined && !share(v.minFacing)) return 'the face vote’s minimum facing must be from 0 to 1';
  if (!share(v.fullAt) || (v.fullAt as number) < (v.minSize as number)) return 'the face vote’s size for the whole vote must be from its minimum size to 1';
  // Left out: a vote saved before it came, which votes against every category.
  if (v.notAgainst !== undefined && !(Array.isArray(v.notAgainst) && v.notAgainst.every((id) => typeof id === 'string'))) return 'the categories the face vote doesn’t count against must be a list of ids';
  return null;
}

/** "weight 1, whole at 5%, at least 0.85 sure, 1% of the photo, 30% cut off" (and ", facing at least 50%", ", not against cards" when set), or "off". */
export function faceVoteLine(vote: FaceVote): string {
  if (vote.weight === 0) return 'off';
  const pct = (x: number) => `${+(x * 100).toFixed(2)}%`;
  return `weight ${vote.weight}, whole at ${pct(vote.fullAt)}, at least ${vote.minCertainty} sure, ${pct(vote.minSize)} of the photo, ${pct(vote.maxCut)} cut off${vote.minFacing > 0 ? `, facing at least ${pct(vote.minFacing)}` : ''}${vote.notAgainst.length > 0 ? `, not against ${vote.notAgainst.join(', ')}` : ''}`;
}

/** The line beside "Find faces in every photo": how many photos the face model has looked at, and how far it is. */
export function facesLine(keys: Iterable<string>, found: ReadonlyMap<string, unknown>, finding: { done: number; of: number } | null): string {
  let [looked, photos] = [0, 0];
  for (const key of keys) {
    photos++;
    if (found.has(key)) looked++;
  }
  const of = `${looked.toLocaleString()} of ${photos.toLocaleString()} photos`;
  if (finding !== null) return `Looking for faces: ${finding.done.toLocaleString()} of ${finding.of.toLocaleString()}… (${of} looked at; kept as it goes, so it can stop and go on later)`;
  if (looked === 0) return 'The face model hasn’t looked at any photo yet: with the face vote on, every photo counts as without a face.';
  if (looked < photos) return `Faces looked for in ${of}; the others count as without a face.`;
  return `Faces looked for in all ${photos.toLocaleString()} photos.`;
}

/** How many of [keys] the face model hasn't looked at yet: 0 leaves "Find faces in every photo" nothing to do. */
export function facesMissing(keys: Iterable<string>, found: ReadonlyMap<string, unknown>): number {
  let missing = 0;
  for (const key of keys) if (!found.has(key)) missing++;
  return missing;
}

/**
 * How much [face] looks at the camera, from its marks: 1 with the nose midway between the eyes, 0 with it as far
 * to one side as an eye (a profile).
 */
export function facing(face: Face): number {
  if (face.marks.length < 6) throw new Error('A face without its marks can’t say where it looks');
  const [rx, , lx, , nx] = face.marks as [number, number, number, number, number];
  const half = Math.abs(lx - rx) / 2;
  if (!(half > 0)) return 0;
  return Math.max(0, Math.min(1, 1 - Math.abs(nx - (lx + rx) / 2) / half));
}

/**
 * The strongest face of a photo that counts with [vote] (sure, large and whole enough), from 0 (the least that
 * counts) to 1; turned away less than [FaceVote.minFacing] allows, it doesn't count. Its size from the minimum up to the whole vote's, a little less for a face barely sure enough
 * (down to ×0.8), cut off (×(1 − cut)) or turned away (down to ×0.7). Null when no face counts.
 */
export function faceStrength(faces: readonly Face[], vote: FaceVote): number | null {
  let best: number | null = null;
  for (const f of faces) {
    const strength = oneFaceStrength(f, vote);
    if (strength !== null && (best === null || strength > best)) best = strength;
  }
  return best;
}

/**
 * Whether a photo has a face that counts with [vote]'s checks (certainty, size, cut off, facing), for the categories
 * that need one ([AxisCategory.needsFace]); null when the face model hasn't looked at it ([faces] null or left out).
 */
export function facedOf(faces: readonly Face[] | null | undefined, vote: FaceVote): boolean | null {
  return faces === null || faces === undefined ? null : faceStrength(faces, vote) !== null;
}

/** [faceStrength] of one face: null when it doesn't count. */
function oneFaceStrength(f: Face, vote: FaceVote): number | null {
  const size = f.w * f.h;
  if (f.score < vote.minCertainty || size < vote.minSize || f.cut > vote.maxCut) return null;
  const turned = facing(f);
  if (turned < vote.minFacing) return null;
  const grown = vote.fullAt > vote.minSize ? Math.min(1, (size - vote.minSize) / (vote.fullAt - vote.minSize)) : 1;
  const sure = vote.minCertainty < 1 ? 0.8 + (0.2 * (f.score - vote.minCertainty)) / (1 - vote.minCertainty) : 1;
  return grown * sure * (1 - f.cut) * (0.7 + 0.3 * turned);
}

/**
 * What the face model found in a photo, said after the face's description in a hover card (2026-11-29): the face that
 * votes (its size, certainty, how much is cut off and how much it looks at the camera, and its strength), or, when
 * none counts, the largest and why not. [faces] null: the face model hasn't looked at the photo yet.
 */
export function faceNote(faces: readonly Face[] | null, vote: FaceVote): string {
  if (faces === null) return 'not looked at yet';
  if (faces.length === 0) return 'no face found';
  const pct = (x: number) => `${+(x * 100).toFixed(1)}%`;
  const about = (f: Face) => `${pct(f.w * f.h)} of the photo, ${f.score.toFixed(2)} sure, ${pct(f.cut)} cut off, ${pct(facing(f))} facing`;
  const of = faces.length > 1 ? ` of ${faces.length} faces` : '';
  let best: { face: Face; strength: number } | null = null;
  for (const face of faces) {
    const strength = oneFaceStrength(face, vote);
    if (strength !== null && (best === null || strength > best.strength)) best = { face, strength };
  }
  if (best !== null) return `strongest${of}: ${about(best.face)}; strength ${best.strength.toFixed(2)}`;
  const largest = faces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
  const why = [
    ...(largest.w * largest.h < vote.minSize ? [`smaller than ${pct(vote.minSize)}`] : []),
    ...(largest.score < vote.minCertainty ? [`less than ${vote.minCertainty} sure`] : []),
    ...(largest.cut > vote.maxCut ? [`more than ${pct(vote.maxCut)} cut off`] : []),
    ...(facing(largest) < vote.minFacing ? [`facing less than ${pct(vote.minFacing)}`] : []),
  ];
  return `${faces.length > 1 ? `none of ${faces.length} faces counts; the largest` : 'a face that doesn’t count'}: ${about(largest)}; ${why.join(', ')}`;
}

/**
 * Where People's descriptions score in a library: [typical], the median of each photo's best of them; [strongest], the
 * 99th percentile; [floor], below every one of them, for a photo with no face that counts.
 */
export interface FaceRange {
  typical: number;
  strongest: number;
  floor: number;
}

/** [FaceRange] over [rows] (each photo's scores), People's descriptions at the places [at]. */
export function faceRange(rows: Iterable<Float32Array>, at: readonly number[]): FaceRange {
  if (at.length === 0) throw new Error('People has no descriptions to measure the face vote against');
  const bests: number[] = [];
  let lowest = Infinity;
  for (const row of rows) {
    let best = -Infinity;
    for (const i of at) {
      const s = row[i]!;
      if (s > best) best = s;
      if (s < lowest) lowest = s;
    }
    bests.push(best);
  }
  if (bests.length === 0) throw new Error('The face vote needs scored photos to measure People against');
  bests.sort((a, b) => a - b);
  const quantile = (q: number) => bests[Math.min(bests.length - 1, Math.floor(q * bests.length))]!;
  return { typical: quantile(0.5), strongest: quantile(0.99), floor: lowest - 1 };
}

/** A face's score as one of People's descriptions: from [FaceRange.typical] up by [strength] × [weight] of the way to the strongest. */
export function faceScore(strength: number | null, range: FaceRange, weight: number): number {
  return strength === null ? range.floor : range.typical + weight * strength * (range.strongest - range.typical);
}

/** The scores and descriptions with the face vote, and how many photos the face model has looked at. */
export interface WithFaces {
  scored: ScoredAxis[];
  overlap: Overlap;
  rows: Map<MediaKey, Float32Array>;
  looked: number;
}

/**
 * [scored], [overlap] and [rows] with the face as one more of People's descriptions ([FACE_DESCRIPTION], last of
 * them), scored by [faceScore] from [faces] (by photo; a photo not looked at yet counts as without a face, and
 * [WithFaces.looked] says how many were). It overlaps with no other description, so it pools as a vote of its own.
 */
export function withFaceVote(scored: ScoredAxis[], overlap: Overlap, rows: ReadonlyMap<MediaKey, Float32Array>, faces: ReadonlyMap<MediaKey, readonly Face[]>, vote: FaceVote): WithFaces {
  const voter = faceVoter(scored, overlap, rows.values(), vote);
  const out = new Map<MediaKey, Float32Array>();
  let looked = 0;
  for (const [key, row] of rows) {
    const found = faces.get(key);
    if (found !== undefined) looked++;
    out.set(key, voter.row(row, found));
  }
  return { scored: voter.scored, overlap: voter.overlap, rows: out, looked };
}

/** [withFaceVote] a photo at a time: the descriptions and overlaps with the face, and [row] to give each photo its face's score. */
export interface FaceVoter {
  scored: ScoredAxis[];
  overlap: Overlap;
  /** A photo's scores with the face's: [found], the faces the face model found in it (undefined: not looked at yet). */
  row(row: Float32Array, found: readonly Face[] | undefined): Float32Array;
}

/** The [FaceVoter] of [withFaceVote], People's range measured over [rows]. */
export function faceVoter(scored: ScoredAxis[], overlap: Overlap, rows: Iterable<Float32Array>, vote: FaceVote): FaceVoter {
  const problem = faceVoteProblem(vote);
  if (problem !== null) throw new Error(`The face vote can’t be used: ${problem}`);
  const k = scored.findIndex((s) => s.category.id === FACE_CATEGORY && s.category.axis === 'subject');
  if (k < 0) throw new Error(`The face vote needs the People subject (id “${FACE_CATEGORY}”) in the list`);
  const people = scored[k]!;
  if (people.category.descriptions.includes(FACE_DESCRIPTION)) throw new Error('People already has the face vote');
  const start = scored.slice(0, k).reduce((n, s) => n + s.vectors.length, 0);
  const at = start + people.vectors.length;
  const width = overlap.width;
  if (scored.reduce((n, s) => n + s.vectors.length, 0) !== width) throw new Error(`The overlaps (${width}) don't fit the descriptions`);
  const range = faceRange(rows, people.vectors.map((_, i) => start + i));
  const dims = people.vectors[0]?.length ?? 0;
  const withFace = scored.map((s, i) => (i === k ? { category: { ...s.category, descriptions: [...s.category.descriptions, FACE_DESCRIPTION] }, vectors: [...s.vectors, new Float32Array(dims)] } : s));
  // The overlap with a row and column for the face at [at]: 1 with itself, 0 with the rest.
  const wider = width + 1;
  const values = new Float32Array(wider * wider);
  const from = (i: number) => (i < at ? i : i - 1);
  for (let a = 0; a < wider; a++) {
    for (let b = 0; b < wider; b++) {
      values[a * wider + b] = a === at || b === at ? (a === b ? 1 : 0) : overlap.values[from(a) * width + from(b)]!;
    }
  }
  return {
    scored: withFace,
    overlap: { width: wider, values },
    row: (row, found) => {
      if (row.length !== width) throw new Error(`A photo's scores (${row.length}) don't fit the descriptions (${width})`);
      const r = new Float32Array(wider);
      r.set(row.subarray(0, at), 0);
      r[at] = faceScore(found === undefined ? null : faceStrength(found, vote), range, vote.weight);
      r.set(row.subarray(at), at + 1);
      return r;
    },
  };
}
