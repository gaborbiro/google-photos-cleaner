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

import { browserDir, closeBrowser, openTestBrowser } from './browser.mjs';
import { connect, extensionId } from './cdp.mjs';

const ACCOUNT = 'test1';
const PORT = 9333;
const DRY = process.argv.includes('--dry');
// Search keeps the 300 best matches of a query, of about 680 photos it may offer: try these until one has both.
const QUERIES = ['colourful abstract shapes', 'diagonal stripes', 'concentric circles', 'grid of coloured squares', 'mountains and a sun', 'triangles', 'green and blue', 'red and purple', 'rings', 'sunset over hills', 'grainy texture', 'pink', 'dark colours', 'bright yellow', 'orange', 'circles and ovals', 'rectangles', 'horizon', 'blue sky', 'noise'];
const QUEUE_LIMIT_MS = 15 * 60 * 1000;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (text) => console.log(`${new Date().toLocaleTimeString('en-GB')} ${text}`);
class Failed extends Error {}
const check = (ok, text) => { if (!ok) throw new Failed(text); };

/** Runs [fn] (a function's source) in [page] until it returns something other than null, up to [limitMs]. */
async function until(page, expression, limitMs, what) {
  for (const stop = Date.now() + limitMs; Date.now() < stop; await pause(1000)) {
    const value = await page.evaluate(expression).catch((e) => (/context was destroyed|Cannot find context/.test(e.message) ? null : Promise.reject(e)));
    if (value !== null && value !== undefined && value !== false) return value;
  }
  throw new Failed(`Timed out waiting for ${what}.`);
}

const dbRead = (body) => `(async () => {
  const dbs = await indexedDB.databases();
  const db = await new Promise((res, rej) => { const r = indexedDB.open(dbs[0].name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (s) => new Promise((res) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => res(r.result); });
  try { ${body} } finally { db.close(); }
})()`;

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

const jobStates = (keys) => dbRead(`
  const keys = new Set(${JSON.stringify(keys)});
  const jobs = (await all('trashJobs')).filter((j) => keys.has(j.mediaKey));
  const newest = new Map();
  for (const j of jobs) if (!newest.has(j.mediaKey) || newest.get(j.mediaKey).id < j.id) newest.set(j.mediaKey, j);
  return [...newest.values()].map((j) => j.state);`);

/** Sets the Settings checkbox of the protection "in an album"; returns whether it is now checked. */
const SET_ALBUM_PROTECTION = (on) => `(async () => {
  const find = () => [...document.querySelectorAll('input[type=checkbox]')].find((b) => /in an album/.test(b.closest('label')?.textContent ?? ''));
  if (!find()) return null;
  if (find().checked !== ${on}) find().click();
  // The box is controlled: it follows the saved choice, which takes a moment to be written and read back.
  for (let i = 0; i < 40; i++) {
    if (find().checked === ${on}) return '${on ? 'on' : 'off'}';
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
})()`;

const SEARCH = (query) => `(async () => {
  const input = document.querySelector('input[type=search]');
  if (!input) return null;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(input, ${JSON.stringify(query)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Search').pop().click();
  return true;
})()`;

/**
 * Reaches the Search tab's model (the React component's `model` prop) and runs [body] with it. The grid draws only
 * the tiles near the screen and 48 results at a time, so scanning tiles missed photos; the model knows every result.
 */
const WITH_MODEL = (body) => `(async () => {
  const root = document.getElementById('root') ?? document.body.firstElementChild;
  const key = Object.keys(root).find((k) => k.startsWith('__reactContainer$'));
  if (!key) return null;
  let model = null;
  const stack = [root[key]];
  while (stack.length > 0 && !model) {
    const f = stack.pop();
    if (!f) continue;
    if (f.memoizedProps && f.memoizedProps.model && typeof f.memoizedProps.model.tileClicked === 'function') model = f.memoizedProps.model;
    stack.push(f.sibling, f.child);
  }
  if (!model) return null;
  ${body}
})()`;

/** Widens the results ("Show more") until every key of [keys] is among them or there are no more; says which are. */
const OFFERED = (keys) => WITH_MODEL(`
  const keys = ${JSON.stringify(keys)};
  const has = () => keys.map((k) => model.shown.some((h) => h.mediaKey === k));
  for (let i = 0; i < 100 && !has().every(Boolean) && model.shown.length < model.ranked.length; i++) model.showMore();
  return { offered: has(), results: model.shown.length, ranked: model.ranked.length };`);

/** Selects each of [keys] on its own and marks it for the trash (what a click and Space do). */
const MARK = (keys) => WITH_MODEL(`
  for (const k of ${JSON.stringify(keys)}) {
    const index = model.shown.findIndex((h) => h.mediaKey === k);
    if (index < 0) return false;
    model.tileClicked(index, false, false);
    model.markSelected();
  }
  return true;`);

async function searchResults(page, query) {
  await page.evaluate(`window.scrollTo(0, 0)`);
  await until(page, SEARCH(query), 60_000, 'the Search box');
  await until(page, `/best match/.test(document.body.innerText) ? true : null`, 5 * 60_000, 'the search results (the first search loads the AI model)');
  await pause(1500);
}

/** A fresh Search tab with the results of the query. */
async function freshSearch(browser, base, query = QUERIES[0]) {
  const page = await browser.open(`${base}#search`);
  await pause(3000);
  await searchResults(page, query);
  return page;
}

async function run() {
  const { version, copyDir } = await openTestBrowser(ACCOUNT, 'https://photos.google.com/', [`--remote-debugging-port=${PORT}`]);
  say(`Opened ${ACCOUNT}'s Edge with Photo Cleaner ${version}.`);
  const browser = await connect(PORT).catch((e) => { throw new Error(`Couldn't run: ${e.message}`); });
  const id = extensionId(copyDir);
  const base = `chrome-extension://${id}/review.html`;
  let settings = null;
  try {
    await pause(15_000);
    const urls = await browser.pageUrls();
    if (urls.some((u) => /^https:\/\/accounts\.google\.com\//.test(u)) || !urls.some((u) => u.startsWith('https://photos.google.com/'))) {
      throw new Error("Couldn't run: Google Photos is not signed in (npm run open).");
    }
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
    check(await settings.evaluate(`(() => { const b = [...document.querySelectorAll('input[type=checkbox]')].find((b) => /in an album/.test(b.closest('label')?.textContent ?? '')); return b ? b.checked : null; })()`) === true,
      'Protection "in an album" should be on at the start.');
    let search = await freshSearch(browser, base);
    const before = await until(search, OFFERED(keys), 60_000, 'the Search results to be readable');
    check(before.ranked > 0, 'Search ranked no photos with the protection on.');
    check(!before.offered.some(Boolean), 'Search offered a photo from the shared album while "in an album" protection was on.');
    say(`Protected: Search ranked ${before.ranked} photos, neither of the 2 saved shared ones.`);
    await search.close();

    // 3. Protection off, search again.
    check(await until(settings, SET_ALBUM_PROTECTION(false), 30_000, 'the Settings checkbox') === 'off', 'Could not turn "in an album" protection off.');
    say('Turned "in an album" protection off.');
    let open = null;
    let query = null;
    for (const q of QUERIES) {
      search = await freshSearch(browser, base, q);
      open = await until(search, OFFERED(keys), 60_000, 'the Search results to be readable');
      if (open.offered.every(Boolean)) { query = q; break; }
      await search.close();
    }
    check(query !== null, `With "in an album" protection off, none of ${QUERIES.length} searches had both saved shared photos among their 300 best matches.`);
    say(`Search now offers both (of ${open.ranked} ranked).`);
    if (DRY) { say('--dry: stopping before marking anything.'); return; }

    // Marking: select each of the two and press Space, as a person would.
    check(await search.evaluate(MARK(keys)), 'The two saved shared photos could not both be marked.');
    await pause(500);
    const trashButton = await search.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => /^D · Trash marked/.test(b.textContent.trim())); return b ? b.textContent.trim() : null; })()`);
    check(trashButton === 'D · Trash marked (2)', `Expected exactly 2 marked photos, the button says "${trashButton}".`);
    say('Marked exactly the 2 saved shared photos.');

    // 4. Trash them through the queue.
    await search.evaluate(`[...document.querySelectorAll('button')].find((b) => /^D · Trash marked/.test(b.textContent.trim())).click()`);
    await until(search, `(() => { const b = [...document.querySelectorAll('[role=alertdialog] button')].find((b) => /Move to trash$/.test(b.textContent.trim())); if (!b) return null; b.click(); return true; })()`, 20_000, 'the trash confirmation');
    say('Confirmed "Move to trash"; waiting for the queue to confirm both in Google Photos\' trash.');
    const trashed = await until(settings, jobStates(keys), 20_000, 'the trash jobs to be queued').then(() => until(settings, `${jobStates(keys)}.then((s) => (s.length === 2 && s.every((x) => x === 'COMPLETED')) ? s : (s.some((x) => ['FAILED', 'BLOCKED'].includes(x)) ? ['STOP:' + s.join()] : null))`, QUEUE_LIMIT_MS, 'both photos to be confirmed in the trash'));
    check(trashed.every((s) => s === 'COMPLETED'), `The queue ended with ${trashed.join(', ')}, not COMPLETED.`);
    say('Both photos are confirmed in Google Photos\' trash (COMPLETED).');

    // 5. Undo restores them.
    await search.evaluate(`[...document.querySelectorAll('button')].find((b) => /^Z · Undo/.test(b.textContent.trim())).click()`);
    const restored = await until(settings, `${jobStates(keys)}.then((s) => (s.length === 2 && s.every((x) => x === 'RESTORED')) ? s : (s.some((x) => ['FAILED', 'UNCERTAIN'].includes(x)) ? ['STOP:' + s.join()] : null))`, QUEUE_LIMIT_MS, 'both photos to be restored');
    check(restored.every((s) => s === 'RESTORED'), `The restore ended with ${restored.join(', ')}, not RESTORED.`);
    say('Both photos are restored (RESTORED), back in the library.');
  } finally {
    if (settings) {
      try {
        const back = await until(settings, SET_ALBUM_PROTECTION(true), 30_000, 'the Settings checkbox');
        say(back === 'on' ? 'Put "in an album" protection back on.' : 'COULD NOT put "in an album" protection back on: do it in Settings.');
      } catch (e) {
        say(`COULD NOT put "in an album" protection back on (${e.message}): do it in Settings.`);
      }
    }
    browser.close();
    await closeBrowser(browserDir(ACCOUNT));
  }
}

try {
  await run();
  say(DRY ? 'Dry run passed.' : 'Passed: the saved shared photos were protected, then trashed and restored through the real queue.');
  process.exit(0);
} catch (e) {
  say(`${e instanceof Failed ? 'FAILED' : 'COULD NOT RUN'}: ${e.message}`);
  process.exit(e instanceof Failed ? 1 : 2);
}
