// The erase checks on test2 (docs/extension-manual-checks.md, sections 6 and 6a). They erase Photo Cleaner's own data
// from the browser, so they run on the small second account (8 photos, one album), never on test1, whose scan and
// analysis take an hour to get back. Nothing is written to Google Photos.
//
//   0. The AI model is put into test2's browser from the local folder (model.mjs; `npm run model` fills it once), so
//      nothing is downloaded.
//   1. Scan test2's library and let the analysis finish, so there is data of every kind to erase.
//   2. Turn a protection choice off (a choice that must survive "Erase the AI data").
//   3. "Erase the AI data, keep my choices": Cancel does nothing. With a second review tab open, Confirm: both tabs
//      start over; items, fingerprints, faces, albums and analysisSettings are empty; preferences, decisions,
//      choices and trashJobs are as they were; the protection choice is kept; the model is still on the computer.
//   4. Scan and analyse again: the same photos and albums as before (Google Photos was not touched) and the model
//      was never downloaded.
//   5. "Erase Photo Cleaner's data from this computer": Cancel does nothing. With a second tab open, Confirm: both
//      tabs start over, every store is empty, the protection choices are back to the default, and the model is gone
//      from the computer (the next analysis downloads it again).
//
//   node erase.mjs
//
// Not covered: erasing while a scan runs (6a.4: eight photos scan in seconds) and restoring a photo trashed before
// the AI erase from the Clutter or Duplicates history (6a.5): trashing on test2 would change the album test1
// shares. Both stay in docs/extension-manual-checks.md.
//
// Exit code 0 = passed, 1 = something differs or failed, 2 = it couldn't run. Prints no keys, titles or URLs.

import { ALBUM_PROTECTION_STATE, CLICK_BUTTON, DIAGNOSTICS, HAS_BUTTON, SET_ALBUM_PROTECTION, check, closeAccount, dbRead, main, openAccount, pause, say, until } from './driver.mjs';
import { seedModel } from './model.mjs';

const ACCOUNT = 'test2';
const AI_STORES = ['items', 'fingerprints', 'faces', 'albums', 'analysisSettings'];
const KEPT_STORES = ['preferences', 'decisions', 'choices', 'trashJobs'];
const AI_LABEL = 'Erase the AI data, keep my choices';
const ALL_LABEL = "Erase Photo Cleaner's data from this computer";
const ANALYSIS_LIMIT_MS = 15 * 60 * 1000;

/** How many records each store holds. */
const COUNTS = dbRead(`
  const out = {};
  for (const s of [...db.objectStoreNames]) out[s] = (await all(s)).length;
  return out;`);

/** Step 1 (reading the library) and step 2 (the analysis) have each finished. */
const SCAN_FINISHED = dbRead(`return (await all('jobs')).some((j) => j.status === 'finished' && /scan|library/i.test(String(j.kind)));`);
const ANALYSIS_FINISHED = dbRead(`return (await all('jobs')).some((j) => j.status === 'finished' && /analy/i.test(String(j.kind)));`);

const MODEL_ON_COMPUTER = `caches.has('transformers-cache')`;

const counts = (page) => until(page, COUNTS, 30_000, 'the stored data');

/** A fresh Scan tab (every open page starts over when data is erased). */
async function scanTab(browser, base) {
  const tab = await browser.open(`${base}#scan`);
  await pause(4000);
  return tab;
}

/** Scans a library never scanned (its Scan tab offers "Scan library") and waits until step 1 and the analysis are done. Returns the counts. */
async function scanAndAnalyse(browser, base) {
  const tab = await scanTab(browser, base);
  await until(tab, `(() => /Scanning|Scan complete/.test(document.body.innerText) ? true : ${CLICK_BUTTON('Scan library')} ? true : null)()`, 90_000, 'the scan to start');
  await until(tab, SCAN_FINISHED, 5 * 60_000, 'step 1 (reading the library) to finish');
  await until(tab, ANALYSIS_FINISHED, ANALYSIS_LIMIT_MS, 'the analysis to finish');
  const c = await counts(tab);
  check(c.items > 0 && c.albums > 0 && c.fingerprints > 0, `The scan stored too little (${c.items} photos, ${c.albums} albums, ${c.fingerprints} fingerprints).`);
  say(`Scanned and analysed: ${c.items} photos, ${c.albums} album(s), ${c.fingerprints} fingerprints.`);
  return { tab, c };
}

/** Opens Settings and presses the erase button of [label]; returns that tab, showing "Confirm to erase". */
async function openErase(browser, base, label) {
  const settings = await browser.open(`${base}#settings`);
  await pause(3000);
  await until(settings, CLICK_BUTTON(label), 30_000, `the "${label}" button`);
  await until(settings, HAS_BUTTON('Confirm to erase'), 10_000, 'the confirmation');
  return settings;
}

/** Cancel on the confirmation closes it and erases nothing. */
async function cancelDoesNothing(browser, base, label, itemsBefore) {
  const page = await openErase(browser, base, label);
  check(await page.evaluate(CLICK_BUTTON('Cancel')), 'The confirmation has no Cancel button.');
  await pause(1500);
  check(!(await page.evaluate(HAS_BUTTON('Confirm to erase'))), 'Cancel left the confirmation open.');
  check((await counts(page)).items === itemsBefore, 'Cancel erased data.');
  await page.close();
  say(`Cancel did nothing ("${label}").`);
}

/**
 * Confirms the erase of [label] with a second review tab open: that tab, too, starts over and says what was erased. Returns a
 * fresh Scan tab.
 */
async function confirmErase(browser, base, label) {
  const other = await scanTab(browser, base);
  const page = await openErase(browser, base, label);
  await page.evaluate(CLICK_BUTTON('Confirm to erase')).catch(() => {});
  say(`Confirmed "${label}".`);
  // It starts over on an address that says what was erased, and shows that.
  await until(other, `/has been erased from this computer/.test(document.body.innerText) ? true : null`, 90_000, 'the other review tab to start over');
  say('The other review tab started over too.');
  const fresh = await scanTab(browser, base);
  await until(fresh, HAS_BUTTON('Scan library'), 90_000, 'the Scan to offer "Scan library"');
  return fresh;
}

async function protectionChoice(browser, base) {
  const page = await browser.open(`${base}#settings`);
  await pause(3000);
  const state = await until(page, ALBUM_PROTECTION_STATE, 30_000, 'the Albums padlock in Settings');
  await page.close();
  return state;
}

async function run() {
  const { browser, base } = await openAccount(ACCOUNT);
  try {
    // 0. The model, from the folder.
    const first = await browser.open(`${base}#settings`);
    await pause(3000);
    const seeded = await seedModel(first);
    say(seeded.seeded ? 'Put the AI model into this browser from the local folder.' : 'The AI model is already in this browser.');

    // 1 and 2. Something of every kind to erase, and a choice that is not the default.
    const { c: before } = await scanAndAnalyse(browser, base);
    check(before.analysisSettings > 0, 'The analysis stored no settings to erase.');
    check(await until(first, SET_ALBUM_PROTECTION(false), 30_000, 'the Albums padlock in Settings') === 'off', 'Could not turn "in an album" protection off.');
    const kept = await counts(first);
    check(kept.preferences > 0, 'No stored preferences to keep.');
    say('Turned "in an album" protection off (a choice to keep).');
    await first.close();

    // 3. Erase the AI data, keep my choices.
    await cancelDoesNothing(browser, base, AI_LABEL, before.items);
    let tab = await confirmErase(browser, base, AI_LABEL);
    const after = await counts(tab);
    for (const store of AI_STORES) check(after[store] === 0, `After erasing the AI data, "${store}" still holds ${after[store]}.`);
    for (const store of KEPT_STORES) check(after[store] === kept[store], `"${store}" changed (${kept[store]} before, ${after[store]} after): it should be kept.`);
    check(await protectionChoice(browser, base) === 'off', 'The protection choice did not survive "Erase the AI data".');
    check(await tab.evaluate(MODEL_ON_COMPUTER), 'The AI model was removed by "Erase the AI data": it should stay.');
    say('AI data erased; preferences, decisions, choices, trash history, the protection choice and the model kept.');

    // 4. Again: the same library (nothing happened to Google Photos), and no download.
    const { tab: again, c: second } = await scanAndAnalyse(browser, base);
    check(second.items === before.items && second.albums === before.albums, `The library changed: ${before.items} photos and ${before.albums} albums, now ${second.items} and ${second.albums}.`);
    const diagnostics = await browser.open(`${base}#settings`);
    await pause(3000);
    const text = await until(diagnostics, DIAGNOSTICS, 60_000, 'the diagnostics');
    check(/AI model [^\n]*already on this computer/.test(text) && !/AI model [^\n]*\(downloaded\)/.test(text), 'The diagnostics say the AI model was downloaded; it should have been on the computer.');
    await diagnostics.close();
    say('The same photos and albums as before, and the model was not downloaded.');

    // 5. The full erase.
    await cancelDoesNothing(browser, base, ALL_LABEL, second.items);
    tab = await confirmErase(browser, base, ALL_LABEL);
    const empty = await counts(tab);
    const left = Object.entries(empty).filter(([, n]) => n > 0).map(([s, n]) => `${s} ${n}`);
    check(left.length === 0, `After the full erase these stores still hold records: ${left.join(', ')}.`);
    check(await protectionChoice(browser, base) === 'on', 'The protection choices did not go back to the default after the full erase.');
    check(!(await tab.evaluate(MODEL_ON_COMPUTER)), 'The AI model is still on the computer after the full erase (the next analysis should download it again).');
    say('Everything erased, the protection back to the default, and the model removed (it downloads again on the next analysis).');
    await again.close().catch(() => {});
  } finally {
    await closeAccount(browser, ACCOUNT);
  }
}

await main(run, 'Passed: both erases emptied what they should and kept what they should, with a second tab open, and the Cancel buttons did nothing.');
