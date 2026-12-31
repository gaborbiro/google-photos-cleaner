import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

// Submit to Chrome Web Store's gate (docs/test-account-gate.md): it releases a commit only when the latest check against
// the test account on that exact commit passed, as the check marked it on GitHub (tools/test-account/release.mjs,
// the same STATUS_CONTEXT). Skipping it needs a reason, which the run's summary and the release commit keep.

export const STATUS_CONTEXT = 'Photo Cleaner test account';

/**
 * The commit whose code is released: the checked-out one, or, when it is Submit's own "Release x.y.z" commit, which
 * changes only the manifest's version, the commit before it (the one the check could have tested).
 */
export function codeCommit(head, parent, subject, changedFiles) {
  const onlyVersion = changedFiles.length === 1 && changedFiles[0] === 'extension/static-app/manifest.json';
  return /^Release \d+\.\d+\.\d+$/.test(subject) && onlyVersion ? parent : head;
}

/** Whether to release, from the commit's statuses (GitHub's list, newest first) and the run's skip choice. */
export function testAccountGate(statuses, skip, reason) {
  if (skip) {
    const why = (reason ?? '').trim();
    if (!why) return { release: false, message: 'Skipping the test account check needs a reason: run it again and say why.' };
    return { release: true, skipped: true, message: `Released without the test account check: ${why}` };
  }
  const latest = statuses.find((s) => s.context === STATUS_CONTEXT);
  if (!latest) {
    return { release: false, message: 'No test account check on this commit: run npm run check in tools/test-account on it (npm run certify if it was run before pushing), or skip it with a reason.' };
  }
  if (latest.state !== 'success') {
    return { release: false, message: `The latest test account check on this commit didn't pass (${latest.description}). Fix it and check again, or skip it with a reason.` };
  }
  return { release: true, skipped: false, message: `The test account check passed on this commit (${latest.description}).` };
}

function run(command, args) {
  const answer = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (answer.status !== 0) throw new Error(`${command} ${args[0]} failed: ${answer.stderr.trim()}`);
  return answer.stdout.trim();
}

if (import.meta.main) {
  const skip = process.env.SKIP === 'true';
  // What is released: the checked-out commit, or the last release's tag when that is sent again.
  const released = process.env.RELEASE_COMMIT || 'HEAD';
  const head = run('git', ['rev-parse', `${released}^{commit}`]);
  const parent = run('git', ['rev-parse', `${head}^`]);
  const subject = run('git', ['log', '-1', '--format=%s', head]);
  const changed = run('git', ['diff', '--name-only', parent, head]).split('\n').filter(Boolean);
  const commit = codeCommit(head, parent, subject, changed);
  const statuses = skip ? [] : JSON.parse(run('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/commits/${commit}/statuses?per_page=100`]));
  const { release, skipped, message } = testAccountGate(statuses, skip, process.env.SKIP_REASON);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Test account check\n\nCommit ${commit.slice(0, 7)}: ${message}\n`);
  if (!release) {
    console.log(`::error title=Test account check::${message} Nothing was released or submitted.`);
    process.exit(1);
  }
  console.log(skipped ? `::warning title=Test account check skipped::${message}` : message);
}
