// The start-up test (`npm run startup`, docs/browser-startup-test.md): opens the very ZIPs a release sends to the stores
// in the real Chrome, Edge and Firefox, before anything is sent. In each browser, in an empty profile of its own:
//   1. the release before is installed, opened, and a setting is saved in it;
//   2. this release is installed over it, as a store update does;
//   3. the setting is still there, on the Settings tab too, and the database is the new version's;
//   4. the popup gets an answer from the background, the review tab draws, the background page starts, and the AI's
//      runtime loads under the extension's own security policy.
// Any error a page or the background logs fails it. It opens no Google page and needs no account, so what it can't tell
// is whether scanning, analysing and trashing work: that is the test account's check (docs/test-account-gate.md).
//
//   node scripts/browserStartup.mjs --chrome <zip> --firefox <zip> --previous <folder with the last release's ZIPs>
//                                   [--only chrome,edge,firefox]
//
// Exit code 0: every browser passed; 1: something failed, or a browser couldn't be tested.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { startChromium, startFirefox } from './browserDrivers.mjs';
import { unzip } from './unzip.mjs';

/** What each browser gets: Edge is sent Chrome's ZIP. */
const PACKAGE_OF = { chrome: 'chrome', edge: 'chrome', firefox: 'firefox' };
export const BROWSERS = Object.keys(PACKAGE_OF);

/** The browsers named in [only] ("chrome,firefox"), or all of them. Throws on a name it doesn't know. */
export function chosenBrowsers(only) {
  if (only === undefined) return BROWSERS;
  const names = only.split(',').map((name) => name.trim());
  const unknown = names.filter((name) => !BROWSERS.includes(name));
  if (unknown.length > 0) throw new Error(`Unknown browser: ${unknown.join(', ')}. Known: ${BROWSERS.join(', ')}.`);
  return names;
}

/** The last release's ZIP for [kind] ('chrome' or 'firefox') among [files]. Throws unless there is exactly one. */
export function previousZip(files, kind) {
  const name = kind === 'firefox' ? /^photo-cleaner-firefox-\d+(\.\d+){2,3}\.zip$/ : /^photo-cleaner-\d+(\.\d+){2,3}\.zip$/;
  const found = files.filter((file) => name.test(file));
  if (found.length !== 1) throw new Error(`Expected one ${kind} ZIP of the last release, found ${found.length === 0 ? 'none' : found.join(', ')}.`);
  return found[0];
}

const ACCOUNT = 'startup-test';
/** Not the default (300), so a lost setting can't pass for a kept one. */
const LIMIT = 4321;

const SAVE_SETTING = `(async () => {
  const db = await new Promise((done, fail) => { const r = indexedDB.open('photo-cleaner'); r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error); });
  const tx = db.transaction('preferences', 'readwrite');
  tx.objectStore('preferences').put({ account: '${ACCOUNT}', autoAnalysisLimit: ${LIMIT} });
  await new Promise((done, fail) => { tx.oncomplete = done; tx.onabort = () => fail(tx.error); });
  const version = db.version;
  db.close();
  return version;
})()`;

const READ_SETTING = `(async () => {
  const db = await new Promise((done, fail) => { const r = indexedDB.open('photo-cleaner'); r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error); });
  const saved = await new Promise((done, fail) => { const r = db.transaction('preferences').objectStore('preferences').get('${ACCOUNT}'); r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error); });
  const version = db.version;
  db.close();
  return { version, limit: saved?.autoAnalysisLimit ?? null };
})()`;

/** Loads the AI's runtime as the background page does: its script imported, its WebAssembly compiled. */
const LOAD_RUNTIME = `(async () => {
  const base = chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify');
  const script = await import(base + '.mjs');
  const wasm = await WebAssembly.compile(await (await fetch(base + '.wasm')).arrayBuffer());
  return typeof script.default === 'function' && WebAssembly.Module.exports(wasm).length > 0;
})()`;

const DB_READY = `indexedDB.databases().then((all) => all.some((db) => db.name === 'photo-cleaner' && db.version > 1))`;
const bodyHas = (text) => `document.body?.innerText.includes(${JSON.stringify(text)}) === true`;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Waits until [expression] is true in [page]; says what the page showed instead when it never is. */
async function until(page, expression, what, waitMs = 45_000) {
  let last = null;
  for (const end = Date.now() + waitMs; Date.now() < end; await pause(200)) {
    try {
      if (await page.evaluate(expression) === true) return;
      last = null;
    } catch (error) {
      last = error; // the page may still be loading
    }
  }
  const shown = last ? last.message : await page.evaluate(`(document.body?.innerText ?? '').slice(0, 300)`);
  throw new Error(`${what}: not within ${waitMs / 1000} s. ${last ? 'Last error' : 'The page showed'}: ${JSON.stringify(shown)}`);
}

/** Runs the whole test in one browser. Returns what failed: empty when it passed. */
async function testIn(browser, current, previous, say) {
  const work = mkdtempSync(join(tmpdir(), `photo-cleaner-startup-${browser}-`));
  const failures = [];
  let driver = null;
  try {
    const extension = join(work, 'extension');
    const put = (zip) => {
      const files = unzip(readFileSync(zip));
      rmSync(extension, { recursive: true, force: true });
      for (const [path, data] of files) {
        const target = resolve(extension, path);
        if (!target.startsWith(resolve(extension))) throw new Error(`The ZIP has a file outside its folder: ${path}`);
        mkdirSync(resolve(target, '..'), { recursive: true });
        writeFileSync(target, data);
      }
      return JSON.parse(files.get('manifest.json').toString('utf8')).version;
    };

    const profile = join(work, 'profile');
    mkdirSync(profile);
    driver = browser === 'firefox' ? await startFirefox(profile) : await startChromium(browser, profile);
    say(`${browser} ${driver.version}`);
    const step = async (name, run) => {
      const before = driver.problems.length;
      try {
        await run();
        const problems = driver.problems.slice(before);
        if (problems.length > 0) throw new Error(`errors logged:\n    ${problems.join('\n    ')}`);
        say(`  ok: ${name}`);
        return true;
      } catch (error) {
        failures.push(`${name}: ${error.message}`);
        say(`  FAILED: ${name}: ${error.message}`);
        return false;
      }
    };

    let oldDatabase = 0;
    const before = put(previous);
    // What the last release logs is not this one's fault: only what the test needs from it counts.
    await driver.install(extension, previous);
    const oldPage = await driver.open('review.html');
    await until(oldPage, DB_READY, `The last release (${before}) makes its database`);
    oldDatabase = await oldPage.evaluate(SAVE_SETTING);
    await oldPage.close();
    driver.problems.length = 0;

    const version = put(current);
    const updated = await step(`updates from ${before} to ${version}`, async () => {
      await driver.install(extension, current);
      const page = await driver.open('review.html');
      await until(page, bodyHas('Photo Cleaner'), 'The review tab draws');
      const installed = await page.evaluate('chrome.runtime.getManifest().version');
      if (installed !== version) throw new Error(`the browser runs ${installed}, not ${version}`);
      await until(page, DB_READY, 'The database opens');
      const saved = await page.evaluate(READ_SETTING);
      if (saved.limit !== LIMIT) throw new Error(`the setting saved in ${before} was lost (${saved.limit})`);
      if (saved.version < oldDatabase) throw new Error(`the database went from version ${oldDatabase} to ${saved.version}`);
      await page.close();
    });
    if (!updated) return failures;

    await step('the popup gets an answer from the background', async () => {
      const page = await driver.open('popup.html');
      await until(page, bodyHas('Photo Cleaner works inside Google Photos'), 'The popup says to open Google Photos');
      await page.close();
    });
    await step('the Settings tab shows the setting saved before the update', async () => {
      const page = await driver.open(`review.html?account=${ACCOUNT}#settings`);
      await until(page, `[...document.querySelectorAll('input')].some((i) => i.value.replace(/\\D/g, '') === '${LIMIT}')`, `A field with ${LIMIT}`);
      await page.close();
    });
    await step('the background page starts', async () => {
      const page = await driver.open('engine.html');
      await until(page, 'globalThis.__photoCleanerEngineStarted === true', 'The background page says it started');
      if (await page.evaluate(LOAD_RUNTIME) !== true) throw new Error("the AI's runtime is not what it should be");
      await page.close();
    });
  } catch (error) {
    failures.push(error.message);
    say(`  FAILED: ${error.message}`);
  } finally {
    await driver?.close();
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      say(`  (left behind: ${work}: ${error.message})`);
    }
  }
  return failures;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { chrome: { type: 'string' }, firefox: { type: 'string' }, previous: { type: 'string' }, only: { type: 'string' } } });
  const browsers = chosenBrowsers(values.only);
  if (!values.previous) throw new Error("--previous is required: the folder with the last release's ZIPs.");
  const files = readdirSync(values.previous);
  // Side by side: each has a profile, a folder and a browser of its own.
  const results = await Promise.all(browsers.map(async (browser) => {
    const kind = PACKAGE_OF[browser];
    if (!values[kind]) throw new Error(`--${kind} is required to test ${browser}.`);
    const lines = [];
    const failures = await testIn(browser, resolve(values[kind]), resolve(values.previous, previousZip(files, kind)), (line) => lines.push(line));
    console.log(lines.join('\n'));
    return { browser, failures };
  }));
  const failed = results.filter((result) => result.failures.length > 0);
  console.log(failed.length === 0 ? `\n✓ Starts in ${browsers.join(', ')}` : `\n✗ Failed in ${failed.map((result) => result.browser).join(', ')}`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}
