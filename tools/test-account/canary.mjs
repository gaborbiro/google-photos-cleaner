// The write canary on test1 (docs/roadmap.md, M7): one ordinary photo, through the real screens and queue.
//
// With the default protection Search offers only photos the shared rules call eligible. This takes the top result of a
// search, marks it, trashes it, waits until the queue has confirmed it in Google Photos' trash (job state COMPLETED, read
// back from it), presses Undo and waits until it is RESTORED. If Google changed how a trash or a restore is asked for,
// this is the check that notices, on made-up photos instead of a person's.
//
//   node canary.mjs
//
// Exit code 0 = passed, 1 = something differs or failed, 2 = it couldn't run. Prints no keys, titles or URLs.

import { ALBUM_PROTECTION_IS_ON, FIRST_RESULTS, check, closeAccount, freshSearch, main, openAccount, pause, say, trashAndRestore, until } from './driver.mjs';

const QUERY = 'colourful abstract shapes';

async function run() {
  const { browser, base } = await openAccount();
  try {
    const settings = await browser.open(`${base}#settings`);
    await pause(4000);
    check(await until(settings, ALBUM_PROTECTION_IS_ON, 60_000, 'the Albums padlock in Settings') === true, 'Protection "in an album" should be on at the start.');
    const search = await freshSearch(browser, base, QUERY);
    const { keys, ranked } = await until(search, FIRST_RESULTS(1), 60_000, 'the Search results to be readable');
    check(keys.length === 1 && ranked > 0, 'Search offered no photo to trash.');
    say(`Search offers ${ranked} eligible photos; taking the top one.`);
    await trashAndRestore(search, settings, keys);
  } finally {
    await closeAccount(browser);
  }
}

await main(run, 'Passed: an ordinary eligible photo was trashed and restored through the real queue.');
