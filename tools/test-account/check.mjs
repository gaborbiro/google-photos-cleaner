// The daily read-only check (docs/roadmap.md, M7): opens the test account's Edge on a fresh copy of the build, lets
// Photo Cleaner read the library (its own check on opening when the albums were read 18 hours ago or more, else
// "Check for new photos"), reads its diagnostics and compares them with the baseline (by-hand.json, firstScan).
// It only reads: it never presses anything that trashes, and never touches the Google Photos page itself.
//
//   node check.mjs            check test1
//
// Result: ~/PhotoCleaner-test/checks/<time>.json (counts, timings, differences; no IDs or titles) and the
// diagnostics text beside it. Exit code 0 = as expected, 1 = something differs, 2 = the check couldn't run (a
// person must sign in, the build is missing, the browser didn't answer).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserDir, closeBrowser, localDir, openTestBrowser } from './browser.mjs';
import { connect, extensionId } from './cdp.mjs';
import { compareWithBaseline, readDiagnostics } from './diagnostics.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACCOUNT = 'test1';
const PORT = 9333;
/** How long the library read may take: about 6 minutes on 2026-12-14; slow days took 8 times as long for others. */
const READ_LIMIT_MS = 90 * 60 * 1000;
/** How long to wait for Photo Cleaner's own check to start before pressing "Check for new photos". */
const START_WAIT_MS = 3 * 60 * 1000;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const stamp = () => new Date().toLocaleTimeString('en-GB');
const say = (text) => console.log(`${stamp()} ${text}`);

class CouldNotRun extends Error {}

/**
 * The diagnostics text from the review tab's Settings ("What it copies"), as a user would copy it. A page just opened
 * may reload once (2026-12-14: "Execution context was destroyed"): read it again then, up to 5 times.
 */
async function diagnosticsText(page) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readDiagnosticsBox(page);
    } catch (e) {
      if (!/context was destroyed|Cannot find context/.test(e.message) || attempt >= 5) throw e;
      await pause(2000);
    }
  }
}

async function readDiagnosticsBox(page) {
  // Up to 30 s: a page just opened draws its cards once the scan's data has loaded.
  return page.evaluate(`(async () => {
    for (let i = 0; i < 120; i++) {
      const details = document.querySelector('.diagnostics-card details');
      // Clicked as a person would: setting [open] from a script doesn't reach the page's own handler.
      if (details && !details.open) details.querySelector('summary').click();
      const box = document.querySelector('.diagnostics-card textarea');
      if (box && box.value) return box.value;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  })()`);
}

async function run() {
  const baseline = JSON.parse(readFileSync(join(HERE, 'by-hand.json'), 'utf8')).firstScan;
  const startMs = Date.now();
  // Seconds are dropped in the diagnostics' times, so a read the check starts can begin a moment "before" it.
  const sinceMs = startMs - 2000;
  const { version, sourceVersion, copyDir } = await openTestBrowser(ACCOUNT, 'https://photos.google.com/', [`--remote-debugging-port=${PORT}`]);
  say(`Opened ${ACCOUNT}'s Edge with Photo Cleaner ${version}${version === sourceVersion ? '' : ` (the source says ${sourceVersion}: not built)`}.`);
  const browser = await connect(PORT).catch((e) => { throw new CouldNotRun(e.message); });
  try {
    const id = extensionId(copyDir);
    // Google Photos must open signed in; a sign-in page means a person has to sign in (not a product failure).
    await pause(15_000);
    const urls = await browser.pageUrls();
    if (urls.some((u) => /^https:\/\/accounts\.google\.com\//.test(u)) || !urls.some((u) => u.startsWith('https://photos.google.com/'))) {
      throw new CouldNotRun('Google Photos is not signed in: a person must sign in to the test account in its Edge (npm run open).');
    }
    const settings = await browser.open(`chrome-extension://${id}/review.html#settings`);
    const scanTab = await browser.open(`chrome-extension://${id}/review.html#scan`);
    let pressed = false;
    let diagnostics;
    for (const until = Date.now() + READ_LIMIT_MS; ; await pause(15_000)) {
      if (Date.now() > until) throw new Error(`The library read didn't finish within ${READ_LIMIT_MS / 60000} minutes.`);
      // Photo Cleaner's own word for a scan whose background work stopped answering (seen 2026-12-14, twice, each
      // time just after the check had closed and reopened the test Edge; not reproduced on a calm start).
      if (await scanTab.evaluate(`document.body.innerText.includes('Scan not responding')`).catch(() => false)) {
        throw new Error('Photo Cleaner says "Scan not responding": its background work stopped answering during the read.');
      }
      const text = await diagnosticsText(settings);
      if (!text) throw new Error('Photo Cleaner\'s Settings showed no diagnostics to read.');
      diagnostics = { text, read: readDiagnostics(text) };
      const run = diagnostics.read.runs.find((r) => r.kind === 'library read' && r.startMs >= sinceMs);
      if (run && run.status !== 'running') break;
      if (!run && !pressed && Date.now() - startMs > START_WAIT_MS) {
        // Photo Cleaner's own check only starts when the albums were read 18 hours ago or more.
        const found = await scanTab.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Check for new photos'); if (b && !b.disabled) { b.click(); return true; } return false; })()`);
        if (!found) throw new Error('Photo Cleaner started no check by itself and shows no "Check for new photos" button.');
        say('Pressed "Check for new photos" (the albums were read less than 18 hours ago).');
        pressed = true;
      }
    }
    return { version, diagnostics, result: compareWithBaseline(diagnostics.read, baseline, sinceMs), startMs };
  } finally {
    browser.close();
    await closeBrowser(browserDir(ACCOUNT));
  }
}

const checksDir = join(localDir(), 'checks');
mkdirSync(checksDir, { recursive: true });
const name = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
let exitCode;
try {
  const { version, diagnostics, result, startMs } = await run();
  writeFileSync(join(checksDir, `${name}-diagnostics.txt`), diagnostics.text);
  writeFileSync(join(checksDir, `${name}.json`), JSON.stringify({ account: ACCOUNT, version, startedAt: new Date(startMs).toISOString(), ok: result.ok, differences: result.differences, read: result.read }, null, 2));
  const read = result.read;
  say(read ? `Library read: ${read.full ? 'every album' : 'quick refresh'}, ${Math.round(read.seconds)} s, ${read.status}.` : 'No library read.');
  say(result.ok ? 'As expected.' : `DIFFERENT:\n  ${result.differences.join('\n  ')}`);
  exitCode = result.ok ? 0 : 1;
} catch (e) {
  writeFileSync(join(checksDir, `${name}.json`), JSON.stringify({ account: ACCOUNT, ok: false, couldNotRun: e instanceof CouldNotRun, error: e.message }, null, 2));
  say(`${e instanceof CouldNotRun ? 'COULD NOT RUN' : 'FAILED'}: ${e.message}`);
  exitCode = e instanceof CouldNotRun ? 2 : 1;
}
say(`Result in ${join(checksDir, `${name}.json`)}`);
process.exit(exitCode);
