# Promotion log: where Photo Cleaner has been submitted

What was sent where, when, and what is still to do there. Add a row for every submission or post. The plan and the
drafts are in `docs/launch-kit.md`. This file is public, like the rest of the repository: no account details.

| Channel | Date | State | Link | Next |
|---|---|---|---|---|
| Chrome Web Store | 2026-10-29 | Live | [listing](https://chromewebstore.google.com/detail/photo-cleaner-duplicates/aifhbfggponjmfgcmphpdpdmckkelbpj) | |
| YouTube (launch video) | December 2026 | Published | [video](https://youtu.be/htvzFGp9ICo) | |
| Product Hunt | 2026-12-17 | Launched | [launch](https://www.producthunt.com/posts/photo-cleaner-3) | |
| Edge Add-ons | About 2026-12-18 | Live (reported 2026-12-29) | [listing](https://microsoftedge.microsoft.com/addons/detail/photo-cleaner-duplicates/mmjdaclllkngnjddlhegghoodmchmnnp) | See "Known gaps" in `docs/edge-add-ons.md` |
| Reddit | December 2026 | A few replies posted | | Add the thread links. Alerts set up 2026-12-30 (see "Finding threads") |
| Hacker News | | Not posted. Show HN is restricted for people new to the site (checked 2026-12-30) | [notice](https://news.ycombinator.com/showlim) | See "Hacker News" in `docs/launch-kit.md` |
| AlternativeTo | 2026-12-23 | Approved (reported 2026-12-28), from the free review queue | [page](https://alternativeto.net/software/photo-cleaner-for-google-photos/about/) | Developer access granted 2026-12-28 (requested via `hello@photocleaner.org`, forwarded by Namecheap): edits, icons and screenshots go live at once; company details still checked. Add Edge as a platform |

## Finding threads

Set up on 2026-12-30, so that threads worth answering arrive by email. The reasons are in `docs/launch-kit.md`,
"Finding threads to answer".

- **Reddit's Daily Digest** (Settings → Email): popular posts, for ordinary participation. Communities joined:
  r/googlephotos, r/androiddev, r/ClaudeCode, r/homeassistant, r/AskScienceFiction, r/40kLore.
- **F5Bot**, free plan, five keywords, to find people with the problem Photo Cleaner solves. "Whole words only" is off,
  so plurals match:
  1. `google photos duplicate`
  2. `duplicate photos`
  3. `google photos storage`
  4. `duplicates in google photos`
  5. `duplicate`, with the flag `only-subreddit=googlephotos` (or `clean up google photos`, if F5Bot refused that)

To do:

- [ ] 2027-01-02: look at what arrived, and keep, change or drop each keyword (a one-time scheduled task in the Claude
  app does the reading).
- [ ] If the emails are useful: build a daily filter that sends one short list, with Hacker News threads added.
- [ ] Post in r/googlephotos in January. Read its rules first: promoting an app is said to need an account at least
  three months old with ordinary activity, and an informative text post.

## AlternativeTo

What was entered, so later edits and other directories can match it:

- **Name:** Photo Cleaner for Google Photos. **Website:** https://photocleaner.org/ (they forbid `utm_source` links)
- **Price and licence:** Free; Source available, licence None, with the GitHub address
- **Platform:** Google Chrome, with the store link and a note about WebGPU
- **Tags:** duplicate-images-finder, duplicate-photo-finder, photo-cleaner, google-photos, google-photos-integration,
  no-registration, ai-powered, ad-free, night-mode
- **Alternative to:** Czkawka, Awesome Duplicate Photo Finder, Image Comparer, Duplicate Photo Cleaner, Vision AI:
  Photo Cleaner, Gleam Photo Cleaner
- **Images and video:** `docs/design/branding-v1/icon-512.png`; `duplicates`, `clutter`, `clutter-category`, `search`
  and `free` from `docs/screenshots/`; the YouTube video
- **Left off on purpose:** "No Tracking" (the app sends usage statistics), "Privacy focused" (undecided), Microsoft
  Edge (its store page isn't live)

To do:

- [x] Priority review: not needed, it was approved from the free queue.
- [x] Public page link added to the table above.
- [x] Asked for [developer access](https://alternativeto.net/developers/) and confirmed the email link (2026-12-28).
- [x] Developer access switched on (email received 2026-12-28): edits go live without review.
- [ ] Add Microsoft Edge as a platform: its store page is live now (link in the table above).
