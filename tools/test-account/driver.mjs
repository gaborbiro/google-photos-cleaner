// What the write checks (trash.mjs, canary.mjs) share: driving test1's Edge through Photo Cleaner's own screens,
// the way a person would, and reading the extension's database to see what the queue did. No keys, titles or URLs are
// ever printed.

import { browserDir, closeBrowser, openTestBrowser } from './browser.mjs';
import { connect, extensionId } from './cdp.mjs';

export const ACCOUNT = 'test1';
export const PORT = 9333;
/** How long the trash queue may take to confirm, or restore, a few photos. */
export const QUEUE_LIMIT_MS = 15 * 60 * 1000;

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
export const say = (text) => console.log(`${new Date().toLocaleTimeString('en-GB')} ${text}`);
/** The check ran and found a difference. Anything else that throws means it could not run. */
export class Failed extends Error {}
export const check = (ok, text) => { if (!ok) throw new Failed(text); };

/** Runs [expression] in [page] until it returns something other than null, undefined or false, up to [limitMs]. */
export async function until(page, expression, limitMs, what) {
  for (const stop = Date.now() + limitMs; Date.now() < stop; await pause(1000)) {
    const value = await page.evaluate(expression).catch((e) => (/context was destroyed|Cannot find context/.test(e.message) ? null : Promise.reject(e)));
    if (value !== null && value !== undefined && value !== false) return value;
  }
  throw new Failed(`Timed out waiting for ${what}.`);
}

/** An expression that opens Photo Cleaner's database and runs [body] (an async function body) with `all(store)`. */
export const dbRead = (body) => `(async () => {
  const dbs = await indexedDB.databases();
  const db = await new Promise((res, rej) => { const r = indexedDB.open(dbs[0].name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (s) => new Promise((res) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => res(r.result); });
  try { ${body} } finally { db.close(); }
})()`;

/** The newest trash job's state of each of [keys]. */
export const jobStates = (keys) => dbRead(`
  const keys = new Set(${JSON.stringify(keys)});
  const jobs = (await all('trashJobs')).filter((j) => keys.has(j.mediaKey));
  const newest = new Map();
  for (const j of jobs) if (!newest.has(j.mediaKey) || newest.get(j.mediaKey).id < j.id) newest.set(j.mediaKey, j);
  return [...newest.values()].map((j) => j.state);`);

/** Settings' padlock of the photos in albums (ui/JobCard.tsx, ProtectionToggles): a button, pressed while they are protected. */
const ALBUM_PADLOCK = `[...document.querySelectorAll('.protection-card button.protect-kind')].find((b) => b.textContent.trim() === 'Albums')`;

/** Sets the protection "in an album" with its padlock in Settings; returns 'on' or 'off' once it follows (false would read as "not yet"). */
export const SET_ALBUM_PROTECTION = (on) => `(async () => {
  const locked = () => { const b = ${ALBUM_PADLOCK}; return b ? b.getAttribute('aria-pressed') === 'true' : null; };
  if (locked() === null) return null;
  if (locked() !== ${on}) ${ALBUM_PADLOCK}.click();
  // The padlock follows the saved choice, which takes a moment to be written and read back.
  for (let i = 0; i < 40; i++) {
    if (locked() === ${on}) return '${on ? 'on' : 'off'}';
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
})()`;

export const ALBUM_PROTECTION_IS_ON = `(() => { const b = ${ALBUM_PADLOCK}; return b ? b.getAttribute('aria-pressed') === 'true' : null; })()`;

/** The protection "in an album" as 'on' or 'off' (until() takes false for "not yet"), null while Settings isn't drawn. */
export const ALBUM_PROTECTION_STATE = `(() => { const b = ${ALBUM_PADLOCK}; return b ? (b.getAttribute('aria-pressed') === 'true' ? 'on' : 'off') : null; })()`;

export const SEARCH = (query) => `(async () => {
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
export const WITH_MODEL = (body) => `(async () => {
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
export const OFFERED = (keys) => WITH_MODEL(`
  const keys = ${JSON.stringify(keys)};
  const has = () => keys.map((k) => model.shown.some((h) => h.mediaKey === k));
  for (let i = 0; i < 100 && !has().every(Boolean) && model.shown.length < model.ranked.length; i++) model.showMore();
  return { offered: has(), results: model.shown.length, ranked: model.ranked.length };`);

/** The keys of the first [count] results of the search, as they are shown. */
export const FIRST_RESULTS = (count) => WITH_MODEL(`
  return { keys: model.shown.slice(0, ${count}).map((h) => h.mediaKey), ranked: model.ranked.length };`);

/** Selects each of [keys] on its own and marks it for the trash (what a click and Space do). */
export const MARK = (keys) => WITH_MODEL(`
  for (const k of ${JSON.stringify(keys)}) {
    const index = model.shown.findIndex((h) => h.mediaKey === k);
    if (index < 0) return false;
    model.tileClicked(index, false, false);
    model.markSelected();
  }
  return true;`);

export async function searchResults(page, query) {
  await page.evaluate(`window.scrollTo(0, 0)`);
  await until(page, SEARCH(query), 60_000, 'the Search box');
  await until(page, `/best match/.test(document.body.innerText) ? true : null`, 5 * 60_000, 'the search results (the first search loads the AI model)');
  await pause(1500);
}

/** A fresh Search tab with the results of the query. */
export async function freshSearch(browser, base, query) {
  const page = await browser.open(`${base}#search`);
  await pause(3000);
  await searchResults(page, query);
  return page;
}

/**
 * Opens [account]'s Edge (test1 unless named) on a fresh copy of the build and returns what a check needs. Throws an error that is not a
 * Failed (it could not run) when the browser doesn't answer or Google Photos is not signed in.
 */
export async function openAccount(account = ACCOUNT) {
  const { version, copyDir } = await openTestBrowser(account, 'https://photos.google.com/', [`--remote-debugging-port=${PORT}`]);
  say(`Opened ${account}'s Edge with Photo Cleaner ${version}.`);
  const browser = await connect(PORT).catch((e) => { throw new Error(`Couldn't run: ${e.message}`); });
  try {
    await pause(15_000);
    const urls = await browser.pageUrls();
    if (urls.some((u) => /^https:\/\/accounts\.google\.com\//.test(u)) || !urls.some((u) => u.startsWith('https://photos.google.com/'))) {
      throw new Error("Couldn't run: Google Photos is not signed in (npm run open).");
    }
  } catch (e) {
    browser.close();
    await closeBrowser(browserDir(account));
    throw e;
  }
  return { browser, base: `chrome-extension://${extensionId(copyDir)}/review.html`, version };
}

export async function closeAccount(browser, account = ACCOUNT) {
  browser.close();
  await closeBrowser(browserDir(account));
}

/**
 * From a Search tab with exactly [keys] among its results: marks them (the button must say so), trashes them through
 * the real queue, waits until every one is confirmed in Google Photos' trash (COMPLETED, read back from it), then
 * presses Undo and waits until every one is RESTORED. [settings] is any tab of the extension, read for the jobs.
 */
export async function trashAndRestore(search, settings, keys) {
  check(await search.evaluate(MARK(keys)), 'The photos could not all be marked.');
  await pause(500);
  const trashButton = await search.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => /^D · Trash marked/.test(b.textContent.trim())); return b ? b.textContent.trim() : null; })()`);
  check(trashButton === `D · Trash marked (${keys.length})`, `Expected exactly ${keys.length} marked, the button says "${trashButton}".`);
  say(`Marked exactly the ${keys.length}.`);

  await search.evaluate(`[...document.querySelectorAll('button')].find((b) => /^D · Trash marked/.test(b.textContent.trim())).click()`);
  await until(search, `(() => { const b = [...document.querySelectorAll('[role=alertdialog] button')].find((b) => /Move to trash$/.test(b.textContent.trim())); if (!b) return null; b.click(); return true; })()`, 20_000, 'the trash confirmation');
  say("Confirmed \"Move to trash\"; waiting for the queue to confirm them in Google Photos' trash.");
  await until(settings, jobStates(keys), 20_000, 'the trash jobs to be queued');
  const trashed = await until(settings, `${jobStates(keys)}.then((s) => (s.length === ${keys.length} && s.every((x) => x === 'COMPLETED')) ? s : (s.some((x) => ['FAILED', 'BLOCKED'].includes(x)) ? ['STOP:' + s.join()] : null))`, QUEUE_LIMIT_MS, 'the photos to be confirmed in the trash');
  check(trashed.every((s) => s === 'COMPLETED'), `The queue ended with ${trashed.join(', ')}, not COMPLETED.`);
  say("Confirmed in Google Photos' trash (COMPLETED).");

  await search.evaluate(`[...document.querySelectorAll('button')].find((b) => /^Z · Undo/.test(b.textContent.trim())).click()`);
  const restored = await until(settings, `${jobStates(keys)}.then((s) => (s.length === ${keys.length} && s.every((x) => x === 'RESTORED')) ? s : (s.some((x) => ['FAILED', 'UNCERTAIN'].includes(x)) ? ['STOP:' + s.join()] : null))`, QUEUE_LIMIT_MS, 'the photos to be restored');
  check(restored.every((s) => s === 'RESTORED'), `The restore ended with ${restored.join(', ')}, not RESTORED.`);
  say('Restored (RESTORED), back in the library.');
}

/** The diagnostics text from Settings, as a person would copy it (as check.mjs reads it). */
export const DIAGNOSTICS = `(async () => {
  for (let i = 0; i < 120; i++) {
    const details = document.querySelector('.diagnostics-card details');
    if (details && !details.open) details.querySelector('summary').click();
    const box = document.querySelector('.diagnostics-card textarea');
    if (box && box.value) return box.value;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
})()`;

/** What a page shows, as text. */
export const PAGE_TEXT = `document.body.innerText`;

/** Presses the first button whose text is exactly [label] (or matches the pattern [label]) if it is there and enabled; says whether it did. */
export const CLICK_BUTTON = (label) => `(() => {
  const want = ${label instanceof RegExp ? label.toString() : JSON.stringify(label)};
  const b = [...document.querySelectorAll('button')].find((b) => (typeof want === 'string' ? b.textContent.trim() === want : want.test(b.textContent.trim())));
  if (!b || b.disabled) return false;
  b.click();
  return true;
})()`;

/** Whether a button with that text (or matching that pattern) is on the page, enabled or not. */
export const HAS_BUTTON = (label) => `[...document.querySelectorAll('button')].some((b) => ${label instanceof RegExp ? `${label.toString()}.test(b.textContent.trim())` : `b.textContent.trim() === ${JSON.stringify(label)}`})`;

/** Runs a check script's body and exits with its code: 0 passed, 1 failed, 2 could not run. */
export async function main(body, passedText) {
  try {
    await body();
    say(passedText);
    process.exit(0);
  } catch (e) {
    say(`${e instanceof Failed ? 'FAILED' : 'COULD NOT RUN'}: ${e.message}`);
    process.exit(e instanceof Failed ? 1 : 2);
  }
}
