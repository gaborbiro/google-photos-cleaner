// Reading Photo Cleaner's "Copy diagnostics" text (extension/src/app/shared/diagnostics.ts writes it) and comparing
// it with the test account's baseline (by-hand.json, firstScan). Pure: text in, numbers out. The text is the app's
// own words, so a change to how it words things shows here as "couldn't read", never as a pass.

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Sept: 8, Oct: 9, Nov: 10, Dec: 11 };
const num = (s) => Number(s.replace(/,/g, ''));

/** "14 Dec 2026, 23:01:02" in local time, as the app writes it; NaN if it doesn't read. */
export function parseTime(text) {
  const m = /^(\d{1,2}) (\w+) (\d{4}), (\d{2}):(\d{2}):(\d{2})$/.exec(text.trim());
  if (!m || MONTHS[m[2]] === undefined) return NaN;
  return new Date(Number(m[3]), MONTHS[m[2]], Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
}

/** "5 min 46 s", "2 h 2 min", "52 s", "3.5 s" in seconds; NaN if it doesn't read. */
export function parseDuration(text) {
  let seconds = 0;
  let any = false;
  for (const [, n, unit] of text.matchAll(/([\d.]+) (h|min|s)\b/g)) {
    seconds += Number(n) * (unit === 'h' ? 3600 : unit === 'min' ? 60 : 1);
    any = true;
  }
  return any ? seconds : NaN;
}

/** The runs listed under "Recent runs", latest first: { kind, startMs, endMs, seconds, status, version, lines }. */
function readRuns(text) {
  const section = text.split(/\nRecent runs[^\n]*\n/)[1]?.split(/\n\n(?=\S)/)[0] ?? '';
  const runs = [];
  for (const block of section.split(/\n(?=\d+\. )/)) {
    const head = /^\d+\. (library read|analysis) · (.+?) to (.+?) \((.+?)\) · (.+?) · version (\S+)/.exec(block);
    if (!head) continue;
    runs.push({ kind: head[1], startMs: parseTime(head[2]), endMs: parseTime(head[3]), seconds: parseDuration(head[4]), status: head[5], version: head[6], lines: block.split('\n').slice(1).map((l) => l.trim()) });
  }
  return runs;
}

/** A library read's request lines: { [part]: { pages, requestSeconds, waitedSeconds } }. */
function readParts(run) {
  const parts = {};
  for (const line of run.lines) {
    const m = /^(.+?): (\d[\d,]*) pages?, (.+?) in requests \(slowest .+?\), waited (.+)$/.exec(line);
    if (m) parts[m[1]] = { pages: num(m[2]), requestSeconds: parseDuration(m[3]), waitedSeconds: parseDuration(m[4]) };
  }
  return parts;
}

/**
 * What a check needs from the diagnostics: the version, Step 1's counts, the protection report's photo counts, the
 * problems logged, and the runs. Throws when an expected part doesn't read, saying which.
 */
export function readDiagnostics(text) {
  const need = (re, what) => {
    const m = re.exec(text);
    if (!m) throw new Error(`The diagnostics no longer say ${what} the way the check reads it; update tools/test-account/diagnostics.mjs.`);
    return m;
  };
  const step1 = need(/Step 1, read your library: (\S+)[^\n]*· library ([\d,]+) · favourites ([\d,]+) · archive ([\d,]+)[^\n]*· albums ([\d,]+) of ([\d,]+) read, ([\d,]+) could not be read/, 'Step 1\'s counts');
  // A block of the protection report: its title line, then its indented lines.
  const section = (title) => text.split(new RegExp(`\\n${title}\\n`))[1]?.split(/\n(?=\S)/)[0] ?? '';
  const count = (block, label) => {
    const m = new RegExp(`\\n?\\s*${label}: ([\\d,]+)`).exec(block);
    return m ? num(m[1]) : NaN;
  };
  const photos = section('Photos');
  const videos = section('Videos \\(outside clean-up scope\\)');
  const problems = /\nProblems: none/.test(text) ? [] : [...(text.split(/\nProblems, newest first[^\n]*\n/)[1]?.split(/\n\n(?=\S)/)[0] ?? '').matchAll(/^\d+\. (.+?) · version/gm)].map((m) => parseTime(m[1]));
  const runs = readRuns(text);
  return {
    version: need(/^Photo Cleaner (\S+)/, 'the version')[1],
    step1: { state: step1[1], library: num(step1[2]), favourites: num(step1[3]), archive: num(step1[4]), albumsRead: num(step1[5]), albums: num(step1[6]), albumsUnreadable: num(step1[7]) },
    protectionComplete: /\nProtection coverage complete\n/.test(text),
    photos: { enumerated: count(photos, 'Enumerated'), protected: count(photos, 'Protected'), eligible: count(photos, 'Eligible'), unknown: count(photos, 'Unknown \\(excluded\\)') },
    videos: { enumerated: count(videos, 'Enumerated'), eligible: count(videos, 'Eligible'), unknown: count(videos, 'Unknown \\(excluded\\)') },
    problemTimes: problems,
    runs: runs.map((r) => (r.kind === 'library read' ? { ...r, full: r.lines.includes('Full read'), parts: readParts(r) } : r)),
  };
}

/**
 * Compares a read diagnostics with the baseline, for the library read that started at or after [sinceMs].
 * Returns { ok, differences: [text], read: the run's numbers }. A difference is said in plain words, counts only.
 */
export function compareWithBaseline(diagnostics, baseline, sinceMs) {
  for (const key of ['library', 'albums', 'albumPages', 'favourites', 'archived', 'eligiblePhotos', 'eligibleVideos', 'unknown']) {
    if (!Number.isInteger(baseline[key])) throw new Error(`The baseline has no "${key}" (by-hand.json, firstScan).`);
  }
  const differences = [];
  const expect = (what, actual, wanted) => {
    if (actual !== wanted) differences.push(`${what}: ${Number.isNaN(actual) ? 'not read' : actual}, expected ${wanted}`);
  };
  const run = diagnostics.runs.find((r) => r.kind === 'library read' && r.startMs >= sinceMs);
  if (!run) differences.push('No library read started during the check');
  else if (run.status !== 'completed') differences.push(`The library read ${run.status}`);
  const s = diagnostics.step1;
  expect('Library', s.library, baseline.library);
  expect('Albums', s.albums, baseline.albums);
  expect('Albums read', s.albumsRead, baseline.albums);
  expect('Albums that could not be read', s.albumsUnreadable, 0);
  expect('Favourites', s.favourites, baseline.favourites);
  expect('Archived', s.archive, baseline.archived);
  if (!diagnostics.protectionComplete) differences.push('The protection report is not complete');
  expect('Eligible photos', diagnostics.photos.eligible, baseline.eligiblePhotos);
  expect('Eligible videos', diagnostics.videos.eligible, baseline.eligibleVideos);
  expect('Unknown photos', diagnostics.photos.unknown, baseline.unknown);
  const newProblems = diagnostics.problemTimes.filter((t) => Number.isNaN(t) || t >= sinceMs).length;
  if (newProblems > 0) differences.push(`${newProblems} problem${newProblems === 1 ? '' : 's'} logged during the check (see the diagnostics kept with the result)`);
  if (run?.full && run.parts['album contents']) expect('Album content pages', run.parts['album contents'].pages, baseline.albumPages);
  return {
    ok: differences.length === 0,
    differences,
    read: run ? { full: run.full, seconds: run.seconds, status: run.status, version: run.version, parts: run.parts } : null,
  };
}
