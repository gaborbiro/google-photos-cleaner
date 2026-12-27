# Competitors (checked 2026-12-27)

What other Google Photos cleaners do, and what we could take from them. Sources: the Chrome Web Store and
Firefox listings (read through mirrors: ExtScope for Chrome, Mozilla's API for Firefox), the developers' own
sites and about 40 user reviews. Nothing was installed or run, so how each works inside is inference unless
marked. User numbers come from a third-party tracker. Re-check before quoting any figure.

Earlier, shorter list: roadmap.md, "Similar products (checked 2026-10-13)".

## The two that matter

| | Google Photos Duplicate Remover (AENGIX S.L., gpdrm.com) | PicSweep (Algorythmio) |
|---|---|---|
| Users, rating | ~20K, 4.0★ (81 ratings) | ~1K, 4.8★ (10 ratings) |
| Detection | Thumbnail comparison in the browser on the graphics card; similarity slider (default 80%); rotated copies; videos | Perceptual hash (pHash); user-set threshold; videos by duration, time and look |
| Reads the library | Scrolls Google's page; scoped through the search bar (a year at most); a separate scan window that must stay open | Unclear; Google sign-in with email and profile only, not the Photos API |
| Keeper | Reorderable chain of rules: happier faces, size and resolution, live photo, date, filename, description, "original that doesn't count against storage", album membership | The sharpest shot (resolution and size too); favourites protected |
| Scope | A search, a year, an event, an album, a shared library | Presets: newest 500, newest 2,000, whole library; album; keyword; date range (Google only) |
| Privacy | "Photos never leave your browser"; needs access to all websites; licence check against its server | "Never uploaded": true of images, but fingerprints, filenames, capture times and the account's email go to its server for grouping (kept in memory, deleted after 30 min idle) |
| Price | Free to 100 photos per scan; Pro €14.99 once (Stripe) | Free with small daily caps (documented inconsistently), $4.99 30-day pass, or $3.99/month, $34.99/year |
| Other | On Edge; actively maintained (~30 releases in a year) | Also iCloud |

Neither has AI matching, protection beyond favourites, clutter categories, search or a read-back from the trash.

Complaints about Duplicate Remover (reviews): misses duplicates after people paid; does not settle (one user ran it
8–10 times a year before it reached zero groups); black-and-white and colour copies counted as the same photo;
the "best shot" is baffling; tabs hang; a scan meant to cover a few hundred photos covered the whole library;
support is Telegram only; no side-by-side group view. Praise: time saved (39K–90K photos), the slider, the rule chain.

## Smaller or less relevant

- **PhotoDeduper** (iamLadi s.r.o., ~487 users, falling, 2.3★): the closest in approach. Exact copies (file name and
  size) plus perceptual matching with a slider; groups; pre-selected best copy; trash. A user with ~18,000 photos hit
  "Google asked us to slow down" and asked to scan one year at a time; another was stuck at "enumerating 10,000/?".
- **Delete Google Photos** (id `eopapfppdnbiabhoaedoebkficbmdbpk`, ~3K, 4.9★): free one-button bulk deleter, no duplicate
  detection, no review step (unconfirmed), not updated since July 2025. Users forgive crashes because it is free and
  does one thing. Odd permissions (`declarativeNetRequestWithHostAccess`, a `localhost:7772` host).
- **Easy Organizer and Backup** (~162): hides photos already in albums from the timeline (restorable) and backs albums
  up to folders. Nothing is deleted. Uses the user's own albums as the "sorted" signal.
- **Clean Google Drive Storage / Mult Cleaner** (~429, falling): a launcher for a paid web service that scans Google
  Drive on its server. Not Google Photos. A reviewer asked for a preview before deleting.
- **Google Photos Delete Tool 2026** (~211, falling 16%/week): bulk trash plus a permanent "Nuclear Delete".
- **Google Photos Cleaner** (Devlints, ~1K, 3.8★): selects by date, type and orientation; the user presses delete.
  "Smart Selection (Pro)" is checked against the developer's own API.
- **SwipeOut** (~242): swipe left to delete, right to keep; free 30 swipes a day, then a one-time purchase.
- **Bulk Cleaner** (9 users): selects and trashes the open view; dry-run preview on by default.
- **Smart Image Cleaner**: an AI background remover; nothing to do with Google Photos.
- **Firefox**: Google Photos Cleaner (trash/restore/count only, 4 daily users); Sift (Google Photos and iCloud;
  explains how each duplicate differs from the keeper, ranks groups by space freed, big videos, screenshots, images
  saved from chat apps, natural-language filters, local backup; free to 1 GB then a one-time Pro; broad permissions
  incl. `cookies` and `webRequestBlocking`); Google Photos Manager (duplicates from thumbnails and metadata with
  confidence labels, keeper choices, album manager, dry run, daily limits, CSV export). All three have almost no users.

## How we compare

They mostly select and trash, with weak or no matching, and read the library by scrolling Google's page, which is
where they hit rate limits and lock up at tens of thousands of photos. Ours: AI fingerprints, Search, Clutter
categories, protections (favourites, albums, archive, kept by you), scans that finish, the trash read back, a stop
when Google changes something, restart and resume, nothing sent anywhere, no all-sites permission.

## Ideas to take (in order)

1. **Scan a year or date range** (and presets: newest 500 / 2,000 / everything for a gentle first run). The owner likes
   this (2026-12-27). The slow part is the AI analysis (about an hour for 17,000 photos), not reading the library
   (about 2 minutes), so the range should limit the analysis, which already works newest first and is read by
   Duplicates and Clutter as partly done. Not built yet.
2. **Keeper rules**: our keeper already has a reason ("Blurrier than the keeper", `duplicates/rules.ts`). Duplicate
   Remover's reorderable rule chain is what its users like. Cheap extra rules: album membership, "doesn't count
   against storage". Protections stay in force.
3. **Plain-words "how it differs"** per extra (smaller, re-saved, blurrier), as Sift does. Check first how much of this
   we already show (the keeper reason and the closeness words exist).
4. **A Clutter lens "not in any album"** (Easy Organizer's signal).
5. **Test cases**: rotated copies; black-and-white against colour.
6. **Re-check at a new threshold without rescanning**, if we don't already allow it.
7. **Space freed** per group (Sift, Duplicate Remover, Mult Cleaner). Needs file sizes, which we don't have.
8. **A one-number quick path** ("X photos of clutter found") to test: the simplest tools earn the warmest reviews.

## For the listing and website

- "Even fingerprints stay on your computer; nothing, not even filenames, is sent." PicSweep sends fingerprints and
  filenames while saying "never leaves your browser", so say ours precisely.
- No licence call, no all-sites permission, no account.
- Trash only, favourites and albums protected, scans that finish and settle.
- If we ever charge: precedents are €14.99 once with a generous free tier, or a $4.99 30-day pass.
