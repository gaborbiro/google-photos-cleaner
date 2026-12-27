// How much a photo's category moves as more of the library is analysed. Clutter judges each photo against the
// analysed library (the face vote's range and the descriptions' overlap are measured over it: categories/sorting.ts),
// and the analysis goes newest first, so a photo sorted early is judged against the newest photos only.
//
// The photos here are made up (their real fingerprints exist only in a user's browser): each is mostly one of the
// shipped list's descriptions, plus another and noise, and the newest fifth is skewed to a few kinds, as a recent
// era is. So this measures the mechanism, not a real library's numbers. Point `sortedAt` at real fingerprints to
// get those.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Face } from '../../src/app/ai/faces';
import { FINGERPRINTS_FILE, readFingerprints } from '../../src/app/categories/fingerprints';
import { sortLibrary, type SortedPhoto } from '../../src/app/categories/sorting';
import { AXIS_LIST, STARTING_AXIS_SETTINGS } from '../../src/app/search/clutterAxes';
import { mk } from './fakes';

const LIST = AXIS_LIST;
const SETTINGS = STARTING_AXIS_SETTINGS.raw;
const FINGERPRINTS = readFingerprints(JSON.parse(readFileSync(resolve(import.meta.dirname, '../../static-app', FINGERPRINTS_FILE), 'utf8')));
const DESCRIPTIONS = LIST.categories.flatMap((c) => c.descriptions).filter((d) => FINGERPRINTS.has(d));

/** A seeded random number in [0, 1): the same every run. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function library(count: number, newestShare: number, seed: number): SortedPhoto[] {
  const rand = random(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const dims = FINGERPRINTS.get(DESCRIPTIONS[0]!)!.length;
  // The recent era: a handful of kinds make most of it.
  const recent = DESCRIPTIONS.slice(0, 6);
  return Array.from({ length: count }, (_, i) => {
    const isNew = i < count * newestShare;
    const main = isNew && rand() < 0.7 ? recent[Math.floor(rand() * recent.length)]! : DESCRIPTIONS[Math.floor(rand() * DESCRIPTIONS.length)]!;
    const other = DESCRIPTIONS[Math.floor(rand() * DESCRIPTIONS.length)]!;
    const a = FINGERPRINTS.get(main)!;
    const b = FINGERPRINTS.get(other)!;
    const vector = new Float32Array(dims);
    let norm = 0;
    for (let k = 0; k < dims; k++) {
      vector[k] = a[k]! + 0.4 * b[k]! + 0.3 * gauss() / Math.sqrt(dims);
      norm += vector[k]! ** 2;
    }
    norm = Math.sqrt(norm);
    for (let k = 0; k < dims; k++) vector[k] = vector[k]! / norm;
    return {
      mediaKey: mk(`p-${i}`),
      vector,
      // Newest first: index 0 is the newest.
      takenAtMs: new Date(2026, 0, 1).getTime() - i * 3_600_000,
      takenOffsetMs: null,
      faces: [] as Face[],
      googleScreenshot: false,
      quality: { sharpness: 500, brightness: 120, clippedDark: 0, clippedBright: 0, width: 512, height: 384 },
    };
  });
}

const sortedAt = (photos: SortedPhoto[]) => sortLibrary(photos, LIST, SETTINGS, FINGERPRINTS, () => {}, async () => {});

/** Every category shown as clutter ("is it clutter?" is what a trashing rests on). */
const CLUTTER = new Set(LIST.categories.filter((c) => c.verdict === 'clutter').map((c) => c.id));

/** A real library's numbers, from a lab request's `exportPhotos` (photos.json): REAL_PHOTOS names the file. Never committed. */
function realLibrary(path: string): SortedPhoto[] {
  const file = JSON.parse(readFileSync(path, 'utf8')) as { vectors: Record<string, string>; model: string; photos: { i: number; takenAtMs: number; takenOffsetMs: number | null; quality: SortedPhoto['quality']; faces: Face[] | null }[] };
  const vectors = readFingerprints({ model: file.model, descriptions: file.vectors });
  // The Categories tab sorts photos whose faces were looked for; so does this.
  return file.photos
    .filter((p) => p.faces !== null)
    .map((p) => ({ mediaKey: mk(`r-${p.i}`), vector: vectors.get(String(p.i).padStart(7, '0'))!, takenAtMs: p.takenAtMs, takenOffsetMs: p.takenOffsetMs, faces: p.faces!, googleScreenshot: false, quality: p.quality }));
}

describe.skipIf(!process.env.REAL_PHOTOS)('the same on a real library (REAL_PHOTOS=<path to photos.json>)', () => {
  it.each([0.1, 0.2, 0.5])('the newest %s of it sorted alone against all of it', async (share) => {
    const all = realLibrary(process.env.REAL_PHOTOS!);
    const newest = all.slice(0, Math.floor(all.length * share));
    const alone = await sortedAt(newest);
    const withAll = await sortedAt(all);
    let moved = 0;
    let flips = 0;
    for (let i = 0; i < newest.length; i++) {
      const was = alone[i]!.category.id;
      const now = withAll[i]!.category.id;
      if (was !== now) moved++;
      if (CLUTTER.has(was) !== CLUTTER.has(now)) flips++;
    }
    const pct = (n: number) => `${((100 * n) / newest.length).toFixed(1)}%`;
    console.log(`REAL: newest ${newest.length} of ${all.length}: category changed ${moved} (${pct(moved)}), clutter status changed ${flips} (${pct(flips)}).`);
    expect(newest.length).toBeGreaterThan(0);
  }, 300_000);
});

describe('how much sorting moves as more of the library is analysed', () => {
  it('the newest fifth sorted alone against the whole library: how many photos change category, or clutter status', async () => {
    const all = library(5_000, 0.2, 7);
    const newest = all.slice(0, 1_000);
    const alone = await sortedAt(newest);
    const withAll = await sortedAt(all);
    // Sorted the same set again, nothing may move (the sort is deterministic).
    expect(await sortedAt(newest)).toEqual(alone);

    let moved = 0;
    let clutterFlips = 0;
    let intoClutter = 0;
    let outOfClutter = 0;
    for (let i = 0; i < newest.length; i++) {
      const was = alone[i]!.category.id;
      const now = withAll[i]!.category.id;
      if (was !== now) moved++;
      const wasClutter = CLUTTER.has(was);
      const nowClutter = CLUTTER.has(now);
      if (wasClutter !== nowClutter) {
        clutterFlips++;
        if (nowClutter) intoClutter++;
        else outOfClutter++;
      }
    }
    const pct = (n: number) => `${((100 * n) / newest.length).toFixed(1)}%`;
    console.log(
      `Newest ${newest.length} of ${all.length} photos, sorted alone then with all: ` +
        `category changed ${moved} (${pct(moved)}); clutter status changed ${clutterFlips} (${pct(clutterFlips)}): ` +
        `${intoClutter} became clutter, ${outOfClutter} stopped being clutter.`,
    );
    expect(moved).toBeLessThan(newest.length);
  }, 120_000);
});
