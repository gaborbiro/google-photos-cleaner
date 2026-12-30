# Firefox

Status (2026-12-23): a trial build works in Firefox, the AI included ("Found so far"). Nothing for Firefox is
released yet; how to is in [firefox-add-ons.md](firefox-add-ons.md).

## What the trial changes

`npm run build:firefox` builds into `extension/dist-firefox/` from the same code as Chrome's build. Only these
things differ:

| Chrome | Firefox | Where |
|---|---|---|
| Background service worker | Event page (`background.scripts`); the same `background.js` | `scripts/firefoxManifest.mjs` |
| Background page (scans and AI) in a hidden offscreen document | A **pinned tab** opened behind the others, closed when the work is done | `src/app/background/engineHost.ts` |
| Keeps the computer awake while it works (`power` permission) | Can't: Firefox has nothing like it, so the computer sleeps as it is set to. For a long analysis, set its sleep timer longer by hand | `background/main.ts` (`keepComputerAwake`), `scripts/firefoxManifest.mjs` |
| Name of up to 75 characters | "Photo Cleaner" (addons.mozilla.org allows 45) | `scripts/firefoxManifest.mjs` |
| `key`, `minimum_chrome_version` | Add-on id `photo-cleaner@photocleaner.org`, Firefox 142 or later, declared data: none | `scripts/firefoxManifest.mjs` |

Which build is which is decided once, at build time (`BROWSER` in `shared/version.ts`). The tests run as Chrome's
build, and `test/app/background.test.ts` also runs the service worker as Firefox's ("in Firefox: …").

**Usage statistics.** Firefox's build has none (2026-12-23), so it declares that it collects no data, and the card that
asks never shows. Mozilla wants them behind Firefox's own data permission (`technicalAndInteraction`), which the user
can turn off while installing or later in about:addons; Photo Cleaner's own question knows nothing of it, and could
send after a "no" given there. To add them: ask with `permissions.request({ data_collection: [...] })`, follow
`permissions.onRemoved`, declare it as optional, tell Firefox's numbers from Chrome's (a `browser` value,
`docs/usage-events.md`), and find a way for Mozilla's reviewers to rebuild the add-on with the same settings.

**The background page as a tab.** Firefox has no offscreen documents, and its event page is stopped after about 30
seconds idle, so a long scan can't run there. A tab can. Its page says what it is and to keep it open. Closing it
pauses the running scan, saying so (`ENGINE_CLOSED_TEXT`); Resume opens a new tab, which carries on from the saved
positions. A tab Firefox unloaded (low memory, or restored without loading after a restart) runs nothing: it is
closed and replaced. So is any engine tab found when Firefox starts or the add-on is loaded: a tab Firefox restored
while the add-on wasn't loaded (a temporary add-on is loaded again by hand) is an empty page at the engine's address,
which looks loaded but runs nothing (found in the first trial, 2026-12-21: the scan stood still).

**The graphics card.** The AI asks for the high-performance card (`ai/embedder.ts`). Left to choose, Firefox on a
Windows laptop ran it on the built-in Intel card at ~1.5 photos a second while the NVIDIA card sat idle. Choosing
High performance for Firefox in Windows' own setting (Settings → System → Display → Graphics) fixed that by hand.

**Already fine in Firefox, unchanged:** the `chrome.*` calls with promises, the page script in Google Photos' own
page (`"world": "MAIN"`, Firefox 128+), access to photos.google.com (granted at install since Firefox 127, and taken
away the same way: `shared/siteAccess.ts`), WebAssembly in extension pages, IndexedDB, workers and `OffscreenCanvas`.
Firefox lets an extension see the addresses of its own pages without the "tabs" permission (it adds
`moz-extension://<id>/*` to the allowed origins), so finding the review tab and the engine tab by address works.

`npx web-ext lint --source-dir extension/dist-firefox --self-hosted` (Mozilla's checks for add-ons): no errors.
Its warnings are `new Function` and `innerHTML` in the bundled libraries (ONNX Runtime, transformers.js, React), and
the side-panel calls, which Firefox's build never makes.

## Trying it

Firefox 142 or later, on Windows or an Apple Silicon Mac (Firefox has WebGPU only there so far; on Linux and Intel
Macs it is behind a flag, `dom.webgpu.enabled` in about:config).

1. `cd extension && npm run kotlin && npm run build:firefox`
2. Firefox → `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `extension/dist-firefox/manifest.json`.
   (A temporary add-on is gone after Firefox restarts. For restarts, use Firefox Developer Edition or Nightly with
   `xpinstall.signatures.required` off, or sign the build.)
3. Open photos.google.com, signed in, then Photo Cleaner's toolbar button.
4. After a rebuild, press **Reload** on the add-on in about:debugging, then reload the Google Photos tab.

Or, for the developer's own Firefox (its default profile, signed in, with the add-on's data): `npm run build:firefox`
then `npm run try:firefox`, from the main checkout or any worktree. It closes Firefox if it is open, starts it with that
checkout's build (through Mozilla's `web-ext run`, fetched by npx) and loads the build again after each rebuild. One
profile, one build at a time.

Its errors: **Inspect** on the add-on in about:debugging (the service worker's are the event page's console); the
engine tab's are in that tab's own console (F12).

## Found so far

First trial, 2026-12-19 to 23, Windows laptop with an NVIDIA GeForce RTX 5060 Laptop GPU, 17,493 photos, Firefox 162,
builds 0.6.20.4 and 0.6.20.5:
- The library read, the engine tab and a whole analysis work, the last 8,495 photos in one run of 1 h 11 min with no
  failed previews and no problems logged. The review tab's previews load in 0.3–0.5 s.
- **Speed: 2.0 photos a second at detail 70**, fingerprint ~496 ms. Detail 70, because the speed check ran on the
  built-in Intel card (0.9 photos a second at 140) before the AI asked for the fast one. Chrome on the same laptop does
  about 5.5 a second, so the two are not at the same detail as far as we know: Chrome's was 140 in `speed-log.md`.
- **Why: Firefox looks for finished work on the graphics card only every 100 ms.** A trivial result took 100 ms (Chrome:
  2.4 ms), a heavy one 201 ms (Chrome: 115 ms), and a photo needs several. Fixed in 0.6.20.6 (`ai/promptResults.ts`):
  an empty list of work handed in every ms or two while a result is awaited makes Firefox look at once. The same tests
  then took 8 ms and 118 ms, in a background tab too. With the AI model, in 0.6.20.7 at detail 70: 2.8 photos a second, fingerprint 349 ms (was 496).
- **At detail 140 (0.6.20.8): 1.4 photos a second, fingerprint 704 ms**, about four times slower than Chrome.
- **Why: Firefox runs three of the AI's programs 5 to 19 times slower.** Measured with the real model outside the
  extension, one 512 × 384 picture at a time, same laptop, Firefox 162 and Chrome 158 (2026-12-23), median of 12:

  | | Detail 140 | Detail 70 |
  |---|---|---|
  | Chrome | 175–177 ms | 91–100 ms |
  | Chrome without WebGPU subgroups (which Firefox lacks) | 177 ms | 89 ms |
  | Firefox | 677–709 ms | 341–346 ms |
  | Firefox, fixed loops written out (0.6.20.9) | 193 ms | 103 ms |

  So subgroups are not the cause. Both browsers get the same 1,329 pieces of work a photo with the same programs. All
  the difference is in `MatMulNBitsWideTile` (97 → 484 ms), `FlashAttention` (39 → 221 ms) and `MatMul`
  (1 → 24 ms): tight loops of a fixed length over small arrays. Probably the safety checks Firefox adds to loops stop
  the graphics driver from unrolling them. Writing those loops out as straight-line code before Firefox gets the
  programs gives the very same fingerprint, bit for bit. Firefox's build does so since 0.6.20.9 (`ai/fastLoops.ts`), for
  programs whose threads share an array; a loop it can't read is left as it is. After an update of the AI runtime,
  measure again: its programs may be written differently.
- That run was still at detail 70: "Erase the AI data, keep my choices" kept the old speed check. It forgets it since
  0.6.20.8, so the next analysis measures again.
- Trashing works: the user trashed photos from Firefox (2026-12-23).
- Still to check: the speed of 0.6.20.9 in a real scan, and on a built-in graphics card (Intel, AMD) or a Mac; and a scan carrying on after Firefox restarts (fixed in 0.6.20.5).

## What the trial must answer

Go through these in order; each one can end the trial.

1. **The page script.** The popup names the signed-in account; a scan reads the albums and the library to the end
   (`extension-manual-checks.md` §1–2).
2. **The engine tab.** It opens pinned, behind the current tab, and closes itself when the work is done. Closing it by
   hand pauses the scan with the message; Resume opens a new one and carries on. After a Firefox restart in the middle
   of a scan, the scan carries on.
3. **The AI.** The analysis starts on the graphics card: the problem log (Copy diagnostics) names the graphics
   card, not "no WebGPU". Write down photos per minute beside Chrome's on the same computer and library
   (`docs/speed-log.md`). Firefox slows timers in background tabs: if the engine tab is much slower while you look
   at another tab than while you look at it, that is the cause.
4. **Long runs.** A scan of thousands of photos while you use other tabs: the engine tab isn't unloaded, and memory
   stays steady.
5. **Trashing.** A handful of approved duplicates go to Google Photos' trash and are read back from there
   (`extension-manual-checks.md` §5b, start small).
6. Duplicates, Clutter and Search in the review tab, as in Chrome (§4, §5, §5a).

## What remains after a good trial

- **Releasing.** The package, the sources for Mozilla's reviewers and the listing are ready
  ([firefox-add-ons.md](firefox-add-ons.md)), and the release workflow sends each version to Mozilla once the
  first is submitted by hand. Still missing: "Add to Firefox" on the website once the listing is live.
- **A Firefox column in `extension-manual-checks.md`**. (CI starts the add-on in Firefox since 2026-12-30:
  [browser-startup-test.md](browser-startup-test.md). Nothing automatic scans or trashes in it.)
- **Usage statistics** (above).
- Firefox for Android: out of scope (no WebGPU there, and Google Photos' site sends phones to its app). The manifest
  has no `gecko_android`, but that alone doesn't stop Firefox for Android from installing the add-on, so there the
  popup and the review tab only say that Photo Cleaner needs a computer (`shared/phone.ts`).
