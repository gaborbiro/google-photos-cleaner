# Photo Cleaner: notes for coding agents

Read this before changing anything. It applies to every agent (Codex, Claude Code, …).

## What this is

Photo Cleaner finds duplicates and clutter in very large Google Photos libraries and moves what the user
approves to the trash. It is a Chrome extension (`extension/`) that runs everything in the browser: it
reads the library through the user's photos.google.com tab, analyses photos with an AI model on the
graphics card (WebGPU), and stores everything in IndexedDB. The rules that decide what is protected and
what counts as a duplicate are Kotlin Multiplatform, compiled to JavaScript for the extension. (A Kotlin
desktop app, the original prototype, was removed on 2026-10-18; it is in the git history.)

`docs/roadmap.md` (on the main branch) says where the project stands and what comes next.

## Verify every change

Run this before you call a change done. It must pass, and it is what CI runs (`.github/workflows/build-and-package.yml`):

```
cd extension
npm run full
```

It runs, in order, stopping at the first failure:
1. Gradle: builds the shared Kotlin rules for the extension (`extension/generated/kotlin`), then runs
   their tests.
2. The extension's typecheck, tests (vitest) and build.

One-time setup on a new machine (needs network):
- JDK 22 and Node 24 on the PATH.
- `cd extension && npm ci`

The extension's tests and build refuse to run against an old copy of the shared Kotlin rules. If they
say so, run `npm run kotlin` (or `npm run full`, which does it).

**Extension versions.** There is one version number, in the source manifest
(`extension/static-app/manifest.json`): local builds, GitHub releases and the store all use it.
- Whenever you change and rebuild the extension (including `npm run full`), first raise the
  **fourth** part of that version: `0.6.14` → `0.6.14.1`, `0.6.14.1` → `0.6.14.2`. The first three
  parts stay those of the last release. Verify that the built manifest has the same new version and
  report it to the user, so they can click Reload in Chrome's extensions page and confirm the new
  fixes or improvements are loaded.
- Whenever you build, build for every browser: `npm run build` (Chrome, `extension/dist-app`) **and**
  `npm run build:firefox` (`extension/dist-firefox`), and check that both built manifests carry the new
  version. Tell the user which folder (of which checkout or worktree) each build is in. A build for one
  browser alone leaves the other at an old version, which looks like the change did not load.
- Only a three-part version is a release, and you never set one: the **Submit to Chrome Web Store**
  workflow does, when the user runs it and chooses the next patch or minor version. It commits
  "Release 0.6.15" to master, releases and submits it; after pulling that, the next local build is
  `0.6.15.1`. A four-part version on master releases nothing. So the store's versions go up one at a
  time (`docs/github-releases.md`, "Versioning and retries").

## Layout

| Path | What |
|---|---|
| `extension/src/app/` | The extension. `background/` service worker, `engine/` hidden background page (scans and AI), `content/` + `page/` scripts in photos.google.com, `popup/`, `review/` (the review tab: Scan, Duplicates, Categories (shown to users as Clutter), Search, Settings) |
| `extension/src/app/{scan,ai,duplicates,categories,search,shared}` | The logic: models and stores. Screens only draw what these work out |
| `extension/test/` | The extension's tests (vitest, fake-indexeddb, fakes in `test/app/fakes.ts`) |
| `extension/local-icons/` | The black icons of a local build (`npm run build`), so it can be told from the store version (`scripts/localBuild.mjs`) |
| `extension/generated/` | Built from Kotlin by `npm run kotlin`. Git-ignored. Never edit |
| `extension/vendor/gptk/` | Copied verbatim from an MIT project. Never edit (see `UPSTREAM.md`) |
| `extension/src/page/`, `extension/src/content/relay.ts`, `extension/src/shared/` | The page script's operations on Google Photos (`trashOps.ts` holds the only writes), its relay, and their messages |
| `features/shared/protection`, `features/shared/duplicates` | **Shared rules** (Kotlin Multiplatform, JVM and JS): what is protected, duplicate grouping, keeper choice, the review queue, calibration maths. Tests in `features/shared/duplicates/src/commonTest` |
| `repositories/*/domain` | The models the shared rules read (multiplatform) |
| `site/` | The website: the landing page (`index.html`, its photo renders in `p/` and self-hosted fonts in `fonts/`) and the privacy policy, published by `.github/workflows/publish-website.yml` to https://photocleaner.org/ |
| `spikes/` | Experiments from phase 1; not part of the product |
| `tools/test-audit/` | Replays recorded faults to check the tests catch them (`docs/test-audit.md`) |

## Rules

**Safety comes first.** The app moves photos to the trash. Nothing may ever be offered for the trash
unless the shared rules call it ELIGIBLE with the user's protection choices. Photos of unknown status
are never trashable. Approved photos go to Google Photos' trash (`duplicates/googleTrash.ts`); there
is no simulated mode. What counts is where each photo is afterwards, read back from the trash. The
only requests that change the user's Google Photos are trash and restore, in
`extension/src/page/trashOps.ts`, which only Photo Cleaner's own page script includes (the tripwire
tests in `extension/test/ops.test.ts` enforce this). Do not add any other (album edits, favourites…)
unless the user explicitly asked for that change. Every write goes through the trash queue; every new
write path needs tests for refusing protected photos.
- The trash queue also waits, sending nothing, while the developer's switch on the website pauses trashing for
  everyone (`site/status.json`, `duplicates/trashPause.ts`, `docs/pause-switch.md`); it fails open when the file
  can't be read. Don't make it fail closed, and don't send anything with its request.
- Search's sweep checks every photo again against the latest scan and the current protection choices
  just before queueing it; the trash queue checks it again against a fresh, complete scan just before
  sending. On a scan out of date (its albums read in full more than a day ago) the tabs still queue,
  as that scan had the photos, and the queue starts "Check for new photos" itself and sends nothing
  until it is done (duplicates/trash.ts). `extension/test/app/sessions.test.ts` tests this through the
  real wiring (`duplicates/session.ts`, `search/session.ts`, `categories/session.ts`); a change to that wiring needs tests there.

**Google's undocumented requests.** Photo Cleaner talks to Google Photos the way Google's own page
does, and Google can change that any day. When an answer doesn't fit (`PROTOCOL`, `BAD_REQUEST`),
stop and show the shared message in `extension/src/app/shared/googleProblems.ts`, saying nothing in
the library was changed; log the details with `logGoogleProblem`. Never count such an answer as one
failed photo, never retry it as if the connection dropped, and never carry on guessing.
- The one exception: the scan's read of Google's own screenshots album, which only adds photos to the Screenshots tag
  and tells the duplicate rules which photos are screenshots (they are then not compared by sharpness), and protects nothing. A problem there is logged (`stops: false`, no `feature_failed`), what was read of the album is
  dropped, and the scan goes on without it (`screenshotsPhase` in `scan/session.ts`). Don't extend this to a read
  that protection or the trash depends on.
- `logGoogleProblem` also keeps the problem in the problem log (`shared/problemLog.ts`, shown by
  Copy diagnostics), with what the page script saw: the request, where the parser gave up
  (`within(...)` paths in `page/normalize.ts`) and the answer's structure (`page/skeleton.ts`),
  never its values. A new reading step in `normalize.ts` should say where it reads (`within`).

**Shared rules live in Kotlin.** Grouping, protection and the review queue are in `features/shared/*`,
tested in `commonTest`, and compiled for the extension. Don't reimplement them in TypeScript.
- If you add a Kotlin module that is compiled to JavaScript, `kotlin-js-store/package-lock.json`
  changes: run `./gradlew kotlinUpgradePackageLock` and commit the lock.
- The extension's trash queue and search ranking are TypeScript for now (see the roadmap).

**Speed.** The analysis does every photo of a library, often tens of thousands. Before adding or changing
any per-photo work, read `extension/src/app/ai/AGENTS.md`.

**The extension's database** (`extension/src/app/shared/db.ts`, version in `shared/constants.ts`):
- Add stores in `upgrade()` only through `create(...)`, which only adds and is safe to run again.
  Never drop or clear users' data in an upgrade. (The two exceptions: the upgrade from version 1
  clears the `jobs` store, which then held only M1's pretend scans; version 7 removes the
  `simulatedTrash` store, which held only pretend trashing, from before there were users.) Data may
  move to a new store when its key must change: copy every record and remove the old store in the same
  upgrade, which is one transaction (see `moveFingerprints` in `db.ts`), and mark the old store
  `movedTo` in the test.
- Raise `DB_VERSION` once per change set, with a comment saying what it adds. In
  `extension/test/app/db.test.ts`, add the new stores to `STORES_BY_VERSION` and the outgoing version
  to the versions upgraded from, so an update from every earlier version stays tested.
- Every store opens the database with `openDatabase(factory, onClosed)`, so it reconnects after an
  upgrade or after the data was erased.

**No logic in screens.** React components only draw. Texts, counts and states come from the models
(`shared/jobView.ts`, `duplicates/reviewModel.ts`, `categories/categoriesModel.ts`, `search/searchModel.ts`), which are tested.

**React effects must not return anything but a cleanup function.** Write `useEffect(() => { … })` with
a block body. For example, newer Chrome returns a Promise from `window.scrollTo`, and an effect that
returned it blanked the whole page.

**Wording.** Photos are "trashed", never "deleted". The app's own data is "erased" ("Erase Photo
Cleaner's data"). Plain words for users, no jargon.

**Usage statistics** (`shared/usage.ts`, `docs/usage-events.md`). Only fixed codes from our own lists are sent, never
text, messages or keys. A failure is reported with `reportFailure` (`shared/failureReason.ts`), which picks its reason
from a complete fixed list and keeps the details in the problem log for Copy diagnostics. When you add a way for
something to fail, or a failure shows up as `other`, give it a reason of its own (the steps are in
`docs/usage-events.md`, "Failure reasons"). Never rename or remove a value GA has already received.

**Privacy.** Only numbers about photos are stored (fingerprints, quality, dates), never images. Never
log photo keys, URLs, album titles, tokens or account details. Never commit secrets.

**Docs.** Don't write down where releases stand now (the latest version, what a store serves, "not released yet"): it is
out of date by the next release. Link the release dashboard (https://photocleaner.org/releases.html) or GitHub Releases
instead. A version is fine where it never needs updating: when something changed ("since 0.6.17.8"), or an example.

**Tests.**
- Never delete, skip or weaken a test to make it pass.
- When one fails, find out what it protects first, then fix the code, or the test only if the
  intended behaviour changed (and say so).
- Tests must not depend on the time zone or locale: build dates with `new Date(y, m, d, h)` (local
  time), not `Date.UTC`. The tests run in California time (`vitest.config.mjs`), so a mix-up of UTC
  and local time fails on every machine. The one exception is a photo's own time with its time zone
  offset (`takenAtMs` with `takenOffsetMs`, as in `trips.test.ts`): that is an instant plus a known offset, so
  it is built in UTC and the offset says where it was taken.
- `extension/test/app/screens.test.tsx` opens each page (popup, review tab and its tabs) in a pretend
  browser with a made-up library, clicks and presses keys as a user would, and fails on any logged
  error. When you add a page, a tab, a button or a key, add it there.
- Some things can only be checked in Chrome by hand: loading the AI model, the real erase, resuming
  after Google Photos reopens, the spinning tab icon, the keyboard feel. Say so when a change touches
  them, naming the parts of `docs/extension-manual-checks.md` to go through.

**Git.**
- Stage only your own changes. Write a fresh commit message for each commit.
- Push only your own working branches. Never push to `master`, `main` or `release`: only the developer does (the
  branches' rules on GitHub say so too; see "CI/CD and releases").
- Open pull requests only when asked.

## CI/CD and releases

The same headings are used in the CLAUDE.md of the developer's other projects (DailyMacros, Investments).
Details: `docs/github-releases.md`, `docs/browser-startup-test.md`, `docs/chrome-web-store.md`, `docs/test-account-gate.md`, `docs/edge-add-ons.md`,
`docs/firefox-add-ons.md`.

**Workflows** (`.github/workflows/`)

| Workflow | Runs on | Does |
|---|---|---|
| `build-and-package.yml` (Build and Package) | every PR, push to master, by hand, and called by Submit | `npm run full` on Windows, then the start-up test: the ZIPs opened in the real Chrome, Edge and Firefox (`docs/browser-startup-test.md`). On master, if the manifest version has three parts and is above every published release: builds the ZIP with production Analytics settings, and the two Firefox ZIPs, and publishes GitHub Release `v<version>`. A four-part version is checked, releases nothing, and warns "No release" |
| `submit-to-chrome-web-store.yml` (Submit to Chrome Web Store, Edge and Firefox) | by hand, on master | The release. Checks the test account gate, commits "Release x.y.z" to master, runs Build and Package on that commit, uploads it to every store for checking (one failure and nothing is sent anywhere), then three jobs side by side: uploads the ZIP to the Chrome Web Store for review and tags `store-v<version>`; sends it to Edge Add-ons for certification and tags `edge-v<version>`; sends the Firefox ZIPs to Firefox Add-ons and tags `firefox-v<version>` |
| `check-stores.yml` (Check stores) | every hour | Reads what each store serves and its review's state, for the release dashboard, and saves it on the branch `store-status` (`docs/release-dashboard.md`) |
| `publish-website.yml` | push to master touching `site/**` (or by hand) | Deploys `site/` to GitHub Pages: https://photocleaner.org/, the privacy policy and the pause switch (`site/status.json`) |

**Versioning.** One number, in `extension/static-app/manifest.json`. Local builds raise the fourth part
(`0.6.21.1`); only the Submit workflow sets a three-part release version (see "Extension versions" above).
Tags: `v<version>` = GitHub Release, `store-v<version>` = sent to the Chrome Web Store, `edge-v<version>` = sent to
Edge Add-ons, `firefox-v<version>` = sent to Firefox Add-ons.

**Release ceremony** (everything the developer does to ship)
1. Merge to master.
2. On the laptop, `tools/test-account`: `npm run check` on master's build, or `npm run certify` after pushing a
   commit checked before the push. It marks the commit "Photo Cleaner test account" on GitHub.
3. Hand checks in Chrome, as the change needs (`docs/extension-manual-checks.md`).
4. Actions → **Submit to Chrome Web Store, Edge and Firefox** → Run workflow on master → "the next patch version" (usual)
   or "the next minor version"; "publish straight away" or "wait for me" (Chrome only: Edge publishes once
   certified, Firefox once signed). Only an urgent release ticks "Release without the test account check", with a reason.
5. If a job fails: nothing was sent unless a `submit-…` job ran. **Re-run failed jobs** if it can work the second time; if the
   release scripts needed a fix, merge it and run the workflow again with "the last release again, to the stores it has not
   reached" (no new version; the release's own check still counts). Details: `docs/chrome-web-store.md`, "When a release fails".
6. Later, https://photocleaner.org/releases.html says whether anything failed and what each store has approved
   (`docs/release-dashboard.md`).
7. `git pull` master (the "Release x.y.z" commit); the next local build is `x.y.z.1`.
8. If the store description or screenshots changed: paste them in the dashboards (no workflow touches listings).

**Other manual operations**
- Pause trashing for every user: edit `site/status.json` on master (`docs/pause-switch.md`).

**Secrets and settings** (GitHub → Settings → Secrets and variables → Actions)
- `GA4_MEASUREMENT_ID` (variable or secret), `GA4_API_SECRET` (secret): production Analytics in release ZIPs.
- `CWS_WORKLOAD_IDENTITY_PROVIDER`, `CWS_SERVICE_ACCOUNT`, `CWS_PUBLISHER_ID`, `CWS_EXTENSION_ID` (variables):
  Google sign-in without a stored key (Workload Identity Federation, master only). Environment `chrome-web-store`.
- `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID` (variables), `EDGE_API_KEY` (secret, **expires**: renew it in Partner Center →
  Publish API). Environment `edge-add-ons`.
- `FIREFOX_API_KEY`, `FIREFOX_API_SECRET` (secrets): Mozilla's JWT issuer and secret (Developer Hub → Manage API Keys).
  Environment `firefox-add-ons`. The first version goes by hand (`docs/firefox-add-ons.md`).

## Running the extension

1. `cd extension && npm run kotlin && npm run build`
2. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist-app`
   ("Photo Cleaner").
3. Open photos.google.com, signed in.
4. After changes, press ↻ on the extension, then reload the Google Photos tab.

**Firefox:** `npm run build:firefox` builds into `extension/dist-firefox/`; load it from
`about:debugging`. What differs from Chrome, and what the trial found: `docs/firefox.md`.
`npm run package:firefox` makes the add-on and its source ZIP for Mozilla; the release workflow runs it
(`docs/firefox-add-ons.md`).

**Side by side, from a worktree:** `cd extension && npm run try` opens this checkout's build in a Microsoft Edge
of its own (its own data, sign-in and lab folder; the first time, a copy of the main checkout's), and reopens
it after a rebuild. Run it yourself when the user wants to try a build; the skill `try-in-browser`
(`.claude/skills/try-in-browser/SKILL.md`) says how. `npm run try -- --days-ahead <n>` does the same
with the extension's own pages pretending `<n>` days have passed (`scripts/pretendClock.mjs`), to see the app as
users will tomorrow.

**The developer's Firefox, from any checkout:** `cd extension && npm run build:firefox && npm run try:firefox`
closes the Firefox that is open (politely: its tabs come back), then starts the developer's main Firefox (its default
profile, signed in to Google Photos, with Photo Cleaner's data) with this checkout's `dist-firefox` loaded, and loads
it again after each `npm run build:firefox`. Firefox has one profile, so one build at a time: running it from another
checkout switches the build. Run it yourself when the user wants to try a Firefox build, **but ask first when their Firefox
may be busy** (an analysis can be running in it: closing it stops that). Script header: `extension/scripts/tryInFirefox.mjs`.

## Agent skills

### Issue tracker

GitHub Issues in gaborbiro/google-photos-cleaner, read with `gh issue view <n> --comments`. Users report
problems there (the issue form labels them `bug` and `needs-triage`); planned work is in `docs/roadmap.md`,
not in issues. Create, label, comment on or close issues only when asked.

### Specs and decisions

A change's spec is the issue its commits name, else its roadmap item or the task's brief. The decisions made
so far are under "How we got here" in `docs/roadmap.md`.
