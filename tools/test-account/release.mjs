// The release gate's local half (docs/test-account-gate.md): which commit a check tested, and its mark on GitHub.
//
// A passed check on a commit is marked on GitHub as a commit status ("Photo Cleaner test account"), and Submit to
// Chrome Web Store refuses to release a commit whose latest mark isn't a pass, unless it is told to skip it, with a
// reason. A commit's ID is a hash of all its files, so the mark says "exactly this code passed".
//
// A check counts for its commit only when the build it ran is that commit's: no uncommitted change in the files the
// build is made from, and the build (extension/dist-app) made after the last change to them. Checking out, restoring or
// editing a file makes its time newer than the build, so a build of other code shows up as older than its sources.

import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The commit status's name: what Submit to Chrome Web Store looks for. */
export const STATUS_CONTEXT = 'Photo Cleaner test account';

/** The files the extension's build is made from (the Kotlin rules and their Gradle build included). */
export const BUILD_SOURCES = [
  'extension', 'features', 'repositories', 'gradle', 'kotlin-js-store',
  'build.gradle.kts', 'settings.gradle.kts', 'gradle.properties',
];

function git(repo, args) {
  const answer = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (answer.status !== 0) throw new Error(`git ${args[0]} failed: ${answer.stderr.trim()}`);
  return answer.stdout;
}

/** What the repository and its build are now: the commit, uncommitted build sources, and the newest source's time. */
export function buildState(repo, buildDir) {
  const commit = git(repo, ['rev-parse', 'HEAD']).trim();
  const changed = git(repo, ['status', '--porcelain', '--', ...BUILD_SOURCES]).split('\n').filter(Boolean);
  const files = git(repo, ['ls-files', '-z', '--', ...BUILD_SOURCES]).split('\0').filter(Boolean);
  const newestSourceMs = Math.max(...files.map((f) => statSync(join(repo, f)).mtimeMs));
  const version = JSON.parse(readFileSync(join(buildDir, 'manifest.json'), 'utf8')).version;
  // The build removes its folder and makes it anew (extension/build.mjs), so the folder's creation is the build's start.
  // Not its files' times: static files are copied keeping their own.
  return { commit, changed: changed.length, newestSourceMs, builtMs: statSync(buildDir).birthtimeMs, version };
}

/**
 * Whether a check counts for its commit: the same commit and build before and after it, nothing uncommitted, and the
 * build newer than every source. Returns the commit, or why not (said to the person running it).
 */
export function testedCommit(before, after) {
  if (before.changed > 0) return { commit: null, why: `${before.changed} uncommitted change(s) in the extension's sources` };
  if (after.commit !== before.commit) return { commit: null, why: 'the checkout moved to another commit during the check' };
  if (after.changed > 0 || after.newestSourceMs !== before.newestSourceMs) return { commit: null, why: 'the sources changed during the check' };
  if (before.builtMs < before.newestSourceMs) return { commit: null, why: 'the build is older than the sources: build it (npm run build in extension) and check again' };
  if (after.builtMs !== before.builtMs) return { commit: null, why: 'the build was remade during the check' };
  return { commit: before.commit, why: null };
}

/** The mark a check's result puts on its commit: a pass or a failure, with what it found. A check that couldn't run marks nothing. */
export function statusFor(result) {
  if (result.couldNotRun || !result.commit) return null;
  const when = new Date(result.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const what = result.ok ? 'passed' : result.differences?.length ? `differs: ${result.differences[0]}` : result.speed?.slower ? 'slower than usual' : `failed: ${result.error ?? 'see the check'}`;
  return { state: result.ok ? 'success' : 'failure', description: `${result.account} on ${result.version}, ${when}: ${what}`.slice(0, 140) };
}

/** Whether GitHub has the commit (it is pushed). */
export function onGitHub(repo, commit) {
  const answer = spawnSync('gh', ['api', `repos/{owner}/{repo}/commits/${commit}`, '--silent'], { cwd: repo, encoding: 'utf8' });
  if (answer.status === 0) return true;
  if (/HTTP 404|HTTP 422|No commit found/.test(answer.stderr)) return false;
  throw new Error(`Couldn't ask GitHub about the commit: ${answer.stderr.trim()}`);
}

/** Marks the commit on GitHub with the check's result. Returns what it did, said to the person running it. */
export function markOnGitHub(repo, result) {
  const status = statusFor(result);
  if (!status) return 'Nothing marked on GitHub: the check counts for no commit.';
  if (!onGitHub(repo, result.commit)) return `Not marked on GitHub: commit ${result.commit.slice(0, 7)} isn't pushed. After pushing it, run npm run certify.`;
  const answer = spawnSync('gh', ['api', '--method', 'POST', `repos/{owner}/{repo}/statuses/${result.commit}`,
    '-f', `state=${status.state}`, '-f', `context=${STATUS_CONTEXT}`, '-f', `description=${status.description}`, '--silent'], { cwd: repo, encoding: 'utf8' });
  if (answer.status !== 0) throw new Error(`Couldn't mark the commit on GitHub: ${answer.stderr.trim()}`);
  return `Marked commit ${result.commit.slice(0, 7)} on GitHub: ${status.state === 'success' ? 'passed' : 'failed'}.`;
}
