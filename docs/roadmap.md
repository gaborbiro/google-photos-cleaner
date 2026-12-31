# Photo Cleaner: road to production

The one place that says where we are. Ask "where are we now?" or "what's next?" in any chat;
Claude reads this file, answers from it, and ticks items as they get done. Finished work is kept
short under "How we got here"; the details are in the git history.

Legend: `[x]` done · `[ ]` to do · `[~]` in progress

## Where we're heading

One browser extension. The AI runs in the browser on the computer's graphics card (WebGPU), photos
and data never leave the computer, and Google Photos is reached through the user's own signed-in
tab. Works in Chrome, Edge, Brave and other Chromium browsers, on Windows, Mac and ChromeOS. Desktop
only.

Not possible: a plain website or phone app. Google's official Photos API can't read a whole
library (since March 2025) and can't trash anything; only code inside photos.google.com can.

Target audience: people with huge libraries (anyone can review 500 photos by hand), so the first
analysis time is the main UX challenge.

Beyond duplicates (kinds of clutter, failed shots, thinning events…): see
[cleanup-roadmap.md](cleanup-roadmap.md).

### How it's put together

| Surface | Role | What's on it |
|---|---|---|
| Toolbar popup (click the extension icon) | The front door: says what to do next | No Photos tab → "Open Google Photos"; scanning → progress; something to clean → "Review my photos" (opens the review tab) |
| Review tab (own browser tab) | The workbench | Scan, Duplicates, Clutter, Search, Settings (protection choices, usage statistics, diagnostics, erase) |

The work runs in a hidden background page (offscreen document), so closing the popup or a tab never
stops a scan or a trash send; both surfaces are windows onto the same saved state.
(Chrome's side panel beside Google Photos was a third until 0.6.21.10. The user had it removed on 2026-12-23: it
showed nothing the popup and review tab don't, and its button in the popup confused.)

Scan shows two numbered steps: **Read your library** (counts and protection report, ready as soon
as the photo list is read) and **Analyse photos** (AI progress, detail and **Full speed**). One
Scan button runs both in order.

### Design principles

- Techy and in control rather than polished: show what's happening and what's stored, in plain
  words (e.g. "AI files: 290 MB · only needed while scanning; downloaded again next time ·
  [Free up space]", visible, not hidden in settings). The user should feel in charge of the process
  and of their data.
- Native web feel (not a canvas-drawn UI).

## How we got here

- 2026-10-12 – 10-13: desktop prototype (Kotlin, Compose) with scan, protection rules, duplicate
  groups, search & sweep and simulated trash; used on my own library to settle the UX (keys,
  wording, layout).
- 2026-10-13 – 10-14: browser spike, then **go**. Key findings, all on my 180 labelled pairs:
  - Model: EmbeddingGemma 2 (onnx-community, Transformers.js, Apache 2.0, no sign-in). Quality in
    the browser practically the same as the desktop.
  - Detail **140** (desktop used 280): same duplicates and search quality, ~5.7 photos/s on the RTX
    (~1 h for my 17,200 photos), 1.5 photos/s on Intel built-in graphics (~3¼ h). Detail 70 for
    weak machines: 2.7 photos/s on Intel, search loses 2–4%.
  - Weights: **4-bit (q4) by default**, ~290–316 MB: a third of fp16's download, same quality, and
    no need for half-precision support on the graphics card. A library stays on one detail and one
    weight format.
  - The hidden background page is as fast as a tab (6.0 photos/s) and survives closing the panel;
    the AI runtime is packed into the extension (no code from the internet).
- Built as milestones, each usable on its own: M1 foundation (popup, panel, review tab, background
  page) · M2 library scan in the browser (counts identical to the desktop's) · M3 AI analysis
  (download with space check, speed check with time estimate, newest first, resumable, half speed
  while the user is busy, waits for the charger; 5.2 photos/s on the RTX, the hardware's limit) ·
  M4 Duplicates review · M5 Search & sweep · M6 real trashing.
- The desktop app was removed on 2026-10-18 (it is in the git history). Protection, grouping, the
  review queue and calibration maths are shared Kotlin (`features/shared/*`); the trash queue and
  search ranking stay TypeScript, now that the extension is their only user.
- Duplicates = at least the threshold similar AND taken within 2 minutes. Threshold **0.915** at
  both details (dev-calibration.html: at 140, 98.7% precision and 86.0% of duplicates found; at 70,
  no wrong pair and 83.7% found). Chosen like the desktop's: the lowest threshold with at most one
  wrong pair.
- Real trashing (2026-10-15): Google Photos' own trash and restore requests, at most 50 photos each,
  only in Photo Cleaner's page script; what counts is where each photo is afterwards, read back from
  the trash; undo restores. The simulated trash was removed on 2026-10-17. Since 2026-11-04 the
  queue runs from the background page and keeps going after the review tab closes or the browser
  restarts; an incompatible Google answer stops it (2026-11-05).
- Protection choices (favourites, albums, archive; all on by default; unknown status always kept),
  plain error messages with retries for hiccups, one shared "Google changed something" message
  with Copy diagnostics, the erase button (in Settings), and the Settings tab.
- Published: Chrome Web Store (first sent 2026-10-29; what each store has now is on the
  [release dashboard](https://photocleaner.org/releases.html)), privacy policy on GitHub Pages (2026-10-30), branding-v1 icons,
  pricing decided (core free for good; optional paid extras maybe
  later, via an outside payment service with a licence check).
- Clutter tab (0.6.0, 2026-12-06; [categories-tab.md](categories-tab.md)): the library sorted into
  categories, each with its own review page, "Doesn't belong" (Keep since 2026-12-08), and Recently
  trashed with Restore.
  Since then (2026-12-07): Google Photos' own screenshots are in the Screenshots tag; every page
  opens with nothing selected, and Space marks photos for the trash.
- Check for new photos (2026-12-07): within a day of the last full read it reads again only the
  albums Google reports changed (a quick refresh), and the analysis works from the scan's photo list
  instead of reading the library a second time.
  Trashing needs a full read (decided 2026-12-08): nothing is trashed on album contents from a full
  read that started more than a day ago, however fresh the quick refresh that carried them over. The
  quick refresh rests on Google updating an album's modified time; tests on the owner's library have
  held (2026-12-07, and 2026-12-08: a photo added to an album from the phone app was noticed), but
  the evidence is thin, and safety outweighs the cost. Measured on the owner's library, 82 albums:
  a full read took 2 min 7 s, a quick refresh 1 min 19 s; album contents were 90 pages, about 50 s.
  With hundreds of albums a full read could take minutes, which is acceptable before trashing. A
  quick refresh builds only on a full read less than a day old, the same limit, so an out-of-date
  library is always followed by a full read (one checked late in the day goes out of date soon
  after: accepted); the quick refresh stays useful within the day (browsing, the analysis, checking again). Every full
  read still checks what a quick refresh would have missed (Copy diagnostics, "Quick refresh check").
  Rejected: going back to full reads after a missed album, reported through usage statistics; only
  shortening the week.
  Trashing on an out-of-date scan (the owner's wish, 2026-12-08): Duplicates, Search and Clutter
  queue the photos instead of refusing, and the background trash queue starts Check for new photos
  itself; a banner above the tabs says how many photos wait and to keep Google Photos open. Nothing
  is sent until the fresh scan is done, and only what it still calls trashable.
  No waiting to look (the owner's wish, 2026-12-12, from users' complaints): while a check for new
  photos reads (or after it paused or failed), the tabs show the last finished scan instead of
  standing empty, and queueing from it works as on an out-of-date one. A finished Scan, however old,
  is "Scan complete" with no out-of-date warning, and its protection counts are as it was then;
  only an analysis stopped part way on an old photo list still asks for a check. Next, if the wait
  before trashing still hurts: check each queued photo and its keeper with Google just before
  sending, instead of a full read (not tried yet).

## Now: use it

- [~] Sort my own photos with it; polish the flow, keys, wording and layout as I go

## Finish the browser version

### AI and performance

- [ ] Search with the 4-bit model: check it is as good as fp16 was
- [ ] 4-bit speed on built-in (Intel) graphics
- [x] Faces beside the fingerprint, not after it: the face model runs in a worker of its own (Linux,
      NVIDIA RTX 2070, 2026-12-06: 417 ms of AI per photo, ~130 of it the face model on the page's one thread)
- [ ] Weak or unusual graphics: no WebGPU already gets a plain message (on Linux, one that says
      Chrome there uses WebGPU only with some cards). An AI failure mid-analysis (seen on Linux with
      NVIDIA, inside the AI runtime's WebGPU code) starts a fresh background page, which carries on,
      if the run got at least 20 photos done; otherwise it pauses saying so. Still open: too little
      graphics memory, and whether a CPU-only fallback is worth having (probably far too slow for
      big libraries; measure it)

Provisional minimum: Chrome/Edge/Brave from 2023 or later (WebGPU, Chrome 113+); Windows 10/11,
macOS or ChromeOS (Linux depends on the graphics card); graphics from ~2017 or later (Intel/AMD
built-in, NVIDIA, Apple M1+); 8 GB RAM (16 comfortable); ~450 MB free disk (the 4-bit model is
316 MB; the app asks for 1.3× that free before downloading). Safari would need a separately
packaged app: out of scope.

### Duplicates and Search

- [x] Show similarity in words (2026-12-08): each photo says once how close it is to the keeper,
      **Practically identical**, **Very close** or **Similar, check it**, with the exact % small and grey.
      Breaks from the labels, per detail (SIMILARITY_BREAKS in i/model.ts): 0.970 and 0.950 at 140,
      0.955 and 0.935 at 70. Above the top break no labelled pair was different and about half were the
      same photo; the lowest band was nearly all other shots of the moment, just above where different
      photos begin. Rests on 161 labelled pairs (34 above the threshold at 140): more labels in
      0.90–0.97 would firm it up
- [x] Keeper choice people can trust, first part (2026-12-30): photos measuring the same (the size, in every burst)
      no longer count as better or worse, which had favoured the newest; "Sharpest" and "Highest resolution" only when
      the others differ; Google's screenshots are never compared by sharpness or exposure: the largest is kept, else
      the newest ("Same quality, newest kept")
- [x] One group per burst (2026-12-30): shots that keep coming, each similar to one within 2 minutes of it, are one
      group of any size (it was at most 12, all within 2 minutes of the keeper, which split one moment into several
      groups). Every photo proposed is still at least the threshold similar to a keeper directly, so a run that
      changes on the way has several keepers
- [x] Duplicates by month, with the current month as the goal, and milestones for a month and a year cleared
- [x] What was trashed from Duplicates, by month and year, each restored at once (2026-12-30): a line per group would be
      hundreds. No restoring of single photos for now (the user): Z, or Google Photos' own trash
- [~] Better blur and face checks for the keeper choice, measured against the keepers the user picked. First, a face
      turned to the camera over a sharper photo without one: on trial on the developer page `dev-faces.html`
      (`dev/faceKeepers.ts`), which compares it with the user's past picks and lets them judge the groups still to
      review. If it agrees with them better, it goes to the shared Kotlin rules. Smiles and open eyes would need
      another small model, only for duplicates with faces
- [x] Kinds of clutter: the Clutter tab ([categories-tab.md](categories-tab.md)), tuned on the developer
      page `dev-clutter.html`. Next steps and later milestones in [cleanup-roadmap.md](cleanup-roadmap.md)
- [ ] "Add to album…" for search results (a new album or an existing one). A write request, like
      trashing: one request at a time, every photo confirmed, failures shown; needs the user's
      explicit go-ahead as a new kind of write. Bonus: photos in an album are protected, so it is
      also "keep all of these"
- [x] "Less like these". Ranking: text + average of the "more" examples − a share of the average
      of the "less" examples; a photo closer to any "less" example than to every "more" example
      drops out. The examples show above the results as +/− thumbnails, each removable

### Trashing

- [ ] Work out the "still eligible?" check once per scan and protection setting, not per batch
- [x] Reading the trash back as the trash fills up (one page of the listing per ~500 photos):
      not needed (2026-12-10). Google lists the trash most recently trashed first, so the check after
      trashing finds the photos on the first page and stops. Only a restore (proving a photo left
      the trash) or a photo that didn't arrive reads to the end; both are rare, and a restore wrongly
      taken as done would lose the photo after 30 days, so they keep the full check

### Google's undocumented requests

Rule: when an answer doesn't fit, stop before changing anything and say so plainly; never carry on
and guess (see AGENTS.md).

- [x] Signed-in check reads values from Google's page; if Google renames them, users are told
      "signed out" when they aren't (2026-12-10): when a value is missing, the page's other signs
      decide (Google's account button, a sign-in link, Google's sign-in cookie; `page/rpc.ts`).
      Plainly signed in (the app's page with some values gone, and the account button; the cookie alone never decides): Google changed something, said in the shared words and logged ("account
      check"). Plainly signed out: a sign-out, as before. Signs that can't settle it: "Google Photos
      looks signed out, or Google changed something", logged too
- [x] A remote "pause trashing" switch (2026-12-10): `site/status.json` on the website, read by
      the trash queue before it sends anything, failing open; a static file rather than Firebase
      Remote Config, which would send a lasting installation ID with every check
      ([pause-switch.md](pause-switch.md))
- [x] Error reports must include these, so we know within hours (2026-12-10: `google_problem`,
      see usage reporting below; the owner's GA alert is set up separately)

### Data controls

- [x] Storage line with [Free up space]: decided against (2026-12-10). "Erase Photo Cleaner's data"
      already removes the AI model files with everything else, and removing them alone only saves
      disk space until the next analysis downloads them again
- [x] "Forget this account's library": decided against (2026-12-10). It helps only someone using
      two Google accounts who wants to wipe one, and the full erase covers that
- [x] "Erase the AI data, keep my choices": once the cleaning is done, removes the fingerprints, face
      boxes and preview addresses (the sensitive part, see Data privacy) but keeps the decisions and
      protections, so nothing kept is offered again after a new scan. Chosen instead of encryption
      (2026-12-08). Done (2026-12-10), in Settings' Erase card beside the full erase
      (`shared/erase.ts` `eraseAiData`): the whole library scan goes too (its photos carry the
      preview addresses, its albums their names), and with it the scan's and analysis's jobs and the
      developer page's score cache; kept are the decisions, choices, trash queue and history,
      protection choices, the usage answer and the problem log (the speed check's detail goes too since
      2026-12-23, so the next analysis measures this computer again). The AI
      model's files stay (nothing in them is about the user's photos). A scan or analysis under way
      stops; queued photos wait for the new scan and are checked against it
- [x] Warn before uninstalling: Chrome gives extensions no "are you sure?" moment, so say it up
      front, on the Erase card: everything (the scan, the analysis, your
      decisions) lives only in this browser, and uninstalling deletes it; a fresh start means
      scanning (minutes) and analysing (about an hour) again. Disabling keeps it. On the card
      (2026-12-10)
- [ ] Consider exporting decisions (a backup) so they survive a reinstall or a new computer
- [ ] Goodbye page on uninstall (on our website): "Photo Cleaner's data has been erased from this
      computer; your photos in Google Photos were not touched", asks why they left. Its address
      carries nothing that identifies the user
- [ ] Disk full: pause the scan with a clear message and never half-save a decision; a missing model
      is re-downloaded; missing data is reported honestly ("start a new scan"), not a crash. Tools
      like CCleaner can wipe the model cache
- [ ] Reading the library needs a photos.google.com tab (its data feed and access tokens live
      there). Find out whether photos and thumbnails can be fetched without one

### M7 Live Google Photos compatibility monitoring

A scheduled end-to-end check against a dedicated test account, so changes to Google's undocumented
requests are found before users report them. It runs on a dedicated or self-hosted computer with a
real graphics card and a persistent browser profile; a human signs in the first time and whenever
Google asks for a check. The checks run locally on the user's PC (Windows Task Scheduler), each test
account in an Edge data folder of its own (`~/PhotoCleaner-browsers/test1`, `test2`), not on GitHub
Actions: a self-hosted runner on a public repository could run a fork's code on that PC. The test
accounts' credentials (accounts of fake photos only) may be kept on that PC (Windows Credential
Manager), for the script to sign in again when the session runs out; never in the repository's files.
No real user's credentials are ever kept (the user, 2026-12-14).

- [ ] Seed a small, non-personal library with known cases: free-floating photos, favourites,
      album members, archived photos, combinations of those protections, duplicates and
      near-duplicates, similar photos taken far apart, shared or partner-saved photos, videos and
      enough items to exercise pagination. Include genuine migrated Picasa material if a suitable
      account exists; that legacy state may not be reproducible in a new account
- [ ] Keep the expected aggregate results as a fixture: library, favourite, archive, album,
      protected, eligible and unknown counts. Never put the account, photo keys, URLs, album
      titles or images in test output
- [ ] Daily read-only sentinel: open Google Photos, confirm the expected account without logging
      it, read the library, favourites, archive and albums, fetch a few previews, and compare the
      results with the fixture. A changed answer or count stops the run and raises an alert
- [ ] Speed benchmark on the same laptop (the user, 2026-12-18: the checks run there anyway, so it is
      the benchmark). Each check keeps Step 1's timings by part, whether the laptop was plugged in and
      Edge's version, and compares Photo Cleaner's own share of the time (its pauses and the time not
      spent waiting for Google) with the last few plugged-in checks of the same kind (full read or
      quick refresh). Google's own speed varies from day to day, so it isn't what is compared. Battery
      runs still check the counts but aren't compared for speed
- [x] Release gate (the user, 2026-12-18): a check of a committed build marks the commit on GitHub, and
      Submit to Chrome Web Store refuses a commit without a passing mark unless skipped with a reason
      (`docs/test-account-gate.md`). Since 2026-12-26 the mark comes from `npm run release-check`, which
      runs the shared-photo trash check, the write canary and the library check, and passes only if all do
- [ ] Analysis speed: the release run erases the test browser's Photo Cleaner data and scans and
      analyses the whole test library, timing both steps against earlier release runs
- [x] Write canary (2026-12-26, `tools/test-account/canary.mjs`, part of `npm run release-check`): trashes the
      top Search result (an eligible photo) through the real queue, confirms it by reading Google's trash,
      restores it and confirms it is back; the library check that follows proves nothing was left changed.
      It runs on release, not daily. Nothing in the account is personal or irreplaceable
- [ ] Release run: exercise AI analysis, Duplicates, Search, protection, restart/resume and account
      separation against the same account before publishing a build
- [ ] Report only the extension version, stage, outcome and fixed error category. Treat an expired
      Google session as "human sign-in required", not a product failure

### Browsers

- [~] Chrome on Windows and on a MacBook work (2026-10-17); Edge works (the user, 2026-12-10); Brave still to test

### Improvements

- [x] One "keep" across the tabs (the user, 2026-12-08; [categories-tab.md](categories-tab.md), "Keep").
      **Kept by you** is a protection no setting turns off, checked by the shared rules everywhere and
      again by the trash queue just before trashing. K keeps in Duplicates (the group) and Clutter (the
      selected photos); approving a group keeps the copy left behind, so a Clutter page can no longer trash
      the last copy. It replaced Clutter's **Doesn't belong** (H): earlier set-asides, keeps and approvals
      carry over (`shared/kept.ts`). "Kept: 12 · Show" brings kept photos back at the top of a page, and
      a kept photo's note has **Stop keeping**, in Clutter and Duplicates. Search leaves kept photos out.
- [x] Check for new photos by itself on opening (the user, 2026-12-10), so trashing doesn't wait for a
      check. When the popup or review tab opens (or asks again while open, every few seconds) with
      a Google Photos tab signed in to the account, and the albums were last read in full 18 hours ago or
      more, a check starts by itself: over a finished scan only, never the first scan, never over one
      paused or failed, not while an analysis runs. It reads every album (a quick refresh wouldn't renew
      the one-day limit), so the scan stays good for a day. The analysis follows by itself (at the
      user's Full speed choice, shown and changeable throughout: the user, 2026-12-14; it first always went
      at full speed with the switch hidden), only for up to 300 new photos (Settings, "Checking for new photos"; 0 never), and not over an
      analysis the user paused; with more, Duplicates and Clutter say photos aren't analysed yet and Check
      for new photos analyses them. No new state on the Scan card. 18 hours rather than 24: a session that
      starts near the limit would otherwise run into it. The trash queue's own check stays as the backstop
- [x] The computer stays awake while Photo Cleaner works (the user, 2026-12-23: the laptop went to sleep an hour
      into an analysis, as Windows doesn't count a busy graphics card as use). During a scan, an analysis or
      trashing that gets on (`engine/stayAwake.ts`); on battery only at Full speed; the screen may turn off. It
      needs the `power` permission, which shows users no warning (Chrome's permissions list, checked 2026-12-23),
      so an update doesn't switch the extension off. Firefox has no such feature
- [ ] Idea, not decided: tell the user when clutter builds up (the user, 2026-12-10). Background work
      runs while Chrome and a Google Photos tab are open, even with Photo Cleaner's windows closed, but
      never without a Google Photos tab: the wording must never promise more ("while Google Photos is
      open in Chrome"). Open questions:
      - Trigger: only useful if the check (and the analysis, for clutter) also starts when Google Photos
        loads with Photo Cleaner closed (the worker's `photosReady`), which the check on opening doesn't
        do. Then the graphics card works while the user only browses Google Photos (the 300-photo limit
        keeps it short). How often the check on opening runs in practice should inform this
      - Measure: the extension knows no file sizes nor the account's storage (Google shares it with
        Gmail and Drive; original and storage-saver photos count differently), so "% of storage" means
        reading another of Google's undocumented requests. A count ("about 1,200 photos look like
        clutter") or a share of the library ("8% of your photos") needs nothing new
      - How to tell: a number on the toolbar icon (`chrome.action.setBadgeText`, no permission), or
        notifications as an opt-in optional permission. A new permission that carries a warning switches
        the extension off on update until the user accepts it; check whether "notifications" does
        before putting it in the manifest
      - Threshold: when it is "a lot", per category or in all

## Get ready to publish

Before each release: go through [extension-manual-checks.md](extension-manual-checks.md) in Chrome
(and Edge and Brave once they are supported).

- [ ] Data privacy review (go through the Data privacy chapter below; decide on each open concern)
- [ ] Microsoft Edge Add-ons listing
- [ ] Website: landing page with "Add to Chrome", demo, privacy promise
- [ ] Direct download on the website (zip + "Load unpacked" steps for Chrome; signed file for
      Firefox if we support it)
- [~] Optional usage reporting, direct to GA4 Measurement Protocol (no relay): consent asked after
      the first scan, events kept on the computer until the answer, fixed milestones and failure
      categories only. Live collection verified 2026-10-30. See
      [usage-events.md](usage-events.md) and [usage-events-setup.md](usage-events-setup.md).
  - [x] Check that events kept before the answer land at their own times (2026-12-08: each sent
        with the time it happened; ones past GA's 72-hour limit dropped, not moved; see
        [usage-events.md](usage-events.md), Consent and privacy)
  - [x] Update the store's data-use disclosure and listing with the analytics release
        ([chrome-web-store.md](chrome-web-store.md), Privacy practices; 2026-11-13, with 0.5.12)
  - Failures already send a fixed category (Google changed something, rate limit, AI model,
    storage…), and trash results say when a request failed or was uncertain. Still open, the detail:
  - [x] Google changed something (2026-12-10, `google_problem`): where (scan: library /
        favourites / archive / screenshots / album list / album contents; analysis: library /
        previews; account check; previews in review; the trash's send, restore and list), kind,
        Google's request name, extension version. Not the message, even a fixed one: the owner
        decided on fixed codes only, as the policy promises error messages are never sent
  - [x] Google keeps refusing a request: request name and error code (the same event)
  - [ ] Previews stopped (25 in a row failed); rate limits (how often, to tune the pacing)
  - [ ] Unexpected errors: "Stopped by an unexpected error", screens that fail to draw, database
        errors (blocked upgrades, full disk)
  - [ ] The AI model failing to start (no WebGPU, no disk space), and speed check results (which
        computers are too slow)
  - [x] Trash requests that fail or don't take effect
  - Never: photo keys, addresses, album titles, account or email, anything about the photos.
    A random install ID only. Reporting requires opt-in and can be turned off

## Launch

- [ ] 30–60 s demo video (screen recording with captions; Claude can write the script)
- [ ] Posts where people ask for help: r/googlephotos, Product Hunt
- [ ] Collect feedback and fix the first problems

## Data privacy

Kept up to date as we go; reviewed in full before publishing more widely.

### What's stored, and where

- Everything stays on the user's computer, in the browser's private area for the extension
  (inside Chrome's profile folder, under scrambled folder names, e.g.
  `Default\Service Worker\CacheStorage\<hash>\` for the model). No server operated by us, no app
  account and no photo uploads. Optional usage events go directly to Google only after agreement.
- Per photo: an embedding (768 numbers describing the content), quality measurements, where faces
  are (boxes and certainties, never who), when it was taken and uploaded, whether it's protected
  (favourite, in an album, archived), whether Google Photos lists it as a screenshot, and the user's
  decisions (including what they kept). Also album titles, the Google account, and the trash queue
  / undo history.
- The AI model files (~0.3 GB).
- Each photo's preview address (`thumbUrl`), which stops working after a few hours.
- No images. A thumbnail cache was decided against (2026-12-08): reviewing is fast enough without
  it, and it wouldn't help slow connections, since filling it costs the same download.

### Already in our favour

- Library data stays on the computer; optional fixed usage events are separate from library data.
- Other extensions and websites can't read our storage; it belongs to the extension alone.
- Uninstalling the extension makes Chrome delete all of it.

### Concerns, decided in the data privacy review (2026-12-08)

The threat that matters is an offline copy of the Chrome profile (malware that copies files, an
unencrypted backup, a laptop without disk encryption). Someone at the unlocked computer doesn't need
our data: the signed-in Google Photos tab shows and searches the photos themselves.

- [x] Embeddings are sensitive although they're "just numbers": they describe what's in each photo,
      can be searched ("passport", "nude", "bank statement") with the public model by anyone holding
      a copy of the profile, and research shows they can be partly reversed into a rough description
      or image. **Accepted and disclosed; no encryption.** The key would have to live somewhere:
      in the profile it is copied with the data; a password costs every user a prompt and, when
      forgotten, their decisions; Windows' and macOS's own protection (which guards Chrome's
      passwords and cookies) isn't open to extensions; a secret fetched from Google would be another
      undocumented request that can break, losing all the data. Instead: the policy says the data is
      protected only by the computer's sign-in and disk encryption, and "Erase the AI data, keep my
      choices" (Data controls) removes the sensitive part once cleaning is done
- [x] Metadata together says a lot about someone's life: when photos were taken, album titles,
      favourites, the decision history (the account is a scrambled code). Same threat and the same
      decision: accepted and disclosed
- [x] Photo links: the inventory stores each photo's preview address (`thumbUrl`). They stop working
      after a few hours (a computer that slept overnight was refused, 2026-11-27), and a fresh one
      that opened in signed-in Chrome was refused in an incognito window (2026-12-08). **Disclosed**
      as such in the policy. Not checked: whether one opens for a different signed-in Google account
- [x] Optional thumbnail cache: decided against (see above). If it is ever reconsidered: off unless
      the user turns it on, deleted after review, covered by the erase button
- [x] Model download from Hugging Face shows them the user's IP address and that they use the app.
      **Accepted and disclosed** (the policy says so). Hosting it ourselves (one copy, e.g. a GitHub
      release) only moves who sees the address, to GitHub, and may need a new manifest permission,
      which means a store review and a new prompt for users
- [x] Keep all storage inside the extension's own pages. Lesson from the spike (2026-10-14):
      uninstalling both extensions removed all their data, but 1.1 GB of model files cached by the
      earlier test *web page* (localhost:8123) stayed, because it belonged to a website, not the
      extension. Checked 2026-12-08: the scripts in photos.google.com save nothing there (no
      localStorage, IndexedDB, caches or cookies), and the model is cached by the extension's pages.
      **Check again** if our website ever runs the model or a demo itself

### Rules we follow

- [x] The erase button wipes every store we use: database, model cache, settings, and stops the
      background page, so "the same as uninstalling" is true. It says that it doesn't undo anything
      already in Google Photos' trash (kept there 30 days); the undo history is gone
- [x] No usage events or diagnostics contain photo data, keys, addresses, album titles or account
      details (Copy diagnostics and the problem log keep only the structure of Google's answers)
- [x] Optional fixed usage/failure events are off until consent; the privacy policy says so
- [x] Chrome Web Store: privacy policy and data-use disclosure (reads website content on
      photos.google.com, kept on the computer; optional usage statistics as User activity),
      "Limited Use" rules. Usage reporting disclosure added 2026-11-13

## Notes

### Similar products (checked 2026-10-13)

Several Google Photos duplicate cleaners are live in the Chrome Web Store, so Google does allow
this kind of extension. All are small, which leaves room for a better product:

- TopPics: roughly 200–340 users, 3.8★ from 4 ratings; groups photos in the browser, but its
  auto-select sends photos to their server.
- PicSweep duplicate finder: 13–58 users; works in the browser, protects starred photos.
- Cloud Duplicate Finder, "Delete Google Photos", "Google Photos Delete Tool", "Bulk Delete Google
  Photos" (about 77 users): also listed.
- Google Photos Toolkit: a userscript on GitHub (about 1,000 stars), not in a store.
- One cleaner I tried (2026-10-13) draws its panel inside photos.google.com on the right: nice,
  because closing the tab closes both. But it works by scrolling Google's page through every
  photo (slow and visible), seems to compare pixels rather than use AI, and forgot its findings
  when reopened (its state lives only in the panel). Price: "Pro" US$9.99 once, licence checked locally.
- google-photos-deduper: installed by "Load unpacked" from GitHub, not from the store.

No report found of such an extension being removed. The risk that remains: Google changes the
Photos web app and the extension breaks until it's updated.

### Installing from my own website

- Chrome and Edge (Windows, Mac): extensions can only be installed from their stores. The exceptions
  are company-managed computers and developer mode ("Load unpacked"), which works but is techy.
- Edge can install straight from the Chrome Web Store after a one-time "allow extensions from other
  stores" switch. Brave and Vivaldi install from it directly; Opera needs a small helper add-on.
- Firefox: a Mozilla-signed file can be offered on our own site and installs with one click.
  Photo Cleaner works in Firefox and is ready to submit (2026-12-23, `docs/firefox-add-ons.md`).

### Glossary

- Embedding (also "fingerprint"): the AI's summary of a photo as 768 numbers, coordinates in a
  "meaning space". Similar photos get nearby coordinates; similarity 1.0 = the same spot. Text is
  turned into the same kind of coordinates, which is how Search works.
- Extension page: a web page shipped inside the extension (`chrome-extension://<id>/…`), shown in
  its own tab, in a popup, or embedded in another page.
- Background page (offscreen document): an invisible extension page that keeps working with no tab
  open; stops when the browser closes. Not the same as the background worker (service worker),
  which Chrome stops after ~30 s idle.

### Sources

- https://chromewebstore.google.com/detail/bfldbbnccphgfbkgncakfphgipgdfibg (TopPics)
- https://extscope.org/extension/bfldbbnccphgfbkgncakfphgipgdfibg
- https://chromewebstore.google.com/detail/eafmmihnbimmbpnaaojplmgagkfiebjo (PicSweep)
- https://chromeboard.com/extension/google-photos-duplicate-f-eafmmihnbimmbpnaaojplmgagkfiebjo
- https://chrome.google.com/webstore/detail/cloud-duplicate-finder/nancamaalaciknodndipfgknfmlhlnkp
- https://github.com/xob0t/Google-Photos-Toolkit
- https://github.com/mtalcott/google-photos-deduper
- https://developer.chrome.com/docs/extensions/mv2/hosting-changes
- https://support.google.com/chrome/a/answer/7532015
- https://extensionworkshop.com/documentation/publish/self-distribution/
- https://pureinfotech.com/install-chrome-extension-chromium-edge/
- https://huggingface.co/onnx-community/embeddinggemma-2-ONNX
