# Publishing to Firefox Add-ons (addons.mozilla.org)

Everything Mozilla's forms ask for, ready to paste, and the steps for each release. Written 2026-12-23, for the first
submission. The Chrome Web Store listing ([chrome-web-store.md](chrome-web-store.md)) is the source for most of it;
what differs in the extension itself is in [firefox.md](firefox.md).

Developer Hub: https://addons.mozilla.org/developers/

## Before the first submission

- [ ] A whole scan with the AI in Firefox with a current build, and one that carries on after Firefox restarts
      ("Still to check" in [firefox.md](firefox.md)).
- [ ] A test Google account for Mozilla's reviewers. Their policy asks for test credentials when an add-on needs an
      account. Use an account with nothing private in it and a few dozen ordinary photos, some near-identical. Type its
      sign-in into the review notes only, never into this repository. Google may ask a new device for a code: turn
      2-step verification off for that account.
- [ ] A Mozilla account for the Developer Hub. Its display name is shown to users as the author.

## Each release

Actions → **Submit to Chrome Web Store, Edge and Firefox**, as for the other stores. Nothing to build or upload by
hand: Build and Package makes the two Firefox ZIPs and attaches them to the GitHub Release, and the `submit-firefox`
job sends them to Mozilla.

- `photo-cleaner-firefox-x.y.z.zip`: the add-on.
- `photo-cleaner-firefox-x.y.z-source.zip`: the sources, with build steps for the reviewers. The add-on is built from
  an unpacked copy of it with the reviewers' own commands, so theirs matches.

`npm run package:firefox -- --trial` makes them on the laptop, to check the packaging; never upload those.

## First submission

By hand, once, as the listing is written then:

1. Run the release workflow. Without a listing, its Firefox job only warns.
2. Download the two `photo-cleaner-firefox` ZIPs from the
   [latest release](https://github.com/gaborbiro/google-photos-cleaner/releases/latest).
3. Developer Hub → **Submit a New Add-on** → **On this site**. Upload the add-on ZIP. Expect no errors and about a
   dozen warnings; the source ZIP's README explains each kind. Platforms: **Firefox** only, not Firefox for Android
   (on a phone the add-on only says that it needs a computer).
4. "Do you need to submit source code?" → **Yes** → the source ZIP.
5. Fill in the listing below, with the notes for the reviewers, and submit.

## Submitting from GitHub

The `submit-firefox` job of `.github/workflows/submit-to-chrome-web-store.yml` runs beside the Chrome and Edge jobs,
once `check-firefox` (Mozilla's checks, sending nothing) and the other stores' checks passed
([When a release fails](chrome-web-store.md#when-a-release-fails)), unless "Also send it to Firefox Add-ons" is unticked (`extension/scripts/firefoxAddOns.mjs`, with
[Mozilla's API](https://mozilla.github.io/addons-server/topics/api/addons.html) v5). It uploads the add-on, waits for
Mozilla's checks, sends it with its sources, copies the last version's notes for the reviewers (so the test account
stays at Mozilla and is in no GitHub setting), and tags the commit `firefox-v<version>`. A rerun sends nothing twice.
Mozilla publishes it once signed; the API can't hold it back. It changes nothing else on the listing.

Until it is set up, or while there is no listing, the job warns "Not sent to Firefox" and does nothing else.

One-time setup:

1. Developer Hub → [Manage API Keys](https://addons.mozilla.org/developers/addon/api/key/) → generate credentials.
2. GitHub → Settings → Secrets and variables → Actions → **Secrets**:

   | Name | Value |
   |---|---|
   | `FIREFOX_API_KEY` | JWT issuer (`user:…`) |
   | `FIREFOX_API_SECRET` | JWT secret |

3. Optional: Settings → Environments → `firefox-add-ons` (the first run creates it) → Required reviewers.

## Listing

**Name** (from the manifest): Photo Cleaner

**Add-on URL:** `photo-cleaner-google-photos` (any free one works: the app's rating link uses the add-on's id)

**Summary** (max 250 characters):

> Free, no limits: find duplicates and clutter in Google Photos and move them to the trash. Private on-device AI: your photos never leave your computer.

**Description:**

> Photo Cleaner finds duplicates and clutter in large Google Photos libraries, and moves the photos you approve to Google Photos’ trash.
>
> **Free, with no limits**
>
> * No daily limits, no cap on how many photos you trash, no account and no subscription.
> * Finding and trashing duplicates and searching your library will always be free.
> * If paid extras come later, they’ll be optional additions. Nothing you can do today will be taken away.
>
> **Private by design**
>
> * The AI runs on your own computer. Photo Cleaner never uploads your photos to an AI service.
> * It looks for faces only to tell photos of people from other photos. It never recognises who anyone is.
> * No Photo Cleaner account, no collection server and no usage statistics. Your library data and analysis stay in your browser, and uninstalling removes them.
>
> **Duplicates**
>
> * Groups near-identical shots taken moments apart (bursts, retakes and edits) and suggests the best one to keep, by sharpness and quality.
> * Go through one group at a time with the keyboard, and undo any choice.
>
> **Clutter**
>
> * Sorts your library into kinds of photos that are rarely worth keeping: receipts, screenshots, parking signs, barcodes, accidental shots and more.
> * Each category shows its best matches first and its least sure ones last, so you can check the edge before you trash. Select a photo you want to keep and press K, and it is never offered for the trash again.
> * Nothing is picked for you. Mark the photos to go, or a whole category at once, and press D to trash them. Each batch can be restored while Google Photos keeps it in the trash.
>
> **Search and sweep**
>
> * Describe what you want gone (“screenshots”, “receipts”, “blurry photos of the floor”) and Photo Cleaner finds matching photos across your analysed library.
> * Refine with “more like these” and “less like these”, then trash them in one go.
>
> **Safe**
>
> * Favourites, archived photos and photos in albums are protected by default and never offered for the trash while their protection is enabled. Each protection can be switched off.
> * Every photo is checked again just before it is trashed.
> * Google Photos keeps trashed photos for 30 days unless you empty the trash sooner. Photo Cleaner can restore photos while they remain in the trash.
>
> **What you need**
>
> * Firefox 142 or later on Windows, or on a Mac with an Apple chip, with a graphics card supported by Firefox’s WebGPU.
> * Roughly 450 MB of free disk space to get started, including the AI model: about 320 MB, downloaded once from Hugging Face. Storage needs grow with your library.
> * While it works, Photo Cleaner keeps a small pinned tab open. Closing that tab pauses the work.
> * The first analysis of a big library can take an hour or more. Keep the computer from going to sleep meanwhile. You can start reviewing as results become available.
>
> Problems or ideas? Open an issue at https://github.com/gaborbiro/google-photos-cleaner/issues, or write to nomadworkz@gmail.com.
>
> Photo Cleaner works through your signed-in photos.google.com tab. It is not made by Google or Mozilla, or affiliated with either. Google Photos is a trademark of Google LLC.

| Field | Value |
|---|---|
| Experimental | No |
| Requires payment, non-free services or additional hardware | No |
| Category (Firefox) | Photos, Music & Videos |
| Support email | nomadworkz@gmail.com |
| Support website | https://github.com/gaborbiro/google-photos-cleaner/issues |
| Homepage | https://photocleaner.org/?utm_source=firefox |
| License | All Rights Reserved (the repository has no licence of its own; the bundled libraries' are in `THIRD_PARTY_NOTICES.txt`) |
| Icon | `docs/design/branding-v1/icon-128.png` |
| Screenshots | The Chrome ones, in the same order: `docs/screenshots/duplicates.png`, `clutter.png`, `clutter-category.png`, `search.png`, `free.png` |

## Privacy

The manifest declares **no data collected** (`data_collection_permissions: required: none`), and Firefox says so when
installing. That is so because Firefox's build has no usage statistics at all ([firefox.md](firefox.md), "Usage
statistics"). What it reads from Google Photos stays on the computer; trash and restore requests go to Google Photos
itself, from the user's own tab, as the add-on's purpose.

Tick **This add-on has a privacy policy** and paste:

> Photo Cleaner works entirely on your computer. It has no collection server, no advertising and, in Firefox, no usage statistics.
>
> It reads your Google Photos library through your own signed-in photos.google.com tab, and keeps what it works out (dates, sizes, album names, numbers describing each photo, where faces are but never whose) in Firefox’s private storage for the add-on. Photos and previews are not saved. Uninstalling removes this data.
>
> What leaves your computer: requests to Google Photos, made in your own tab, to read your library and to trash or restore the photos you approve; the one-time download of the AI model from Hugging Face; and a check of a small file on photocleaner.org (hosted by GitHub) before trashing or restoring, which lets us pause trashing if Google changes something. Hugging Face and GitHub see your IP address, as with any download; nothing about you or your photos is sent to them.
>
> The full policy: https://photocleaner.org/privacy.html. Questions: nomadworkz@gmail.com.

## Notes for reviewers

Fill in the test account in the form itself.

> TEST ACCOUNT (Google Photos): [email] / [password]
>
> HOW TO TEST. Photo Cleaner needs Firefox on Windows or an Apple Silicon Mac, with WebGPU. Sign in at photos.google.com, click the add-on's button and press "Scan library". Step 1 lists the library. Step 2 downloads the AI model (about 320 MB from Hugging Face) and analyses the photos on the graphics card. A pinned tab opens while it works, because Firefox stops a background page after about 30 seconds; it closes by itself. "Open in tab" ("Review my photos" once there are results) opens the review: Duplicates, Clutter and Search. Without WebGPU, step 1 still works and step 2 says why it can't start.
>
> Approved photos go to Google Photos' trash and can be restored from there for 30 days. In Clutter and Search, select photos, press Space to mark them, then D. Looking through the results changes nothing in the library.
>
> SOURCE CODE. The add-on is bundled with esbuild, and partly compiled from Kotlin. The source ZIP has everything, with exact build steps in README.md (Node.js 24, JDK 21); the README also explains the validator's warnings. It gives exactly the uploaded files.
>
> PERMISSIONS. photos.google.com: read the library, trash and restore what the user approves. scripting: add our script to Google Photos tabs already open when the add-on is installed. unlimitedStorage: keep the AI model and the analysis. idle: slow the analysis down while the user is at the computer. contextMenus: "Stats for nerds" on photos in our own review tab.
>
> REMOTE CODE. None. The AI model is weights only (data). The AI runtime is packed in the add-on (ort/). Transformers.js contains a fallback address on cdn.jsdelivr.net for it, which is never used: the runtime's path is set to our copy, and the content security policy allows scripts from the add-on only.
>
> DATA. None collected; no analytics in this build. Before trashing or restoring it reads https://photocleaner.org/status.json (a switch to pause trashing if Google changes something) and sends nothing with it.

## Expect

The add-on is usually published soon after the automatic checks, and a person may review it before or after that. A
rejection email names the policy. Fix only that in the next version: Mozilla asks not to mix in other changes.
