import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareWithBaseline, parseDuration, parseTime, readDiagnostics } from '../diagnostics.mjs';

// The test account's diagnostics after its first scan (2026-12-14), cut to the parts the check reads, with the shared
// album added to the library and albums counts since (2026-12-26: library +2, albums +1; see by-hand.json, sharedAlbum).
const FIRST_SCAN = `Photo Cleaner 0.6.19.5 · diagnostics copied 14 Dec 2026, 23:07:57
Without photos, album names or account details. Answers from Google are described by their structure only: "key:44" is an ID of 44 characters, "s:12" a text of 12, "n" a large number.

Scan
Step 1, read your library: finished · library 2,012 · favourites 20 · archive 23 · Google’s screenshots 4 · albums 401 of 401 read, 0 could not be read
Step 2, analyse photos: running at analysing · 116 of 1,980 photos analysed · this run 105 of 1,969 · 0 could not be fetched · detail 140 · full speed

Protection
Protection coverage complete
Scan started 14 Dec 2026, 23:01, finished 14 Dec 2026, 23:06
Library: 2,012 entries in 5 pages, read to the end
Albums: 401 of 401 fully read and matching Google's counts
Photos
  Enumerated: 1,980
  Protected: 1,298
    favourite: 20
    in an album: 1,286
    archived: 23
    both favourite and in an album: 13
  Eligible: 682
  Unknown (excluded): 0
Videos (outside clean-up scope)
  Enumerated: 30
  Protected: 21
    favourite: 0
    in an album: 21
    archived: 0
    both favourite and in an album: 0
  Eligible: 9
  Unknown (excluded): 0
Blocking trashing: nothing

Problems: none in the last 30 days.

Recent runs, the latest first (2; the last 20 of 30 days are kept):
1. analysis · 14 Dec 2026, 23:06:48 to 14 Dec 2026, 23:07:40 (52 s) · stopped · version 0.6.19.6
   47 photos done of 1,980 (11 analysed before this run) · 0 previews failed · 0.9 photos/s over the run
2. library read · 14 Dec 2026, 23:01:02 to 14 Dec 2026, 23:06:48 (5 min 46 s) · completed · version 0.6.19.6
   Full read
   session check: 1 page, 0 s in requests (slowest 0 s), waited 0.3 s
   library: 5 pages, 3.5 s in requests (slowest 0.9 s), waited 1.5 s
   album list: 4 pages, 2.2 s in requests (slowest 0.6 s), waited 1.2 s
   album contents: 462 pages, 2 min 57 s in requests (slowest 2.6 s), waited 2 min 22 s
   Quick refresh check: no earlier read to compare with

Freezes: none in the last 30 days.
`;

const BASELINE = { library: 2012, albums: 401, albumPages: 462, favourites: 20, archived: 23, eligiblePhotos: 682, eligibleVideos: 9, unknown: 0 };
const BEFORE = new Date(2026, 11, 14, 23, 0, 0).getTime();

test('times and durations read as the app writes them', () => {
  assert.equal(parseTime('14 Dec 2026, 23:01:02'), new Date(2026, 11, 14, 23, 1, 2).getTime());
  assert.equal(parseTime('30 Sept 2022, 18:38:25'), new Date(2022, 8, 30, 18, 38, 25).getTime());
  assert.ok(Number.isNaN(parseTime('yesterday')));
  assert.equal(parseDuration('5 min 46 s'), 346);
  assert.equal(parseDuration('2 h 2 min'), 7320);
  assert.equal(parseDuration('3.5 s'), 3.5);
});

test('the first scan\'s diagnostics read whole', () => {
  const d = readDiagnostics(FIRST_SCAN);
  assert.equal(d.version, '0.6.19.5');
  assert.deepEqual(d.step1, { state: 'finished', library: 2012, favourites: 20, archive: 23, albumsRead: 401, albums: 401, albumsUnreadable: 0 });
  assert.equal(d.protectionComplete, true);
  assert.deepEqual(d.photos, { enumerated: 1980, protected: 1298, eligible: 682, unknown: 0 });
  assert.deepEqual(d.videos, { enumerated: 30, eligible: 9, unknown: 0 });
  assert.deepEqual(d.problemTimes, []);
  const read = d.runs.find((r) => r.kind === 'library read');
  assert.equal(read.full, true);
  assert.equal(read.seconds, 346);
  assert.deepEqual(read.parts['album contents'], { pages: 462, requestSeconds: 177, waitedSeconds: 142 });
});

test('the first scan matches its own baseline', () => {
  const result = compareWithBaseline(readDiagnostics(FIRST_SCAN), BASELINE, BEFORE);
  assert.deepEqual(result.differences, []);
  assert.equal(result.ok, true);
  assert.equal(result.read.seconds, 346);
});

test('a changed count, a problem or no fresh read fails the check, saying what', () => {
  const changed = FIRST_SCAN.replace('Eligible: 682', 'Eligible: 700').replace('favourites 20', 'favourites 19');
  assert.deepEqual(compareWithBaseline(readDiagnostics(changed), BASELINE, BEFORE).differences, ['Favourites: 19, expected 20', 'Eligible photos: 700, expected 682']);
  const problem = FIRST_SCAN.replace('Problems: none in the last 30 days.', 'Problems, newest first (1; the last 50 of 30 days are kept):\n1. 14 Dec 2026, 23:03:00 · version 0.6.19.6 · scan: stopped\n   PROTOCOL · ...');
  assert.deepEqual(compareWithBaseline(readDiagnostics(problem), BASELINE, BEFORE).differences, ['1 problem logged during the check (see the diagnostics kept with the result)']);
  const later = new Date(2026, 11, 15, 9, 0, 0).getTime();
  assert.deepEqual(compareWithBaseline(readDiagnostics(FIRST_SCAN), BASELINE, later).differences, ['No library read started during the check']);
});

test('a baseline missing a count stops the check instead of comparing with nothing', () => {
  const { favourites, ...missing } = BASELINE;
  assert.throws(() => compareWithBaseline(readDiagnostics(FIRST_SCAN), missing, BEFORE), /no "favourites"/);
});

test('the committed baseline has every count the check compares', async () => {
  const { readFileSync } = await import('node:fs');
  const baseline = JSON.parse(readFileSync(new URL('../by-hand.json', import.meta.url), 'utf8')).firstScan;
  assert.deepEqual(compareWithBaseline(readDiagnostics(FIRST_SCAN), baseline, BEFORE).differences, []);
});

test('diagnostics worded differently say so instead of passing', () => {
  assert.throws(() => readDiagnostics(FIRST_SCAN.replace('Step 1, read your library', 'Step 1, reading')), /no longer say Step 1/);
});
