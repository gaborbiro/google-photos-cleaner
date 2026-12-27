// The erase checks on test2 (docs/extension-manual-checks.md, sections 6 and 6a). They erase Photo Cleaner's own data
// from the browser, so they run on the small second account (8 photos, one album), never on test1, whose scan and
// analysis take an hour to get back. Nothing changes in Google Photos.
//
//   1. Scan test2's library (step 1) so there is something to erase; the AI analysis is not waited for.
//   2. Change a protection choice from its default (it must survive "Erase the AI data").
//   3. "Erase the AI data, keep my choices": Cancel does nothing; Confirm empties items, fingerprints, faces, albums
//      and analysisSettings, keeps preferences and the protection choice, and the Scan says "Not scanned yet".
//   4. Scan again, then "Erase Photo Cleaner's data from this computer": Cancel does nothing; Confirm empties every
//      store, puts the protection choices back to the default and the Scan says "Not scanned yet".
//
//   node erase.mjs
//
// Exit code 0 = passed, 1 = something differs or failed, 2 = it couldn't run. Prints no keys, titles or URLs.

import { ALBUM_PROTECTION_STATE, CLICK_BUTTON, HAS_BUTTON, SET_ALBUM_PROTECTION, check, closeAccount, dbRead, main, openAccount, pause, say, until } from './driver.mjs';

const ACCOUNT = 'test2';
const AI_STORES = ['items', 'fingerprints', 'faces', 'albums', 'analysisSettings'];
const ALL_AI_LABEL = 'Erase the AI data, keep my choices';
const ALL_LABEL = "Erase Photo Cleaner's data from this computer";

/** How many records each store holds. */
const COUNTS = dbRead(`
  const out = {};
  for (const s of [...db.objectStoreNames]) out[s] = (await all(s)).length;
  return out;`);

/** The scan's job: finished or not (the library read, step 1). */
const SCAN_FINISHED = dbRead(`return (await all('jobs')).some((j) => j.status === 'finished' && /scan|library/i.test(String(j.kind)));`);

async function counts(page) {
  return until(page, COUNTS, 30_000, 'the stored data');
}

/** The Scan tab, after a start-over (every open page reloads when the data is erased): a fresh page with the text it shows. */
async function scanTab(browser, base) {
  const tab = await browser.open(`${base}#scan`);
  await pause(4000);
  return tab;
}

/** Scans the library (step 1) from "Not scanned yet" and waits for its data; does not wait for the analysis. */
async function scanOnce(browser, base) {
  const tab = await scanTab(browser, base);
  await until(tab, `${CLICK_BUTTON('Scan library')} ? true : (/Scanning|Scan complete|Analys/.test(document.body.innerText) ? true : null)`, 90_000, 'the Scan library button');
  await until(tab, SCAN_FINISHED, 5 * 60_000, 'step 1 (reading the library) to finish');
  const c = await counts(tab);
  check(c.items > 0 && c.albums > 0, `The scan stored no photos or albums (${c.items} items, ${c.albums} albums).`);
  say(`Scanned: ${c.items} photos, ${c.albums} album(s).`);
  return tab;
}

/** Opens the erase card on Settings and presses the button of [label]; returns the Settings tab. */
async function openErase(browser, base, label) {
  const settings = await browser.open(`${base}#settings`);
  await pause(3000);
  await until(settings, CLICK_BUTTON(label), 30_000, `the "${label}" button`);
  await until(settings, HAS_BUTTON('Confirm to erase'), 10_000, 'the confirmation');
  return settings;
}

/** Waits for the page to start over: its text says "Not scanned yet" again (a fresh page; the old one reloads). */
async function waitErased(browser, base, what) {
  const fresh = await scanTab(browser, base);
  await until(fresh, `/Not scanned yet/.test(document.body.innerText) ? true : null`, 90_000, `the Scan to say "Not scanned yet" after ${what}`);
  return fresh;
}

async function run() {
  const { browser, base } = await openAccount(ACCOUNT);
  try {
    // 1 and 2. Something to erase, and a choice that is not the default.
    let tab = await scanOnce(browser, base);
    const settings = await browser.open(`${base}#settings`);
    await pause(3000);
    // Whatever an earlier run left: start from the default.
    check(await until(settings, SET_ALBUM_PROTECTION(true), 30_000, 'the Settings checkbox') === 'on', 'Could not turn "in an album" protection on.');
    check(await until(settings, SET_ALBUM_PROTECTION(false), 30_000, 'the Settings checkbox') === 'off', 'Could not turn "in an album" protection off.');
    const before = await counts(settings);
    check(before.preferences > 0, 'No stored preferences to keep.');
    say('Turned "in an album" protection off (a choice to keep).');

    // 3. Erase the AI data, keep my choices: Cancel first.
    const cancelled = await openErase(browser, base, ALL_AI_LABEL);
    check(await cancelled.evaluate(CLICK_BUTTON('Cancel')), 'The confirmation has no Cancel button.');
    await pause(1500);
    check(!(await cancelled.evaluate(HAS_BUTTON('Confirm to erase'))), 'Cancel left the confirmation open.');
    check((await counts(cancelled)).items === before.items, 'Cancel erased data.');
    say('Cancel did nothing.');
    await cancelled.close();

    const aiPage = await openErase(browser, base, ALL_AI_LABEL);
    await aiPage.evaluate(CLICK_BUTTON('Confirm to erase')).catch(() => {});
    say('Confirmed "Erase the AI data, keep my choices".');
    tab = await waitErased(browser, base, 'erasing the AI data');
    const after = await counts(tab);
    for (const store of AI_STORES) check(after[store] === 0, `After erasing the AI data, "${store}" still holds ${after[store]}.`);
    check(after.preferences === before.preferences, `The preferences changed (${before.preferences} before, ${after.preferences} after): they should be kept.`);
    for (const store of ['decisions', 'choices', 'trashJobs']) check(after[store] === before[store], `"${store}" changed (${before[store]} before, ${after[store]} after): it should be kept.`);
    const kept = await browser.open(`${base}#settings`);
    await pause(3000);
    check(await until(kept, ALBUM_PROTECTION_STATE, 30_000, 'the Settings checkbox') === 'off', 'The protection choice did not survive "Erase the AI data".');
    say('AI data erased; preferences, decisions, choices, trash history and the protection choice kept.');
    await kept.close();

    // 4. The full erase, after a new scan.
    tab = await scanOnce(browser, base);
    const cancelAll = await openErase(browser, base, ALL_LABEL);
    check(await cancelAll.evaluate(CLICK_BUTTON('Cancel')), 'The confirmation has no Cancel button.');
    await pause(1500);
    check((await counts(cancelAll)).items > 0, 'Cancel erased data.');
    await cancelAll.close();
    const allPage = await openErase(browser, base, ALL_LABEL);
    await allPage.evaluate(CLICK_BUTTON('Confirm to erase')).catch(() => {});
    say("Confirmed \"Erase Photo Cleaner's data from this computer\".");
    tab = await waitErased(browser, base, 'the full erase');
    const empty = await counts(tab);
    const left = Object.entries(empty).filter(([, n]) => n > 0).map(([s, n]) => `${s} ${n}`);
    check(left.length === 0, `After the full erase these stores still hold records: ${left.join(', ')}.`);
    const reset = await browser.open(`${base}#settings`);
    await pause(3000);
    check(await until(reset, ALBUM_PROTECTION_STATE, 30_000, 'the Settings checkbox') === 'on', 'The protection choices did not go back to the default after the full erase.');
    say('Everything erased; the protection choices are back to their defaults.');
  } finally {
    await closeAccount(browser, ACCOUNT);
  }
}

await main(run, 'Passed: both erases emptied what they should, kept what they should, and the Cancel buttons did nothing.');
