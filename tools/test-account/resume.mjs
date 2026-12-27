// Restart and resume on test1 (docs/extension-manual-checks.md, sections 2 and 7): the scan is interrupted in four
// ways while it reads the library, and each time must carry on to the same result as an uninterrupted read.
//
//   pause    Pause, then Resume: it carries on, not from the start (check 2.2)
//   closed   the Google Photos tab is closed: it pauses saying so, and carries on by itself when one opens (2.3)
//   engine   the background page is closed (7.4): "Scan not responding", then Restart carries on
//   reload   the extension is reloaded mid-scan and the Photos tab opened again (7.1): it carries on, never "Stopped by an unexpected error"
//
//   node resume.mjs            all four
//   node resume.mjs pause      only the ones named
//
// Each starts a "Check for new photos" (a quick refresh when the albums were read within the day, about 30 s: the
// interruption must happen while it runs, or the check fails rather than pass without having interrupted anything),
// and ends by comparing the run's diagnostics with the baseline (by-hand.json, firstScan), as the daily check does.
// It writes nothing to Google Photos and never touches the Google Photos page, only closes or opens its tab.
// Exit code 0 = passed, 1 = something differs or failed, 2 = it couldn't run. Prints no keys, titles or URLs.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLICK_BUTTON, Failed, HAS_BUTTON, check, closeAccount, dbRead, main, openAccount, pause, say, until } from './driver.mjs';
import { compareWithBaseline, readDiagnostics } from './diagnostics.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = JSON.parse(readFileSync(join(HERE, 'by-hand.json'), 'utf8')).firstScan;
const READ_LIMIT_MS = 15 * 60 * 1000;
/** The engine page's death is noticed after about 90 s (manual check 7.4). */
const NOT_RESPONDING_LIMIT_MS = 5 * 60 * 1000;

/** The Scan card's title says what the scan is doing: [pattern] is one of its words. */
const says = (pattern) => `${pattern.toString()}.test(document.body.innerText) ? true : null`;

/** The diagnostics text from Settings, as a person would copy it (as check.mjs reads it). */
const DIAGNOSTICS = `(async () => {
  for (let i = 0; i < 120; i++) {
    const details = document.querySelector('.diagnostics-card details');
    if (details && !details.open) details.querySelector('summary').click();
    const box = document.querySelector('.diagnostics-card textarea');
    if (box && box.value) return box.value;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
})()`;

async function photosTabs(browser) {
  return (await browser.targets()).filter((t) => t.type === 'page' && t.url.startsWith('https://photos.google.com/'));
}

/** Starts the read the way a person would: the Scan tab's "Check for new photos", unless one is already running. */
async function startRead(scan) {
  await until(scan, `(() => { if (/Scanning/.test(document.body.innerText)) return 'running'; return ${CLICK_BUTTON('Check for new photos')} ? 'pressed' : null; })()`, 3 * 60_000, 'the library read to start');
}

/** Waits for the Scan card to say complete; any word of a scan that gave up fails at once. */
async function finish(page, what) {
  await until(page, `(() => { const t = document.body.innerText; if (/Stopped by an unexpected error|Scan stopped/.test(t)) return 'STOPPED'; return /Scan complete/.test(t) ? 'done' : null; })()`, READ_LIMIT_MS, `the scan to complete ${what}`)
    .then((state) => check(state === 'done', `The scan gave up ${what} ("${state}").`));
}

/** The run's diagnostics against the baseline: the same counts as an uninterrupted read. */
/** [expectedProblem]: the one problem the interruption is meant to log (manual check 7.4), which must be there and is not a difference. */
async function sameAsBaseline(settings, sinceMs, what, expectedProblem) {
  // The diagnostics are refreshed every so often: a read that has just ended may show as running for a moment.
  let found;
  let run;
  for (const stop = Date.now() + 90_000; ; await pause(3000)) {
    found = await until(settings, DIAGNOSTICS, 60_000, 'the diagnostics');
    run = readDiagnostics(found).runs.find((r) => r.kind === 'library read' && r.startMs >= sinceMs);
    if ((run && run.status !== 'running') || Date.now() > stop) break;
    await settings.evaluate('location.reload()').catch(() => {});
    await pause(3000);
  }
  check(run && run.status !== 'running', `No finished library read in the diagnostics ${what} (runs: ${readDiagnostics(found).runs.map((r) => `${r.kind}/${r.status}/${Math.round((r.startMs - sinceMs) / 1000)}s`).join(', ')}).`);
  const result = compareWithBaseline(readDiagnostics(found), BASELINE, sinceMs);
  let differences = result.differences;
  if (expectedProblem) {
    check(expectedProblem.test(found), `The diagnostics don't list the expected problem (${expectedProblem}).`);
    differences = differences.filter((d) => !/^1 problem logged/.test(d));
  }
  check(differences.length === 0, `${what}: the read differs from the baseline: ${differences.join('; ')}`);
}

const SCENARIOS = {
  async pause({ scan }) {
    await until(scan, CLICK_BUTTON('Pause'), 60_000, 'the Pause button');
    await until(scan, says(/Scan paused/), 30_000, 'the scan to say paused');
    await pause(4000);
    check(await scan.evaluate(`/Scan paused/.test(document.body.innerText)`), 'The paused scan carried on by itself.');
    say('Paused, and stayed paused.');
    await until(scan, CLICK_BUTTON('Resume'), 30_000, 'the Resume button');
    say('Resumed.');
  },

  async closed({ browser, scan }) {
    const tabs = await photosTabs(browser);
    check(tabs.length > 0, 'No Google Photos tab to close.');
    for (const t of tabs) await browser.closeTarget(t.id);
    await until(scan, says(/Google Photos was closed/), 60_000, 'the scan to say Google Photos was closed');
    check(await scan.evaluate(HAS_BUTTON('Open Google Photos')), 'The paused scan offers no "Open Google Photos" button.');
    say('Paused, saying Google Photos was closed, with its button.');
    await browser.open('https://photos.google.com/');
    say('Opened Google Photos again; waiting for the scan to carry on by itself.');
  },

  async engine({ browser, scan }) {
    const engine = (await browser.targets()).find((t) => /\/engine\.html/.test(t.url));
    check(engine, "The background page (engine.html) isn't open.");
    const page = await browser.attach(engine.id);
    // close() ends the page before it can answer.
    await page.evaluate('close()').catch(() => {});
    say('Closed the background page.');
    await until(scan, says(/Scan not responding/), NOT_RESPONDING_LIMIT_MS, 'the scan to say it is not responding');
    say('The scan says "Scan not responding".');
    await until(scan, CLICK_BUTTON('Restart'), 30_000, 'the Restart button');
    say('Pressed Restart.');
  },

  async reload({ browser, scan, scanUrl, replaceScan }) {
    await scan.evaluate('chrome.runtime.reload()').catch(() => {});
    say('Reloaded the extension mid-scan.');
    await pause(5000);
    for (const t of await photosTabs(browser)) await browser.closeTarget(t.id);
    await browser.open('https://photos.google.com/');
    const fresh = await browser.open(scanUrl);
    replaceScan(fresh);
    await pause(5000);
    // It may be paused or still running; a person presses Resume or Restart if one is offered.
    for (const stop = Date.now() + READ_LIMIT_MS; Date.now() < stop; await pause(2000)) {
      const state = await fresh.evaluate(`(() => { const t = document.body.innerText; if (/Stopped by an unexpected error/.test(t)) return 'ERROR'; if (/Scan complete/.test(t)) return 'done'; return ${CLICK_BUTTON('Resume')} ? 'resumed' : ${CLICK_BUTTON('Restart')} ? 'restarted' : 'waiting'; })()`).catch(() => 'waiting');
      check(state !== 'ERROR', 'After the reload the scan said "Stopped by an unexpected error".');
      if (state === 'resumed' || state === 'restarted') say(`After the reload the scan offered a button; pressed it (${state}).`);
      if (state === 'done') return;
    }
  },
};

async function run() {
  const names = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const chosen = names.length > 0 ? names : Object.keys(SCENARIOS);
  for (const n of chosen) check(SCENARIOS[n], `No scenario "${n}" (${Object.keys(SCENARIOS).join(', ')}).`);
  const { browser, base } = await openAccount();
  try {
    // The popup opens the review tab for an account ("?account="): without it the page follows the Google Photos tab
    // and, once that is closed, shows "No account yet" instead of the paused scan.
    const first = await browser.open(`${base}#settings`);
    await pause(4000);
    const account = await until(first, dbRead(`return (await all('jobs'))[0]?.account ?? null;`), 60_000, 'the account in the scan data');
    await first.close();
    const scanUrl = `${base}?account=${account}#scan`;
    for (const name of chosen) {
      say(`=== ${name} ===`);
      const sinceMs = Date.now() - 2000;
      let scan = await browser.open(scanUrl);
      const settings = await browser.open(`${base}?account=${account}#settings`);
      await pause(4000);
      await startRead(scan);
      // The read must be going when the interruption comes: one that never shows as running, or has finished, tested nothing.
      await until(scan, says(/Scanning/), 60_000, 'the scan to say it is scanning').catch(() => { throw new Failed('The read never showed as running, or finished before it could be interrupted.'); });
      await SCENARIOS[name]({ browser, scan, scanUrl, replaceScan: (page) => { scan = page; } });
      await finish(scan, `after ${name}`);
      const diagnostics = await browser.open(`${base}?account=${account}#settings`);
      await pause(3000);
      await sameAsBaseline(diagnostics, sinceMs, name, name === 'engine' ? /background page not responding/i : null);
      say(`${name}: carried on and ended as an uninterrupted read does.`);
      for (const page of [diagnostics, settings, scan]) await page.close().catch(() => {});
    }
  } finally {
    await closeAccount(browser);
  }
}

await main(run, 'Passed: every interruption carried on to the same result.');
