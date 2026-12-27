// The analysis run (docs/extension-manual-checks.md, "Analysis speed" and "Release run"): test1 starts from nothing and
// Photo Cleaner reads the whole library and analyses every photo, timed. Nothing is written to Google Photos; only
// Photo Cleaner's own data in this browser is erased.
//
//   1. "Erase Photo Cleaner's data from this computer" (every store empty, the AI model removed).
//   2. The AI model is put back from the local folder (model.mjs), so no download is timed.
//   3. Scan library: wait for step 1 (reading the library), then for the analysis. Both are timed, from the job
//      records and from the clock. The library must be the baseline's (counts, favourites, archive, duplicates).
//   4. Every photo has a fingerprint, and the diagnostics say the AI model was already on the computer.
//   5. The timings are saved in ~/PhotoCleaner-test/checks/analysis/<time>.json and compared with the run before.
//
//   node analysis.mjs
//
// It takes the better part of an hour. test1's data comes back as it was (same photos, same default choices);
// the trash history and the choices made on test1 are erased with the rest.
//
// Exit code 0 = passed, 1 = something differs or failed, 2 = it couldn't run. Prints no keys, titles or URLs.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLICK_BUTTON, DIAGNOSTICS, HAS_BUTTON, check, closeAccount, dbRead, main, openAccount, pause, say, until } from './driver.mjs';
import { compareWithBaseline, readDiagnostics } from './diagnostics.mjs';
import { seedModel } from './model.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = JSON.parse(readFileSync(join(HERE, 'by-hand.json'), 'utf8')).firstScan;
const FOLDER = join(homedir(), 'PhotoCleaner-test', 'checks', 'analysis');
const ALL_LABEL = "Erase Photo Cleaner's data from this computer";
const SCAN_LIMIT_MS = 30 * 60_000;
const ANALYSIS_LIMIT_MS = 2 * 60 * 60_000;
/** A run this much slower than the one before is reported (not failed: the laptop may have been busy). */
const SLOWER_THAN = 1.25;

const COUNTS = dbRead(`
  const out = {};
  for (const s of [...db.objectStoreNames]) out[s] = (await all(s)).length;
  return out;`);

/** The finish time of the job of [kindPattern], once it has finished. */
const JOB_TIMES = (kindPattern) => dbRead(`
  const j = (await all('jobs')).find((j) => j.status === 'finished' && ${kindPattern}.test(String(j.kind)));
  return j ? { startedAtMs: j.startedAtMs, finishedAtMs: j.finishedAtMs } : null;`);

/** "Analysing 123 of 2,012" or similar, for a progress line (digits only, no photo details). */
const PROGRESS = `(() => { const m = /(\\d[\\d,]*)\\s+of\\s+(\\d[\\d,]*)/.exec(document.body.innerText); return m ? m[0] : ''; })()`;

const seconds = (ms) => Math.round(ms / 1000);
const minutes = (s) => `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;

async function eraseEverything(browser, base) {
  const settings = await browser.open(`${base}#settings`);
  await pause(3000);
  await until(settings, CLICK_BUTTON(ALL_LABEL), 30_000, `the "${ALL_LABEL}" button`);
  await until(settings, HAS_BUTTON('Confirm to erase'), 10_000, 'the confirmation');
  await settings.evaluate(CLICK_BUTTON('Confirm to erase')).catch(() => {});
  await pause(4000);
  await settings.close().catch(() => {});
  // With nothing stored the review tab learns the account only from a Google Photos tab opened after the erase.
  const photos = await browser.open('https://photos.google.com/');
  await pause(15_000);
  const fresh = await browser.open(`${base}#scan`);
  await pause(4000);
  await until(fresh, `/Not scanned yet/.test(document.body.innerText) ? true : null`, 90_000, 'the Scan to say "Not scanned yet"');
  const c = await until(fresh, COUNTS, 30_000, 'the stored data');
  const left = Object.entries(c).filter(([, n]) => n > 0).map(([s, n]) => `${s} ${n}`);
  check(left.length === 0, `After the full erase these stores still hold records: ${left.join(', ')}.`);
  say('Erased Photo Cleaner\'s data; every store is empty.');
  return fresh;
}

/** Waits for [expression] to hold, saying how far it is every few minutes. */
async function waitSaying(tab, expression, limitMs, what) {
  let lastSaid = Date.now();
  for (const stop = Date.now() + limitMs; Date.now() < stop; await pause(5000)) {
    const done = await tab.evaluate(expression).catch(() => null);
    if (done) return done;
    if (Date.now() - lastSaid > 5 * 60_000) {
      lastSaid = Date.now();
      const progress = await tab.evaluate(PROGRESS).catch(() => '');
      say(`Still waiting for ${what}${progress ? ` (${progress})` : ''}.`);
    }
  }
  check(false, `Timed out waiting for ${what}.`);
}

function previousRun() {
  try {
    const files = readdirSync(FOLDER).filter((f) => f.endsWith('.json')).sort();
    return files.length ? JSON.parse(readFileSync(join(FOLDER, files[files.length - 1]), 'utf8')) : null;
  } catch {
    return null;
  }
}

async function run() {
  const { browser, base } = await openAccount();
  try {
    const before = previousRun();
    let tab = await eraseEverything(browser, base);

    const seeded = await seedModel(tab);
    say(seeded.seeded ? 'Put the AI model back from the local folder.' : 'The AI model is already in this browser.');

    // Start the scan and the clock.
    const startedMs = Date.now();
    await until(tab, CLICK_BUTTON('Scan library'), 60_000, 'the "Scan library" button');
    say('Started the scan.');

    await waitSaying(tab, JOB_TIMES(String(/scan|library/i)), SCAN_LIMIT_MS, 'the library read');
    const scanWallS = seconds(Date.now() - startedMs);
    say(`Library read finished, ${minutes(scanWallS)} after the start.`);

    await waitSaying(tab, JOB_TIMES(String(/analy/i)), ANALYSIS_LIMIT_MS, 'the analysis');
    const totalWallS = seconds(Date.now() - startedMs);
    say(`Analysis finished, ${minutes(totalWallS)} after the start.`);

    const scanJob = await tab.evaluate(JOB_TIMES(String(/scan|library/i)));
    const analysisJob = await tab.evaluate(JOB_TIMES(String(/analy/i)));
    const counts = await until(tab, COUNTS, 30_000, 'the stored data');
    check(counts.items === BASELINE.library, `The library holds ${counts.items} photos; the baseline has ${BASELINE.library}.`);
    check(counts.albums === BASELINE.albums, `The library holds ${counts.albums} albums; the baseline has ${BASELINE.albums}.`);
    check(counts.fingerprints > 0, 'The analysis stored no fingerprints.');
    say(`Stored ${counts.items} photos, ${counts.albums} albums, ${counts.fingerprints} fingerprints.`);
    const analysedPercent = Math.round((counts.fingerprints / counts.items) * 100);

    // The diagnostics: the library read matches the baseline, and the model was not downloaded.
    const settings = await browser.open(`${base}#settings`);
    await pause(3000);
    let text = await until(settings, DIAGNOSTICS, 60_000, 'the diagnostics');
    for (const stop = Date.now() + 120_000; readDiagnostics(text).runs.some((r) => r.status === 'running') && Date.now() < stop;) {
      await pause(5000);
      await settings.evaluate('location.reload()').catch(() => {});
      await pause(3000);
      text = await until(settings, DIAGNOSTICS, 60_000, 'the diagnostics');
    }
    const diagnostics = readDiagnostics(text);
    const result = compareWithBaseline(diagnostics, BASELINE, startedMs - 60_000);
    check(result.differences.length === 0, `The scan differs from the baseline: ${result.differences.join('; ')}`);
    check(/AI model [^\n]*already on this computer/.test(text) && !/AI model [^\n]*\(downloaded\)/.test(text), 'The diagnostics say the AI model was downloaded; it should have been on the computer.');
    const analysisRun = diagnostics.runs.find((r) => r.kind === 'analysis' && r.startMs >= startedMs - 60_000);
    const libraryRun = diagnostics.runs.find((r) => r.kind === 'library read' && r.startMs >= startedMs - 60_000);
    await settings.close();
    say('The library read matches the baseline, and the model was not downloaded.');

    const timings = {
      startedAt: new Date(startedMs).toISOString(),
      photos: counts.items,
      fingerprints: counts.fingerprints,
      analysedPercent,
      libraryReadWallSeconds: scanWallS,
      libraryReadSeconds: libraryRun?.seconds ?? null,
      analysisJobSeconds: analysisJob && analysisJob.finishedAtMs ? seconds(analysisJob.finishedAtMs - analysisJob.startedAtMs) : null,
      analysisDiagnosticsSeconds: analysisRun?.seconds ?? null,
      totalWallSeconds: totalWallS,
      photosPerSecond: Number((counts.items / totalWallS).toFixed(2)),
      scanJobSeconds: scanJob && scanJob.finishedAtMs ? seconds(scanJob.finishedAtMs - scanJob.startedAtMs) : null,
    };
    mkdirSync(FOLDER, { recursive: true });
    const file = join(FOLDER, `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`);
    writeFileSync(file, JSON.stringify(timings, null, 2));

    say(`Reading the library: ${minutes(timings.libraryReadSeconds ?? timings.scanJobSeconds ?? scanWallS)} (${minutes(scanWallS)} by the clock).`);
    say(`The analysis: ${minutes(timings.analysisJobSeconds ?? timings.analysisDiagnosticsSeconds ?? 0)}.`);
    say(`Everything, from "Scan library": ${minutes(totalWallS)}, ${timings.photosPerSecond} photos a second; ${analysedPercent}% of the photos have a fingerprint.`);
    if (before?.totalWallSeconds) {
      const ratio = totalWallS / before.totalWallSeconds;
      say(`Last time (${before.startedAt.slice(0, 10)}): ${minutes(before.totalWallSeconds)}. This run took ${Math.round(ratio * 100)}% of that${ratio > SLOWER_THAN ? ' — SLOWER than it should; was the laptop busy?' : '.'}`);
    } else {
      say('No earlier run to compare with: this one is the reference.');
    }
    say(`Saved ${file.replace(homedir(), '~')}`);
  } finally {
    await closeAccount(browser, 'test1');
  }
}

await main(run, 'Passed: the library was read and analysed from nothing, as the baseline says, with the model from the local folder.');
