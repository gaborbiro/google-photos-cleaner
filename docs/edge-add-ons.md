# Publishing to Microsoft Edge Add-ons

Everything Partner Center asks for, ready to paste. Written 2026-12-18, for 0.6.19. The Chrome Web Store
listing ([chrome-web-store.md](chrome-web-store.md)) is the source for most of it; this page says what differs.

Dashboard: https://partner.microsoft.com/dashboard/microsoftedge/overview

## First time only

1. Register as an Edge extension developer in Partner Center (free; an individual account is enough).
   Use the same Microsoft account you will keep: it owns the listing. The publisher name you choose is shown
   to users.
2. **Create new extension**, then upload the package (below). The store gives the extension its IDs now.

Done on 2026-12-18 with nomadworkz@gmail.com (publisher name Nomadworkz), first package 0.6.20:

| | |
|---|---|
| CRX ID (what `chrome.runtime.id` is in Edge) | `mmjdaclllkngnjddlhegghoodmchmnnp` |
| Store ID | `0RDCKB8BKR3C` |
| Partner Center product ID | `12882ba9-769e-46bf-b16d-ba3b92368beb` |
| Store page | Shown on the extension overview once published |

## Package

Upload the ZIP of the latest GitHub release, unchanged:
https://github.com/gaborbiro/google-photos-cleaner/releases/latest (`photo-cleaner-<version>.zip`).

It is the same ZIP the Chrome Web Store gets: the manifest has no `key`, so Edge gives it an ID of its own,
and no developer pages. Edge runs Chrome extensions as they are: everything Photo Cleaner uses (offscreen
documents, WebGPU) works in Edge, which `npm run try` already uses.

Each later release goes to Edge with the Chrome one: **Submit to Chrome Web Store, Edge and Firefox** (Actions) sends the same
ZIP to both (see [Submitting from GitHub](#submitting-from-github)). It sends only the package: the listing below is
still typed in Partner Center by hand. By hand instead: Partner Center → the extension → **Update** → upload that
release's ZIP → Publish.

## Submitting from GitHub

The `submit-edge` job of `.github/workflows/submit-to-chrome-web-store.yml` runs beside the Chrome job, once
`check-edge` and the other stores' checks passed
([When a release fails](chrome-web-store.md#when-a-release-fails)), unless "Also send it to Microsoft Edge Add-ons" is unticked. It uses the
[Edge Add-ons API](https://learn.microsoft.com/microsoft-edge/extensions/update/api/using-addons-api) v1.1
(`extension/scripts/edgeAddOns.mjs`): uploads the ZIP to the draft submission, then publishes the draft, which
sends it for certification. Microsoft publishes it once certified; unlike Chrome, the API can't hold it for you.
Then it tags the commit `edge-v<version>`. A rerun finds that tag and sends nothing again. If another version is
still in certification, Edge refuses (`InProgressSubmission`): wait, then **Re-run failed jobs**.

Until it is set up, the job warns "Not sent to Edge" and does nothing else; the Chrome submission is unaffected.

One-time setup:

1. Partner Center → Microsoft Edge → **Publish API** → **Enable** the new experience (if offered) → **Create API
   credentials**. Write down the **Client ID** and the **API key**.
2. GitHub → Settings → Secrets and variables → Actions:

   | Kind | Name | Value |
   |---|---|---|
   | Variable | `EDGE_PRODUCT_ID` | `12882ba9-769e-46bf-b16d-ba3b92368beb` (the Partner Center product ID above) |
   | Variable | `EDGE_CLIENT_ID` | The Client ID |
   | Secret | `EDGE_API_KEY` | The API key |

3. Optional: Settings → Environments → `edge-add-ons` (the first run creates it) → Required reviewers.

**The API key expires.** Partner Center shows its expiry date. Put it in your calendar: once it has expired, the
job fails with HTTP 401 and says so. Create a new key on the same page and replace the `EDGE_API_KEY` secret.

## Availability

Visibility: **Public**. Markets: **all**.

## Properties

| Field | Value |
|---|---|
| Category | Productivity |
| Privacy policy required? | Yes: https://photocleaner.org/privacy.html |
| Website URL | https://photocleaner.org/?utm_source=edge |
| Support contact | https://github.com/gaborbiro/google-photos-cleaner/issues |
| Mature content | No |

The privacy policy names the Chrome Web Store User Data Policy; that does no harm on Edge, and everything
else in it holds there too.

## Store listing (English)

The name comes from the package's manifest: **Photo Cleaner: Duplicates & Clutter in Google Photos**.

**Short description** (if asked; the manifest's, max 250 characters):
Free, no limits: trash duplicates and clutter in Google Photos. Private on-device AI: your photos never leave your computer.

**Description:** the Chrome description ([chrome-web-store.md](chrome-web-store.md), "Store listing tab"),
with only "What you need" changed, as Edge users read it:

> What you need
> • Microsoft Edge (or Chrome) on a Windows or Mac desktop or laptop, with a graphics card that supports WebGPU.
> • Allow roughly 450 MB of free disk space to get started, including the AI model—about 320 MB, downloaded from Hugging Face and kept for reuse. Storage needs grow with your library.
> • The first analysis takes a while for a big library. As a rough guide, 17,000 photos can take about an hour on a good graphics card; speed varies by computer. It runs in the background, and you can start reviewing as results become available.

**Search terms** (up to 7, 30 characters each, 21 words in all):
`google photos`, `duplicate photos`, `duplicate photo finder`, `photo cleaner`, `google storage full`,
`delete screenshots`, `free up storage`

**Graphics:**

| Field | File |
|---|---|
| Extension logo (300×300) | `docs/design/branding-v1/edge-logo-300.png` (the store icon, scaled from `icon-512.png`) |
| Small promotional tile (440×280) | `docs/design/branding-v1/store-thumbnail-440x280.png` |
| Screenshots (1280×800, up to 6) | The Chrome ones, in the same order: `docs/screenshots/duplicates.png`, `clutter.png`, `clutter-category.png`, `search.png`, `free.png` |
| Large promotional tile (1400×560) | Optional; only used if Edge features the extension |
| YouTube video URL | https://www.youtube.com/watch?v=htvzFGp9ICo (the launch video) |

## Notes for certification

Paste the Chrome store's reviewer note ([chrome-web-store.md](chrome-web-store.md), "Note for the reviewers"),
and add:

> The extension works in Microsoft Edge as it is: open photos.google.com in Edge, then the extension's icon.
> The model download and the analysis need WebGPU, which Edge has on Windows and Mac.

## Known gaps

- **The rating request points to the Chrome Web Store** (`STORE_REVIEWS_URL` in
  `extension/src/app/shared/feedback.ts`, used by the rating card and Settings). Edge users would be sent to
  rate the Chrome listing. Fix: choose the reviews page by `chrome.runtime.id` (the CRX ID above), once the
  Edge store page's address is known.
- The app says "Chrome" in a few places. Edge users will understand it.

## Expect

Certification takes up to 7 business days. A rejection email names the reason; fix it and submit again.
