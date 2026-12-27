// Marks a commit on GitHub with the latest release check of it (release.mjs), for a release check run before the commit was pushed,
// or when marking failed.
//
//   npm run certify             the checked-out commit
//   npm run certify -- <commit>
//
// Exit code 0: marked; 1: no check of that commit, or GitHub couldn't be told.

import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDir } from './browser.mjs';
import { markOnGitHub } from './release.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const asked = process.argv[2] ?? 'HEAD';
const answer = spawnSync('git', ['-C', REPO, 'rev-parse', '--verify', `${asked}^{commit}`], { encoding: 'utf8' });
if (answer.status !== 0) {
  console.log(`No commit ${asked} in this repository.`);
  process.exit(1);
}
const commit = answer.stdout.trim();

const checksDir = join(localDir(), 'checks', 'releases');
const latest = readdirSync(checksDir).filter((f) => /^\d{4}-.*\d\.json$/.test(f)).sort().reverse()
  .map((f) => JSON.parse(readFileSync(join(checksDir, f), 'utf8')))
  .find((r) => r.commit === commit);
if (!latest) {
  console.log(`No check counts for commit ${commit.slice(0, 7)}: run npm run release-check on it first.`);
  process.exit(1);
}
try {
  const said = markOnGitHub(REPO, latest);
  console.log(said);
  process.exit(said.startsWith('Marked') ? 0 : 1);
} catch (e) {
  console.log(e.message);
  process.exit(1);
}
