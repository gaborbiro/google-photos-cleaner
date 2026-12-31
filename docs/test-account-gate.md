# The release gate: the test account check

The unit tests run on GitHub for every release (Build and Package). The live check against the test Google Photos
account can't: it needs the test account's browser, which is on the developer's laptop (`tools/test-account`,
`docs/roadmap.md` M7). So the laptop vouches for it, and **Submit to Chrome Web Store** refuses to release a commit
the laptop hasn't vouched for (the user, 2026-12-18).

## How

1. `npm run release-check` (in `tools/test-account`) runs, in order, the shared-photo trash-and-restore check, the write
   canary (an ordinary eligible photo trashed and restored through the real queue), restart and resume (a scan paused,
   its Photos tab closed, its background page closed, the extension reloaded), the two erases on test2 and the library
   check (a read compared with the baseline, speed included). A step that fails doesn't stop the next. The daily `npm run check`
   alone marks nothing (`--mark` makes it). The run works out which commit it tests (`release.mjs`). It counts for a commit
   only when nothing in the build's sources (`extension`, `features`, `repositories`, the Gradle files) is
   uncommitted, and the build (`extension/dist-app`) was made after the last change to them, and neither changed
   during the check. Otherwise it still checks, but says what it counts for no commit and why.
2. When it counts for a commit that GitHub has, it marks that commit with a commit status named **Photo Cleaner test
   account**: passed only if every step passed, or failed with the steps that did ("shared-photo trash failed"). A run
   where a step couldn't run (a sign-in is needed) marks nothing. `npm run release-check -- --local` marks nothing.
3. A commit checked before it was pushed: after pushing, `npm run certify` marks it from the saved result
   (`~/PhotoCleaner-test/checks/releases/`)
   (`npm run certify -- <commit>` for another). A push keeps a commit's ID; a rebase or amend doesn't, and then it is
   other code and needs another check.
4. Submit to Chrome Web Store first runs `extension/scripts/testAccountGate.mjs`: master's commit (the one before its
   own "Release x.y.z" commit, on a retry) must have that mark, and the latest must be a pass. Otherwise nothing is
   released or submitted, and the run says why.

A commit's ID is a hash of all its files, so the mark means "exactly this code passed". It is set with the
developer's own GitHub login: it guards against forgetting, not against someone with that login.

## Skipping it

For an urgent release when the check fails for a reason that isn't the release's (Google is down, the check itself
is wrong), or when the release is the fix for what the check found: start Submit to Chrome Web Store with **Release
without the test account check** ticked and the reason in **Why skip it**. Without a reason it refuses. The reason is
written in the run's summary, as a warning, and in the "Release x.y.z" commit.

**The last release again** (the workflow's third choice) needs the mark on that release's own commit, not on master's latest,
so a release that passed once can be sent again without another check. One published by pushing a three-part version to
master, without Submit, is refused until its commit has been checked, or the check is skipped with a reason.

## What it doesn't cover

- How old the check is: a pass a week ago on the same commit still counts. The daily check would have marked it
  failed since, if Google had changed.
- Step 2 (the AI analysis from a clean start) and Duplicates and Clutter on real-looking pictures: M7's release run, not built yet. (Search, protection and the trash queue are exercised by the
  two write steps.)
