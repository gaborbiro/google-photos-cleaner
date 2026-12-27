// The release check (docs/roadmap.md, M7; docs/test-account-gate.md): everything automated against the test account,
// in one command, to run before every release.
//
//   npm run release-check            run it and mark the tested commit on GitHub
//   npm run release-check -- --local run it and mark nothing
//
// In order, each as its own script (their output is shown as they go):
//   1. trash.mjs   the saved shared photos are protected, then trashed and restored through the real queue
//   2. canary.mjs  an ordinary eligible photo is trashed and restored through the real queue
//   3. resume.mjs  the scan is paused, its Photos tab closed, its background page closed and the extension reloaded
//   4. erase.mjs   both erases on test2 (small, so it costs nothing to rescan)
//   5. check.mjs   a library read compared with the baseline: last, so it also proves 1 and 2 restored everything
// A step that fails doesn't stop the next ones: one run shows everything that is wrong.
//
// The commit it tests, and its mark on GitHub, are worked out as for the daily check (release.mjs): the build and its
// sources must be the same before and after. The mark is a pass only when every step passed; a step that couldn't run
// (a sign-in is needed) marks nothing. The result goes to ~/PhotoCleaner-test/checks/releases/<time>.json.
//
// Exit code 0 = all passed, 1 = something failed, 2 = a step couldn't run.

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_DIR, localDir } from './browser.mjs';
import { buildState, markOnGitHub, testedCommit } from './release.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const LOCAL = process.argv.includes('--local');
const STEPS = [
  { name: 'shared-photo trash', script: 'trash.mjs' },
  { name: 'write canary', script: 'canary.mjs' },
  { name: 'restart and resume', script: 'resume.mjs' },
  { name: 'erase data (test2)', script: 'erase.mjs' },
  { name: 'library check', script: 'check.mjs' },
];

const say = (text) => console.log(`${new Date().toLocaleTimeString('en-GB')} ${text}`);

const startedAt = new Date();
const before = buildState(REPO, BUILD_DIR);
const results = [];
for (const step of STEPS) {
  say(`=== ${step.name} (${step.script}) ===`);
  const began = Date.now();
  const answer = spawnSync(process.execPath, [join(HERE, step.script)], { stdio: 'inherit', cwd: HERE });
  // A script killed or that never started has no exit code: it couldn't run.
  const code = answer.status ?? 2;
  results.push({ step: step.name, exit: code, seconds: Math.round((Date.now() - began) / 1000) });
  say(`${step.name}: ${code === 0 ? 'passed' : code === 1 ? 'FAILED' : 'COULD NOT RUN'}.`);
}

const failed = results.filter((r) => r.exit === 1).map((r) => r.step);
const couldNotRun = results.filter((r) => r.exit !== 0 && r.exit !== 1).map((r) => r.step);
const { commit, why } = testedCommit(before, buildState(REPO, BUILD_DIR));
const saved = {
  account: 'test1', version: before.version, commit, notForCommit: why ?? undefined, startedAt: startedAt.toISOString(),
  ok: failed.length === 0 && couldNotRun.length === 0,
  couldNotRun: failed.length === 0 && couldNotRun.length > 0,
  error: failed.length > 0 ? `${failed.join(', ')} failed` : couldNotRun.length > 0 ? `${couldNotRun.join(', ')} could not run` : undefined,
  steps: results,
};

const dir = join(localDir(), 'checks', 'releases');
mkdirSync(dir, { recursive: true });
const file = join(dir, `${startedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`);
writeFileSync(file, JSON.stringify(saved, null, 2));

say(saved.ok ? 'ALL PASSED.' : `NOT PASSED: ${saved.error}.`);
say(saved.commit ? `It counts for commit ${saved.commit.slice(0, 7)}.` : `It counts for no commit: ${saved.notForCommit}.`);
if (!LOCAL) {
  try {
    say(markOnGitHub(REPO, saved));
  } catch (e) {
    say(`NOT MARKED ON GITHUB: ${e.message} Run npm run certify to try again.`);
  }
}
say(`Result in ${file}`);
process.exit(saved.ok ? 0 : failed.length > 0 ? 1 : 2);
