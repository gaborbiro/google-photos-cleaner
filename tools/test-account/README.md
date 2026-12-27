# The test Google Photos account

A Google account of made-up photos only, for checks against the real Google Photos (`docs/roadmap.md`, M7): how long
Step 1 takes with hundreds of albums, whether a quick refresh misses an album, and, later, a daily read-only check
and a trash-and-restore check. Its library is about the size that matters for Step 1: about 2,000 photos, 30 videos
and 400 albums, 30 of them big enough to span several of Google's pages.

`fill.mjs` fills it. Nothing here is part of the extension, which never uses Google's official API.

## What's where

| Where | What |
|---|---|
| `plan.mjs` | Every photo, video and album, from a fixed seed: the same plan on every run. Never change the seed of a filled account |
| `media.mjs` | Draws the photos (shapes, gradients, grain; JPEG with the taken time in the EXIF) and videos (ffmpeg) |
| `google.mjs` | Sign-in and Google's Photos Library API (upload, albums: only what this app made itself) |
| `fill.mjs` | Draws, uploads, makes the albums; notes each step, so running it again carries on |
| `expected.json` | The counts the filled account should show. Counts only, never IDs or titles |
| `~/PhotoCleaner-test/` | Local only: `oauth-client.json`, `token.json`, `state-test1.json`, `media/` |
| `~/PhotoCleaner-browsers/test1` | The test account's own Edge data folder. No other account signs in there |

The cases: 1,700 distinct photos taken in bursts on days out over 2015–2026; 100 exact duplicates (saved again, so
the bytes differ and Google keeps both); 130 near-duplicates (cropped, brighter or smaller, seconds later); 50
similar photos taken months apart; 30 videos; 365 small albums (a run of photos from one day out), 30 big ones (300
to 1,200 photos), 5 empty; a third of the items in no album.

## Setting up (done once, 2026-12-14)

1. A Google account, `test1`, signed in only in its own Edge folder (`~/PhotoCleaner-browsers/test1`).
2. In that window, a Google Cloud project "Photo Cleaner test" (no organisation) with the Photos Library API on,
   an External app in testing with only the test account as test user (so no other account can sign in to it), and a
   Desktop OAuth client whose JSON is saved as `~/PhotoCleaner-test/oauth-client.json`.
3. `npm ci` here (needs `sharp`) and ffmpeg on the PATH.

## Filling

```
cd tools/test-account
npm run fill
```

The first time it opens Google's consent page in the test account's Edge; allow access there. It keeps the access in
`token.json` (a testing app's access lasts 7 days, then it asks again). It draws about 2,000 files (slow: the grain;
already drawn ones are kept), uploads them 4 at a time, makes the albums and fills them: about 3,300 requests,
under the API's daily limit. If it stops, run it again.

`npm test` checks the plan and the drawing offline; `npm run expected` writes `expected.json` again.

## Opening the test account's Edge

```
cd tools/test-account
npm run open          # test1; npm run open test2 for another
```

It closes that Edge if it is open, copies `extension/dist-app` to `~/PhotoCleaner-test/extension-test1` and opens
Edge on Google Photos with that copy loaded. Edge reads an extension's files as it goes, so loading `dist-app` itself
mixes two builds when something rebuilds the checkout during a scan (it happened on 2026-12-14); the copy stays the
same until the next `npm run open`. The manifest's fixed key keeps the extension's ID, so its data carries over.
Build first (`npm run build` in `extension/`) to test the latest code.

## The daily check

```
cd tools/test-account
npm run check
```

Read-only: it opens test1's Edge on a fresh copy of the build with a debugging port on 127.0.0.1 (`cdp.mjs`),
checks Google Photos opened signed in, and lets Photo Cleaner read the library: its own check on opening when the
albums were read 18 hours ago or more, else it presses "Check for new photos". It reads the diagnostics from
Settings ("What it copies", `diagnostics.mjs`), compares them with `by-hand.json`'s `firstScan` and closes Edge.
It never presses anything that trashes and never touches the Google Photos page.

The result goes to `~/PhotoCleaner-test/checks/<time>.json` (counts, Step 1's timings by part, differences) with the
diagnostics text beside it. Exit code 0: as expected; 1: something differs or failed; 2: it couldn't run, usually
because a person must sign in again (`npm run open`, sign in, close).

To run it every morning at 07:00 (once; a standing change on this computer, so the user runs it):

```powershell
$action = New-ScheduledTaskAction -Execute 'node' -Argument 'check.mjs' -WorkingDirectory 'C:\Work\PhotoCleaner\tools\test-account'
Register-ScheduledTask -TaskName 'Photo Cleaner test check' -Action $action -Trigger (New-ScheduledTaskTrigger -Daily -At 7am) -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2))
```

**The release gate** (`release.mjs`, `docs/test-account-gate.md`): a check of a committed build marks that commit on
GitHub ("Photo Cleaner test account": passed or failed), and Submit to Chrome Web Store won't release a commit
without a pass, unless told to skip it with a reason. It says which commit it counts for, or why none (uncommitted
changes, a build older than the sources). The mark comes from `npm run release-check` (below), not from the daily
check (`npm run check -- --mark` still marks). Checked before pushing: push, then `npm run certify`.
`npm run release-check -- --local` marks nothing.

**Speed** (`speed.mjs`): this laptop is the benchmark. Each result keeps Step 1's timings by part, whether the laptop
was plugged in (at the start and the end) and Edge's version. Photo Cleaner's own share of the read (its pauses and
the time not spent waiting for Google's answers) is compared with the median of the last 5 passed, plugged-in checks of
the same kind (full read or quick refresh). Half again as long and at least 30 s more is "SLOWER" and exit code 1.
Google's own time is shown but not judged: it varies from day to day. On battery, or with fewer than 3 such checks yet,
the speed isn't compared. Analysis speed (Step 2) is for the release run (`docs/roadmap.md`, M7).

It runs only while you are signed in to Windows (Edge needs the desktop). It tells nobody yet: read the latest
result in `checks/`, or ask Claude to.

## By hand, afterwards

The API can't mark favourites, archive or share. In the test account's Edge, on photos.google.com:

- Favourites and archive: done 2026-12-14 on whole days of the plan whose photos are all in albums or none are, so
  we know exactly which are protected twice. The days and counts are in `by-hand.json` (20 favourites, 23 archived,
  8 of them both). `expected.json` is written again on every fill, so they live apart.
- The first scan's results (`by-hand.json`, `firstScan`) are the baseline the daily check compares against. Its
  141 duplicate groups are 19 more than planned: the made-up pictures look alike to the AI (92–94% for different
  pictures), so duplicate finding is judged in a second round with real-looking pictures, which the Clutter
  categories need too.
- Shared (done 2026-12-26, `by-hand.json`, `sharedAlbum`): `node shared.mjs` signs in as `test2` (its own Edge folder and
  `token-test2.json`; test2 must be on the Cloud project's Test users) and uploads 8 made-up photos into one album.
  Google discontinued the API's album sharing, so by hand: in test2's Edge share the album with test1; in test1's Edge
  accept it and use "Save photos" on 2 of the 8. Library +2, albums +1; the other 6 are only in the shared album.

## The release check

```
cd tools/test-account
npm run release-check          # npm run release-check -- --local marks nothing on GitHub
```

Run it before every release (about 30 to 40 minutes). It runs, one after the other, `trash.mjs` (below), `canary.mjs`
(the top Search result, an ordinary eligible photo, is trashed through the real queue, confirmed in Google's trash,
restored), `resume.mjs` (a library read on test1 is paused, its Google Photos tab closed, its background page closed,
and the extension reloaded; each time it must carry on to the baseline's counts: manual checks 2.2, 2.3, 7.1, 7.4),
`erase.mjs` (on test2, which has to have Developer mode on in its Edge: it scans and analyses test2's 8 photos, then
both erases and their Cancel buttons with a second review tab open, what each empties and keeps, the same library
afterwards, and that the full erase removes the AI model; manual checks 6 and 6a, except 6a.4 and 6a.5) and `check.mjs` (the library read compared with the baseline, last, so it also shows the write steps
left the library as it was). A failing step doesn't stop the next. All three must pass for the mark on GitHub that
Submit to Chrome Web Store asks for (`docs/test-account-gate.md`). Result: `checks/releases/<time>.json`. Exit code 0:
all passed; 1: a step failed; 2: a step couldn't run. Each step also runs alone: `npm run trash`, `npm run canary`,
`npm run check`. `driver.mjs` is what the two write steps share.

**The AI model, kept in a folder** (`model.mjs`, `npm run model`): the model (316 MB) is in the browser's cache, and a
full erase deletes it, so `erase.mjs` copies it back from `~/PhotoCleaner-test/model/` into test2's browser instead of
downloading it. `npm run model` fills that folder from test1's browser (once, and after the model's revision in
`extension/src/app/ai/model.ts` changes and test1 has analysed with the new one; the folder of another revision is
refused). The download itself (its progress bar) stays a hand check.

## The shared-photo trash check

```
cd tools/test-account
npm run trash          # npm run trash -- --dry stops before anything is trashed
```

Writes to test1 (made-up photos only): the 2 photos saved from test2's shared album are copies in test1's library
that the shared album keeps protected ("in an album", matched by dedup key). It finds them in the extension's
database, checks Search does not offer them, turns "in an album" protection off in Settings, finds them in Search
(its model, by key: Search keeps only a query's 300 best matches, so it tries several queries), marks exactly those
two, presses Trash and "Move to trash", waits until the queue has read both back from Google Photos' trash
(COMPLETED), presses Undo and waits until both are RESTORED, and always turns the protection back on. Exit code 0:
passed; 1: differs or failed; 2: couldn't run. It needs the scan to have read the shared album (run `npm run check`
first after changing the shared album) and the analysis to have covered the 2 photos.

