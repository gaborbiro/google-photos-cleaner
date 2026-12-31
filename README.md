# Photo Cleaner

**Find duplicates and clutter in Google Photos with AI that runs on your computer.**

A free extension for Chrome, Edge and Firefox, made for large photo libraries. Review similar shots, choose what to keep, or describe the photos you want to find. Photo Cleaner moves only the photos you approve to Google Photos' trash, and Undo restores them.

**Get it:** [Chrome](https://chromewebstore.google.com/detail/photo-cleaner-duplicates/aifhbfggponjmfgcmphpdpdmckkelbpj) · [Edge](https://microsoftedge.microsoft.com/addons/detail/photo-cleaner-duplicates/mmjdaclllkngnjddlhegghoodmchmnnp) · [Firefox](https://addons.mozilla.org/firefox/addon/photo-cleaner@photocleaner.org/)

[Website](https://photocleaner.org/) · [Privacy policy](https://photocleaner.org/privacy.html) · [Project roadmap](docs/roadmap.md) · [Report an issue](https://github.com/gaborbiro/google-photos-cleaner/issues)

[![Build and Package](https://github.com/gaborbiro/google-photos-cleaner/actions/workflows/build-and-package.yml/badge.svg)](https://github.com/gaborbiro/google-photos-cleaner/actions/workflows/build-and-package.yml)

## See it in action

The [website](https://photocleaner.org/) tells the story in one scroll: a full library, then duplicates and clutter cleared until there is room again. The screenshots below show the real extension.

### Review duplicates

Compare similar photos side by side, see why a keeper is recommended, and work through groups with keyboard shortcuts.

![Duplicate review showing a recommended keeper, similarity scores and reasons for suggesting other shots for the trash](docs/screenshots/duplicates.png)

### Clear clutter by category

Photo Cleaner sorts your library into kinds of photos that are rarely worth keeping, such as receipts, screenshots and meter readings. Each category shows its surest matches first and its least sure ones last, so you can check them before trashing it in one go.

![The Clutter tab listing categories such as Products and My stuff, with Memes and forwarded images open to show its surest and least sure photos](docs/screenshots/clutter.png)

![A category's review page: its photos in a grid, with buttons to trash photos or keep them](docs/screenshots/clutter-category.png)

### Search in your own words

Search for descriptions such as "receipts", then refine the results with **More like selected** and **Less like selected**.

![Natural-language search for receipts, with ranked results, some marked for the trash, and controls for refining the search](docs/screenshots/search.png)

## What it does

- **Find near-duplicates:** group bursts, retakes and similar shots, with recommendations based on resolution and quality.
- **Clear clutter by category:** receipts, screenshots, meter readings, accidental shots and more, each reviewed from its least sure edge and restorable as a batch.
- **Search and sweep:** find unwanted photos by description, refine the matches, mark the ones to go with Space and trash them together.
- **Protect important photos:** favourites, photos in albums and archived photos are protected by default; each protection can be changed. Photos whose status is uncertain are never offered.
- **Keep scans running in the background:** the toolbar popup and review tab share saved progress.
- **Keep analysis local:** AI runs on the graphics card through WebGPU, with library data stored in the browser.

## Stats for nerds

In the review tab, right-click a photo and choose **Stats for nerds** to see what the AI stored for it:

- the model, the number of dimensions and when the photo was analysed
- the size of the preview that was analysed
- its quality numbers: sharpness, brightness, and the share of very dark and very bright pixels
- the full fingerprint (the embedding vector), ready to select and copy

It reads only what is already saved on this computer, and nothing is sent anywhere. It works on photos in Duplicates, Clutter and Search, their large view, and Search's "More like" and "Less like" examples. A photo without a saved fingerprint says so. Close it with ×, Esc or a click outside.

## Engineering highlights

- **Kotlin Multiplatform rules:** protection, duplicate grouping, keeper choice and the review queue are tested in Kotlin and compiled to JavaScript for the extension.
- **TypeScript and React:** separate models provide the screens' text, counts and states; the UI presents those results.
- **Persistent background work:** a hidden background page (in Firefox, a pinned tab) handles scanning and AI analysis, with IndexedDB retaining state when the UI closes.
- **Checks before every write:** current protection choices and a fresh scan are checked again before photos are trashed. Trash and restore operations are isolated in the Google Photos page script.
- **Automated checks:** CI builds the shared Kotlin rules, runs their tests, then checks types, runs extension tests, builds the extension and opens the packaged builds in the real Chrome, Edge and Firefox.

## Project status and requirements

Actively developed; see the [roadmap](docs/roadmap.md) for progress and planned work. The current product is the browser extension; the earlier desktop prototype remains in Git history.

Running it requires Chrome, Edge or Firefox (142 or later) on a computer, a graphics card the browser's WebGPU supports, and a signed-in Google Photos tab. Firefox has WebGPU only on Windows and Apple Silicon Macs so far. The AI model is downloaded on first use; a large library's initial analysis can take time, and review can start while analysis continues.

## Build and test

Use **JDK 22** and **Node 24**. The [agent and contributor guide](AGENTS.md) covers the environment and project conventions.

```sh
cd extension
npm ci
npm run full
```

`npm run full` builds the shared Kotlin rules, runs their tests, then runs the extension's typecheck, tests and Chrome build. CI runs the same command, then the [start-up test](docs/browser-startup-test.md) in each browser.

A push to master is checked but releases nothing by itself. A release is a workflow the developer starts by hand,
**Submit to Chrome Web Store, Edge and Firefox**: it sets the next version, publishes the ZIPs in
[GitHub Releases](https://github.com/gaborbiro/google-photos-cleaner/releases) and sends them to the three stores
([versioning](docs/github-releases.md#versioning-and-retries), [steps](docs/chrome-web-store.md#submitting-from-github)).
It refuses a commit that hasn't passed the [test account check](docs/test-account-gate.md), unless told to skip it with a reason.

## Run the browser extension

1. From `extension/`, run `npm run kotlin && npm run build`.
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `extension/dist-app`.
3. Open photos.google.com, signed in, and start a scan from the toolbar popup.

For Firefox, run `npm run kotlin && npm run build:firefox` and load `extension/dist-firefox/manifest.json` from `about:debugging` ([details](docs/firefox.md)).

Before a release, or after changing browser integrations, go through the [manual checks](docs/extension-manual-checks.md).

## Explore the code

| Area | Where to start |
|---|---|
| Browser extension, screens and background engine | [extension/src/app/](extension/src/app/) |
| Google Photos page operations and relay | [extension/src/page/](extension/src/page/), [extension/src/content/relay.ts](extension/src/content/relay.ts) |
| Shared protection and duplicate rules | [features/shared/protection/](features/shared/protection/), [features/shared/duplicates/](features/shared/duplicates/) |
| Domain models | [repositories/](repositories/) |
| Extension tests | [extension/test/](extension/test/) |
| Checks against a real test Google Photos account | [tools/test-account/](tools/test-account/) |
| Website and release dashboard | [site/](site/) |
| Decisions, findings and roadmap | [docs/](docs/) |

## Security and privacy

- AI analysis runs locally; photo previews are not sent to an AI service.
- Google session tokens stay inside the photos.google.com page; the extension never sees cookies or tokens.
- Only numbers about photos are stored, such as fingerprints, quality and dates, never images, and only in the browser. **Erase Photo Cleaner's data** removes what it stored.
- Logs never contain tokens, photo keys, album titles or URLs.
- Optional usage statistics go directly to Google Analytics only after you agree. They describe
  feature progress and fixed error categories, never photos, searches, albums or your Google account.
  Reporting can be turned off in the popup or the review tab's Settings. The Firefox version has no usage statistics, and developer builds send nothing;
  release configuration and reporting checks are in [usage events setup](docs/usage-events-setup.md).

Read the [privacy policy](https://photocleaner.org/privacy.html) for details. Contributors and coding agents should read [AGENTS.md](AGENTS.md) before making changes.

