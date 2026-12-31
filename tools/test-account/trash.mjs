// The shared-photo trash-and-restore check on test1 (README.md, "By hand, afterwards"; docs/roadmap.md, M7).
//
// The two photos test1 saved from test2's shared album are copies in test1's library, and the shared album keeps
// them protected ("in an album", matched by their dedup key). This check, through the real screens and queue:
//   1. finds them in the extension's database (library photos whose dedup key is in a shared album);
//   2. with the default protection, Search must not offer them;
//   3. turns "in an album" protection off in Settings, searches again, marks exactly those two, trashes them;
//   4. waits until the queue has confirmed both in Google Photos' trash (job state COMPLETED, read back from it);
//   5. presses Undo (Z) and waits until both are RESTORED (back in the library);
//   6. always puts the protection back, even after a failure.
//
//   node trash.mjs --dry     steps 1 to 3 up to marking the two photos, trashes nothing
//   node trash.mjs           the whole check (writes to test1: trash and restore)
//
// Exit code 0 = passed, 1 = something differs or failed, 2 = it couldn't run. Prints no keys, titles or URLs.

import {
  ALBUM_PROTECTION_IS_ON, Failed, OFFERED, SET_ALBUM_PROTECTION, check, closeAccount, dbRead, freshSearch, main, openAccount, pause, say, trashAndRestore, until,
} from './driver.mjs';

const DRY = process.argv.includes('--dry');
// Search keeps the 300 best matches of a query, of about 680 photos it may offer: try these until one has both.
const QUERIES = ['colourful abstract shapes', 'diagonal stripes', 'concentric circles', 'grid of coloured squares', 'mountains and a sun', 'triangles', 'green and blue', 'red and purple', 'rings', 'sunset over hills', 'grainy texture', 'pink', 'dark colours', 'bright yellow', 'orange', 'circles and ovals', 'rectangles', 'horizon', 'blue sky', 'noise'];

/** The library photos saved from a shared album: their keys, from the latest completed scan. */
const SHARED_COPIES = dbRead(`
  const runs = (await all('runs')).filter((r) => r.status === 'COMPLETED');
  const run = runs.reduce((a, b) => (b.id > a.id ? b : a));
  // A quick refresh carries unchanged albums over from the full read it builds on: read albums from there on.
  const albumRuns = new Set(runs.filter((r) => r.id >= (run.basisRunId ?? run.id) && r.id <= run.id).map((r) => r.id));
  const shared = new Set((await all('albums')).filter((a) => albumRuns.has(a.runId) && a.isShared).map((a) => a.albumKey));
  const dedups = new Set((await all('albumMembers')).filter((m) => albumRuns.has(m.runId) && shared.has(m.albumKey)).map((m) => m.dedupKey));
  const copies = (await all('items')).filter((i) => i.runId === run.id && dedups.has(i.dedupKey));
  return { sharedAlbums: shared.size, keys: copies.map((i) => i.mediaKey), types: copies.map((i) => i.mediaType) };`);

async function run() {
  const { browser, base } = await openAccount();
  let settings = null;
  try {
    settings = await browser.open(`${base}#settings`);
    await pause(4000);

    // 1. The two photos.
    const shared = await until(settings, SHARED_COPIES, 60_000, 'the scan data');
    check(shared.sharedAlbums === 1, `Expected 1 shared album, found ${shared.sharedAlbums} (by-hand.json, sharedAlbum).`);
    check(shared.keys.length === 2, `Expected the 2 saved photos in the library, found ${shared.keys.length}.`);
    check(shared.types.every((t) => t === 'PHOTO'), 'The saved shared photos should be photos.');
    const keys = shared.keys;
    say('Found the 2 saved shared photos in the library.');

    // 2. Protected by default: not offered.
    check(await settings.evaluate(ALBUM_PROTECTION_IS_ON) === true, 'Protection "in an album" should be on at the start.');
    let search = await freshSearch(browser, base, QUERIES[0]);
    const before = await until(search, OFFERED(keys), 60_000, 'the Search results to be readable');
    check(before.ranked > 0, 'Search ranked no photos with the protection on.');
    check(!before.offered.some(Boolean), 'Search offered a photo from the shared album while "in an album" protection was on.');
    say(`Protected: Search ranked ${before.ranked} photos, neither of the 2 saved shared ones.`);
    await search.close();

    // 3. Protection off, search again.
    check(await until(settings, SET_ALBUM_PROTECTION(false), 30_000, 'the Albums padlock in Settings') === 'off', 'Could not turn "in an album" protection off.');
    say('Turned "in an album" protection off.');
    let open = null;
    let found = false;
    for (const q of QUERIES) {
      search = await freshSearch(browser, base, q);
      open = await until(search, OFFERED(keys), 60_000, 'the Search results to be readable');
      if (open.offered.every(Boolean)) { found = true; break; }
      await search.close();
    }
    check(found, `With "in an album" protection off, none of ${QUERIES.length} searches had both saved shared photos among their 300 best matches.`);
    say(`Search now offers both (of ${open.ranked} ranked).`);
    if (DRY) { say('--dry: stopping before marking anything.'); return; }

    // 4 and 5. Trash them through the queue, then undo.
    await trashAndRestore(search, settings, keys);
  } finally {
    if (settings) {
      try {
        const back = await until(settings, SET_ALBUM_PROTECTION(true), 30_000, 'the Albums padlock in Settings');
        say(back === 'on' ? 'Put "in an album" protection back on.' : 'COULD NOT put "in an album" protection back on: do it in Settings.');
      } catch (e) {
        say(`COULD NOT put "in an album" protection back on (${e.message}): do it in Settings.`);
      }
    }
    await closeAccount(browser);
  }
}

await main(run, DRY ? 'Dry run passed.' : 'Passed: the saved shared photos were protected, then trashed and restored through the real queue.');
