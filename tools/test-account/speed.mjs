// Speed against earlier checks on the same laptop (docs/roadmap.md, M7, "Speed benchmark"). Only Photo Cleaner's own
// share of a library read is compared: its pauses and the time not spent waiting for Google's answers. Google's own
// speed varies a lot from day to day (for others, 11 against 46 minutes for the same library), so it is only reported.

/** How many earlier comparable checks are compared with, and how many are needed before any comparison. */
export const RUNS = 5;
export const MIN_RUNS = 3;
/** Slower means more than half again as long and at least 30 s more, so a quiet day's noise isn't an alarm. */
export const FACTOR = 1.5;
export const SLACK_SECONDS = 30;

const sum = (parts, key) => Object.values(parts).reduce((total, part) => total + part[key], 0);

/** A read's timings: the whole, Google's answers, and Photo Cleaner's own share (pauses and time unexplained). */
export function readTimes(read) {
  const google = sum(read.parts, 'requestSeconds');
  return { total: read.seconds, google, ours: read.seconds - google };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const round = (seconds) => Math.round(seconds * 10) / 10;

/**
 * Compares a check's read with the earlier checks' results (oldest first). Comparable: passed, plugged in, a completed
 * read of the same kind (full read or quick refresh). Results from before power was recorded aren't comparable.
 */
export function compareSpeed(current, earlier) {
  const kind = current.read.full ? 'full read' : 'quick refresh';
  const kinds = current.read.full ? 'full reads' : 'quick refreshes';
  if (current.plugged !== true) return { compared: false, kind, reason: 'on battery, so not compared' };
  const like = earlier
    .filter((r) => r.ok && r.plugged === true && r.read?.status === 'completed' && r.read.full === current.read.full)
    .slice(-RUNS);
  const now = readTimes(current.read);
  const times = { ours: round(now.ours), google: round(now.google) };
  if (like.length < MIN_RUNS) {
    return { compared: false, kind, times, reason: `${like.length} earlier plugged-in ${kinds} to compare with, ${MIN_RUNS} needed` };
  }
  const usual = { ours: round(median(like.map((r) => readTimes(r.read).ours))), google: round(median(like.map((r) => readTimes(r.read).google))) };
  const slower = now.ours > usual.ours * FACTOR && now.ours - usual.ours >= SLACK_SECONDS;
  return { compared: true, kind, kinds, times, usual, runs: like.length, slower };
}
