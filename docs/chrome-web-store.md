# Publishing to the Chrome Web Store

Everything the store's forms ask for, ready to paste, and the steps for each release.
Dashboard: https://chrome.google.com/webstore/devconsole

## Each release

1. Push or merge what you want to release to master.
2. Check it in Chrome (`docs/extension-manual-checks.md`): a local build of master is enough, since
   it has the same code.
3. Submit it: Actions → **Submit to Chrome Web Store** → Run workflow (on master). Choose "the next
   patch version" (the usual: fixes and small improvements) or "the next minor version" (something
   new users would notice, such as a new tab). There's no number to type: it works out the version
   (`0.6.14.23` → `0.6.15` or `0.7.0`), commits it to master, builds and checks that commit,
   publishes its GitHub Release and submits that ZIP (see [Submitting from GitHub](#submitting-from-github)).
   Afterwards pull master: your next local build is `0.6.15.1`.
4. The package excludes the manifest's `key` (the store assigns its own ID) and developer pages
   (`dev-*`). There is no laptop release-build step. To upload by hand instead: Dashboard → the item
   → Package → Upload new package → Submit for review, with the ZIP from
   [Releases](https://github.com/gaborbiro/google-photos-cleaner/releases).

The store's extension ID differs from the unpacked one (pinned by `key`). If something ever needs
the two to match, replace `key` with the public key from the dashboard (Package → View public key).

## First time only

- Developer account: register at the dashboard with the Google account that will own the listing,
  pay the one-off US$5 fee, and verify the contact email. Consider a separate account rather than
  your personal one: it is shown to users as the publisher.
- GitHub Pages for the privacy policy: repository Settings → Pages → Source: **GitHub Actions**.
  Then the `Publish website` workflow publishes `site/` on each push to master:
  https://photocleaner.org/privacy.html

## Submitting from GitHub

The `Submit to Chrome Web Store` workflow (`.github/workflows/submit-to-chrome-web-store.yml`) only runs when
started by hand, on master. Its jobs:

1. **prepare** reads the version in master's `extension/static-app/manifest.json`. A local build
   version (four parts, `0.6.14.23`) becomes the next patch or minor release version, above every
   published release; the job commits just that change ("Release 0.6.15") to master with the
   workflow's own token, which starts no other workflow. A three-part version is used as it is: a
   release whose run failed part way, or a version set by hand (such as `1.0.0`). If someone pushes
   to master meanwhile, the push is refused and nothing happens: run it again.
2. **build** runs Build and Package on that commit (the same checks and packaging as every master
   push) and publishes its GitHub Release, unless that version's release is published already.
3. **check-chrome**, **check-edge** and **check-firefox** upload the release to each store and let the store check it,
   submitting nothing. If one fails, nothing is sent to any store.
4. **submit-chrome** (beside **submit-edge** and **submit-firefox**) downloads that release's ZIP and uploads it with the
[Chrome Web Store API](https://developer.chrome.com/docs/webstore/using-api) (V2) and submits it for
review. It changes nothing else on the listing. It refuses, before
uploading, while another version is still in review or approved but not yet published, and when
the version is not newer than the published one. Running it again for a version already in review
does nothing. "Wait for me to publish it in the dashboard" asks the store to hold the version
after approval until you press Publish.

After a successful submission it tags the release's commit `store-v<version>`, next to the
`v<version>` tag every build gets. The tag means "sent to the store": Google approves later, and a
rejected version keeps its tag.

### When a release fails

| What went wrong | What to do |
|---|---|
| Something passing: a store was down, or is still reviewing an earlier version | **Re-run failed jobs** on that run. It uses that run's code, keeps its version and skips what was sent already |
| The release scripts or the workflow | Merge the fix to master, then start a new run with **the last release again, to the stores it has not reached**. It makes no new version, and the release's own test account check still counts: it sends the published release, with master's scripts, wherever its tag is missing |
| The extension itself (a store refused the package) | Fix it and release the next version. The failed number stays unused in the stores, which is fine |

If a store took the version but its tag failed, don't run the job again: add the tag from your computer with the two
commands in the error. That is to be expected after "the last release again" when the workflow itself was fixed, as GitHub
doesn't let a workflow tag a commit whose workflow files differ from master's.

The checks can't find everything beforehand: Edge says only when it is sent a version that it is still certifying another,
which can take days. So that fails **submit-edge** alone and holds up no other store.

```
git tag -l 'store-*'                     # every version sent to the store
git describe --tags --match 'store-*'    # the last one before this commit
git log store-v0.4.80..master            # what changed since
```

It signs in to Google without a stored key: GitHub proves to Google that the job runs from this
repository's master branch (Workload Identity Federation), and gets a short-lived token for a
service account that the store lets manage the listing.

One-time setup (done on 2026-10-29, in Google Cloud project `photo-cleaner-cws-13383`). Step 2 needs
the Google account that owns the listing (it needs 2-step verification); the Cloud project can be on
any of your accounts.

1. In a Google Cloud project (any; a new one is fine), run in Cloud Shell, with your project ID.
   In a project created a minute ago, the pool command can fail with PERMISSION_DENIED while the new
   project's rights settle: wait a minute and run it again.

   ```
   PROJECT=your-project-id
   REPO=gaborbiro/google-photos-cleaner
   gcloud services enable chromewebstore.googleapis.com iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com cloudresourcemanager.googleapis.com --project=$PROJECT
   gcloud iam service-accounts create photo-cleaner-publisher --project=$PROJECT
   gcloud iam workload-identity-pools create github --location=global --project=$PROJECT
   gcloud iam workload-identity-pools providers create-oidc photo-cleaner --project=$PROJECT \
     --location=global --workload-identity-pool=github \
     --issuer-uri=https://token.actions.githubusercontent.com \
     --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
     --attribute-condition="assertion.repository=='$REPO' && assertion.ref=='refs/heads/master'"
   NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
   gcloud iam service-accounts add-iam-policy-binding photo-cleaner-publisher@$PROJECT.iam.gserviceaccount.com \
     --project=$PROJECT --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/$REPO"
   echo "projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/photo-cleaner"
   ```

2. Developer Dashboard → Publisher → **Settings**: add
   `photo-cleaner-publisher@<project>.iam.gserviceaccount.com` as the service account (the store
   allows one).
3. GitHub → Settings → Secrets and variables → Actions → **Variables** (none of these is secret):

   | Name | Value |
   |---|---|
   | `CWS_WORKLOAD_IDENTITY_PROVIDER` | The `projects/…/providers/photo-cleaner` line printed above |
   | `CWS_SERVICE_ACCOUNT` | `photo-cleaner-publisher@<project>.iam.gserviceaccount.com` |
   | `CWS_PUBLISHER_ID` | Developer Dashboard → Publisher → Settings (also in the dashboard's address: `…/devconsole/<publisher ID>`) |
   | `CWS_EXTENSION_ID` | The store's ID of the item (32 letters a–p, in its dashboard and store URL) |

4. Optional: Settings → Environments → `chrome-web-store` (the first run creates it) → Required
   reviewers, so each run waits for a click of approval.

If you change the listing's visibility in the dashboard, publish once by hand there before the
workflow works again (a store rule).

## Store listing tab

The name and summary come from the uploaded package's manifest (`name`, `description`): the dashboard
shows them but can't change them, and they update when a package is approved. Everything else on this
tab (description, screenshots, fields) is typed in the dashboard by hand; the submit workflow never
changes it.

**Name** (from the manifest, max 75 characters): Photo Cleaner: Duplicates & Clutter in Google Photos

**Summary** (from the manifest, max 132 characters):
Free, no limits: trash duplicates and clutter in Google Photos. Private on-device AI: your photos never leave your computer.

**Description** (rewritten 2026-12-06 for the Clutter tab, keys updated 2026-12-07, "Free" moved to the top
2026-12-13; paste it in with the next submission):

> Photo Cleaner finds duplicates and clutter in large Google Photos libraries, and moves the photos you approve to Google Photos’ trash.
>
> Free, with no limits
> • No daily limits, no cap on how many photos you trash, no account and no subscription.
> • Finding and trashing duplicates and searching your library will always be free.
> • If paid extras come later, they’ll be optional additions. Nothing you can do today will be taken away.
>
> Private by design
> • The AI runs on your own computer. Photo Cleaner never uploads your photos to an AI service.
> • It looks for faces only to tell photos of people from other photos. It never recognises who anyone is.
> • No Photo Cleaner account or collection server. Your library data and analysis stay in your browser, and uninstalling removes that local data.
> • Optional usage statistics (opt-in) are sent directly to Google Analytics only if you agree. They help us understand which features people use and where they get stuck. They never include your photos, search words, album names or Google account details.
> • You can turn reporting off at any time. Uninstalling does not remove statistics already sent to Google Analytics.
>
> Duplicates
> • Groups near-identical shots taken moments apart—bursts, retakes and edits—and suggests the best one to keep, by sharpness and quality.
> • Go through one group at a time with the keyboard, and undo any choice.
>
> Clutter
> • Sorts your library into kinds of photos that are rarely worth keeping: receipts, screenshots, parking signs, barcodes, accidental shots and more. It also shows what else you have a lot of.
> • Each category shows its best matches first and its least sure ones last, so you can check the edge before you trash. Select a photo you want to keep and press K, and it is never offered for the trash again, in any tab.
> • Nothing is picked for you. Mark the photos to go with Space, or a whole category at once (A, then Space), and press D to trash them. Each batch can be restored from the Clutter tab while Google Photos keeps it in the trash.
>
> Search and sweep
> • Describe what you want gone (“screenshots”, “receipts”, “blurry photos of the floor”) and Photo Cleaner finds matching photos across your analysed library.
> • Refine with “more like these” and “less like these”, then mark photos with Space and press D to trash them in one go.
>
> Safe
> • Favourites, archived photos and photos in albums are protected by default and never offered for the trash while their protection is enabled. Each protection can be switched off.
> • Every photo is checked again just before it is trashed.
> • Google Photos keeps trashed photos for 30 days unless you empty the trash sooner. Photo Cleaner can restore photos while they remain in the trash.
>
> What you need
> • Chrome on a Windows or Mac desktop or laptop, with a graphics card supported by Chrome’s WebGPU.
> • Allow roughly 450 MB of free disk space to get started, including the AI model—about 320 MB, downloaded from Hugging Face and kept for reuse. Storage needs grow with your library.
> • The first analysis takes a while for a big library. As a rough guide, 17,000 photos can take about an hour on a good graphics card; speed varies by computer. It runs in the background, and you can start reviewing as results become available.
>
> Problems or ideas? Open an issue at https://github.com/gaborbiro/google-photos-cleaner/issues, or write to nomadworkz@gmail.com.
>
> Photo Cleaner works through your signed-in photos.google.com tab. It is not made by Google or affiliated with Google. Google Photos is a trademark of Google LLC.

**Category:** Productivity → Tools (there is no Photos category).

**Language:** English.

**Graphics** (in `docs/design/branding-v1/`):

| Field | File | Notes |
|---|---|---|
| Store icon, 128×128 | `icon-128.png` | |
| Small promo tile, 440×280 | `store-thumbnail-440x280.png` | |
| Screenshots, 1280×800 (1 to 5) | `docs/screenshots/`: `duplicates.png`, `clutter.png`, `clutter-category.png`, `search.png` (retaken 2026-12-08; also shown in the README), then `free.png` (2026-12-13: "Free. No limits." beside the duplicates screenshot, made from `docs/design/free-v1/store-free.html`; `render.ps1` there renders it again) | Taken in a 2000-pixel-wide window, the sides' empty margins trimmed to 16:10, then scaled. The account's email is replaced with the contact address nomadworkz@gmail.com. Duplicates: a sunset group. Clutter: the list with "Memes and forwarded images" open (a temporary local build put it first; normally the largest category is). Clutter category: the Memes page, Best order. Search: "receipts", 15 marked. Chats, a QR code, a card receipt and parcel labels are blurred. Still to take: the side panel beside Google Photos. Screenshots go public: no people, no place names, no private details |
| Marquee, 1400×560 | (optional) | Only used if the store features the extension |

**Additional fields:** Homepage URL: https://github.com/gaborbiro/google-photos-cleaner ·
Support URL: https://github.com/gaborbiro/google-photos-cleaner/issues

## Privacy practices tab

**Single purpose:**
Find duplicate and unwanted photos in the user's Google Photos library and move the ones the user approves to Google Photos' trash.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `unlimitedStorage` | Keeps the AI model's files (about 320 MB) and the per-photo analysis (tens of MB for libraries with tens of thousands of photos) on the computer, so they are not evicted and downloaded or analysed again. |
| `offscreen` | Runs the library scan and the AI analysis in a hidden extension page, so a scan of a large library (often over an hour) keeps going when the user closes the popup or the review tab. |
| `scripting` | After installing or updating, adds Photo Cleaner's script to photos.google.com tabs that were already open, so the user does not have to reload them. |
| `idle` | Slows the analysis down while the user is using the computer and runs at full speed when they are away, so the AI does not make the computer sluggish. |
| `power` | Keeps the computer from going to sleep by itself while a scan, the AI analysis or trashing the user started is running (a large library can take hours), and lets it sleep again as soon as that ends or is paused. The screen may still turn off. On battery it applies only if the user chose Full speed. |
| `contextMenus` | Adds one item, "Stats for nerds", to the right-click menu of photos in Photo Cleaner's own review tab, which shows the numbers the AI worked out for that photo. It appears on no other page. |
| Host: `https://photos.google.com/*` | Photo Cleaner works inside the user's signed-in Google Photos tab: it reads the photo list, favourites, archive and albums there, and trashes or restores the photos the user approves. |

The AI model is downloaded from Hugging Face without a host permission: Hugging Face lets any page
fetch model files (CORS), so the extension needs no access to its sites. The same holds for the pause
switch, `status.json` on Photo Cleaner's website (GitHub Pages answers with `Access-Control-Allow-Origin: *`,
checked 2026-12-10; [pause-switch.md](pause-switch.md)).

**Remote code:** No, I am not using remote code. (The AI runtime, ONNX Runtime Web, is packed into the
extension under `ort/`; the model download is weights, which are data.)

**Data usage**, what to tick:
- **Website content** (the photo list and previews read from photos.google.com, and what the AI works
  out from the previews, including where faces are). It is used only on the computer and never sent to us.
- **User activity**: the optional usage statistics (which screens were opened, how scans and reviews
  went, whether photos were approved for the trash, which of Photo Cleaner's own clutter categories was
  reviewed and what was done there), sent directly to Google Analytics only after consent. No photo,
  account or search contents are sent. Since 0.6.16.2 this includes where Google Photos changed or
  refused something, in fixed codes (`google_problem`): still User activity, nothing new to tick.

The pause switch's check of the website sends no user data (no identifier, cookie or account detail; GitHub
sees the IP address, as the policy says), so it adds no Data usage box either (checked 2026-12-10).

Face detection finds where faces are (a box and five points), never who they are, so it is not
biometric identification; there is no dashboard box for it beyond Website content. The privacy policy
describes it.

The random installation identifier has no category of its own in the dashboard (checked 2026-11-13):
it only groups the User activity events, is not personal information, and is described in the
privacy policy. Tick the three certifications (no selling or transferring data, no unrelated uses,
no creditworthiness or lending).

Updated in the live dashboard on 2026-11-13, with the 0.5.12 submission (listing and privacy policy
already mention the optional usage statistics). Google Analytics must keep event/user retention at
two months, reset on new activity off, and Google signals and advertising off, as the policy
promises; see [usage reporting setup](usage-events-setup.md).

To do in the dashboard with the first submission that has the Clutter tab (written 2026-12-06): the new
description, the User activity wording above, the `contextMenus` justification if it is missing, and
the reviewer note. The privacy policy (faces, the Clutter event) is updated on the site.

**Privacy policy URL:** https://photocleaner.org/privacy.html

## Distribution tab

Visibility: Public. Regions: all. Free of charge (the store no longer handles payments; see "Pricing"
in the roadmap).

## Note for the reviewers (Package → test instructions)

> Photo Cleaner needs a Google account with some photos in Google Photos. Open photos.google.com, then
> click the extension's icon and press "Scan library". Stage 1 lists the library;
> stage 2 downloads the AI model (about 320 MB from Hugging Face) and analyses the photos on the
> graphics card (WebGPU). "Open in tab" ("Review my photos" once the scan has something to show) opens the review tab: Duplicates, Clutter (photos sorted into
> categories) and Search.
>
> Approved photos go to Google Photos' trash, where they stay for 30 days. In Clutter and Search, select
> photos, press Space to mark them, then D. Undo (Z) in Duplicates and Search brings them back; in
> Clutter, each trashed batch has its own Restore, behind the history icon at the top right ("Recently
> trashed").
> Looking through the groups, the categories and the search results changes nothing in the library.
>
> The bundled Transformers.js library contains a fallback address on cdn.jsdelivr.net for ONNX Runtime.
> It is never used: the extension sets the runtime's path to its own packed copy (`ort/`), and its
> content security policy only allows scripts from the extension itself.

## Expect

Host permissions on photos.google.com plus "Website content" usually mean an in-depth review: days
rather than hours, sometimes a couple of weeks for a first submission. A rejection email names the
policy; the usual ones are a permission without a clear justification, or a mismatch between the
data-use answers and the privacy policy. Fix, then resubmit.
