# Launch kit: getting Photo Cleaner in front of people

Drafts ready to paste, and where to post them. Written 2026-12-13, at version 0.6.19.
What has been submitted so far is in `docs/promotion-log.md`.

Store link: https://chromewebstore.google.com/detail/photo-cleaner-duplicates/aifhbfggponjmfgcmphpdpdmckkelbpj
Website: https://photocleaner.org/

Add `?utm_source=<channel>` to the store link in every post (for example `utm_source=producthunt`,
`utm_source=hn`, `utm_source=reddit-googlephotos`). The store's developer dashboard shows installs by
source, so you can see which channel works. Some directories forbid such links (AlternativeTo does):
give those the plain website address.

## Seeing where installs come from

A `utm_source` goes with the visitor to the store listing, whether the post links to the store or to the website: the
website copies `utm_source`, `utm_medium` and `utm_campaign` (or Product Hunt's `?ref=`) from its own address onto its
Chrome and Firefox store links (not Edge's), sending and storing nothing (`site/index.html`). So the sources are counted at the store:

- **Chrome Web Store developer dashboard → Analytics.** Listing views and installs by UTM source and campaign. Works
  as it is.
- **Google Analytics, optionally.** The developer dashboard can take a GA4 measurement ID for the store listing; visits
  to the listing then show in GA under Session source / medium. Check in the dashboard whether installs are recorded
  there or only views. Give it a property (or data stream) of its own, not the extension's usage property
  (`docs/usage-events-setup.md` keeps the two apart).

The extension's own GA property can't show sources: its events are sent from inside Chrome with no page address or
referrer, so they all read "(direct) / (not set)". Nor can a source be joined to what that installation later does:
the store doesn't tell the extension where it was installed from, and usage keeps store installs a separate report
(`docs/usage-events.md`). The website deliberately has no analytics tag; adding one would need cookies, consent and
a change to the privacy policy, for numbers the store already counts.

## What we lead with

Each channel cares about a different one of these. Pick the one that fits; don't list all of them.

| Angle | Who it speaks to | One line |
|---|---|---|
| Storage full | Everyone with a free 15 GB account | "Google says your storage is full. Most of it is photos you'd never miss." |
| Privacy | r/privacy, HN, careful users | "No server. The AI runs in your browser; your photos never leave your computer." |
| Free | Everyone, versus paid cleaner apps | "Free, no subscription. If a paid tier ever comes, what's free today stays free." |
| Safe | People afraid of losing photos | "Favourites, albums and archived photos are protected. Anything trashed comes back for 30 days." |
| The tech | HN, r/webdev, r/LocalLLaMA | An image model running on the graphics card through WebGPU, inside a Chrome extension |
| Big libraries | People with 20,000+ photos | "Anyone can sort 500 photos by hand. This is for 50,000." |

Say plainly, every time: desktop Chrome (or Edge, Brave) on Windows or Mac only, needs a graphics card
WebGPU supports, and the first scan of a big library takes a while (about an hour for 17,000 photos on a
good graphics card, several hours on built-in graphics). Saying it first earns trust; being caught on it
loses it.

## Before any launch

- [ ] A handful of genuine store reviews. A listing with 0 ratings converts badly. Ask friends and
  early users who really used it.
- [ ] A 30–60 second video: storage-full warning → scan → a duplicate group → one click → trash count.
  A screen recording of the website's scroll film works too. Used on Product Hunt, YouTube, the store
  listing and Reddit.
- [ ] Store listing screenshots (1280×800) that show results, not settings: a duplicate group with the
  kept photo marked, a Clutter pile, the "photos looked at" counter.
- [ ] Decide where support goes (GitHub issues already exist). Launch days bring bug reports; answer
  fast.
- [ ] Check the pause switch (`docs/pause-switch.md`) works, in case Google changes something on
  launch day.
- [ ] Usage statistics: be ready to say exactly what is sent (fixed codes, no photos, no keys) and how
  to turn it off. HN and r/privacy will ask about "no server" claims.

**Timing:** early to mid January is the best window. Phones are full of holiday photos, people make
clean-up resolutions, and Google's "storage full" emails peak. Launching the week before Christmas
loses to holidays.

## 1. Product Hunt

Launch Tuesday–Thursday at 00:01 Pacific time; you have that whole day. You can hunt it yourself. Don't
ask anyone to "upvote" (it breaks the rules and gets you demoted); ask them to "check it out and
leave feedback". Be in the comments all day.

**Name:** Photo Cleaner

**Tagline** (60 characters max):
> Clear duplicates and clutter from Google Photos, privately

**Description** (260 characters max):
> Photo Cleaner finds near-duplicate shots, screenshots, receipts and other clutter in your Google
> Photos library and moves them to the trash on your say-so. The AI runs in your browser: no uploads,
> no server, no subscription. Favourites and albums stay protected.

**Topics:** Chrome Extensions, Photography, Privacy, Artificial Intelligence

**Gallery:** the video first, then 4–5 images (1270×760): the storage-full moment; a duplicate group
with the best shot kept; a Clutter pile; protections; "0 photos uploaded".

**Maker's first comment:**
> Hi Product Hunt! I built Photo Cleaner because my own Google storage was full, and most of it was
> twelve takes of every sunset, screenshots and photos of receipts.
>
> Google Photos has no "find duplicates" button, and the cleaner apps I found wanted my photos
> uploaded to their servers. So Photo Cleaner runs entirely in your browser: an AI model on your own
> graphics card looks at every photo, groups near-copies and keeps the sharpest, and sorts clutter
> into piles you check at a glance. Nothing is trashed until you approve it, favourites and albums are
> left alone, and Google keeps anything trashed for 30 days.
>
> Honest limits: it's for Chrome (or Edge/Brave) on a Windows or Mac computer, and the first scan of a
> big library takes a while; it's built for libraries of tens of thousands of photos.
>
> It's free. I'd love to hear what clutter it misses in your library, and what it gets wrong.

## 2. Hacker News (Show HN)

**Not yet (checked 2026-12-30).** HN is [temporarily restricting Show HNs](https://news.ycombinator.com/showlim) from
people new to the site. It asks them to become good contributors first, and gives no age or karma threshold. So take part
for a while, then post. Don't drop "Show HN" from the title to get round it.

HN likes the engineering and the privacy design, and dislikes marketing language. Post a weekday
morning US time.

- **Link to the GitHub repository**, not the website: the [Show HN rules](https://news.ycombinator.com/showhn.html) say
  no landing pages. Put the website, store link and video in the first comment.
- **Write the post yourself.** The [guidelines](https://news.ycombinator.com/newsguidelines.html) ban generated text.
  The draft below is a list of facts to check against, not text to paste or reword.
- Say how to try it and what it needs: a Google Photos library and a graphics card WebGPU supports.
- Say what usage statistics are sent, since "no backend" will be questioned.
- Never ask for upvotes or comments, and don't delete and repost.
- Afterwards, look at the post in a private window. If it is dead, write to hn@ycombinator.com.

**Title** (80 characters max):
> Show HN: Find duplicates in Google Photos with AI that runs in your browser

**Text:**
> Photo Cleaner is a Chrome extension that finds near-duplicates and clutter (screenshots, receipts,
> blurry shots) in large Google Photos libraries and moves what you approve to Google Photos' trash.
>
> Some details that may interest people here:
> - There's no backend. It reads the library through your own signed-in photos.google.com tab, since
>   Google's official Photos API can no longer read a whole library (since March 2025) and never could
>   trash anything.
> - Every photo goes through an image embedding model (EmbeddingGemma 2, 4-bit, ~300 MB, Transformers.js on WebGPU) in
>   an offscreen document. About 5–6 photos/s on a desktop GPU, 1.5/s on Intel integrated graphics.
>   Only numbers (embeddings, quality scores, dates) are stored, in IndexedDB.
> - The rules for what is protected and what counts as a duplicate are Kotlin Multiplatform, compiled
>   to JS, so the safety logic is tested in one place.
> - Nothing reaches the trash unless those rules say it's eligible, and the queue re-checks every
>   photo against a fresh scan just before sending.
>
> The weak spot is that it depends on Google's undocumented web requests, which can change any day;
> when an answer doesn't fit, it stops and changes nothing.
>
> Happy to answer questions about running models in an extension.

## 3. Reddit

Read each subreddit's self-promotion rules first; some need mod approval, some allow it only on set
days. Post as a person who built a thing, answer every comment, and don't post the same text everywhere
on the same day.

| Subreddit | Angle | Notes |
|---|---|---|
| r/googlephotos | Storage full, no duplicate finder in Google Photos | The most direct audience. Ask the mods first |
| r/chrome_extensions, r/chrome | The extension itself | Promotion is welcome |
| r/SideProject, r/IMadeThis | Solo build story | Promotion is welcome |
| r/privacy | No server, on-device AI | Strict; lead with how it works, expect scrutiny |
| r/LocalLLaMA, r/webdev | WebGPU model in an extension | A technical write-up, not an ad |
| r/DataHoarder | Big libraries | They may prefer Takeout; be useful, not salesy |

**Draft for r/googlephotos:**
> **I made a free tool that finds duplicates and clutter in Google Photos (runs on your own computer)**
>
> My storage hit 15 GB and Google Photos has no way to find near-duplicates, so I built a Chrome
> extension that does. It looks through the whole library with an AI model that runs in the browser
> (nothing is uploaded anywhere), groups near-copies and keeps the sharpest one, and sorts screenshots,
> receipts and similar clutter into piles you can check at a glance.
>
> Nothing goes to the trash without your OK, favourites and albums are skipped by default, and Google
> keeps trashed photos for 30 days.
>
> Desktop Chrome/Edge only, and the first scan of a big library takes a while. It's free. Feedback
> very welcome, especially what it gets wrong. [link]

**Long-term:** search Reddit for "Google Photos duplicates" and "Google Photos storage full". Old
threads keep getting traffic from Google search; a helpful answer that mentions the tool (and says you
made it) keeps bringing people for years.

### Finding threads to answer

Two separate jobs, with different sources:

| | Taking part | Finding people who need it |
|---|---|---|
| Topic | Anything you know and enjoy | Google Photos duplicates and storage |
| Source | Reddit's Daily Digest email, Hacker News | F5Bot keyword alerts by email |
| Mention Photo Cleaner | No | Only where it answers the question, saying you made it |

- **Reddit can't be read automatically.** It blocks Claude's web search and direct requests, and its API needs
  approval. Reading it through a signed-in browser could cost the account. Emails are the way round: Reddit and F5Bot
  send them, and a filter can read them in Gmail.
- **[F5Bot](https://f5bot.com/)** watches Reddit and Hacker News for a phrase, matched literally: "google storage full"
  misses "google storage is full". The free plan (personal use only) has five keywords, 20 alerts a day and up to two
  hours' delay. A keyword with more than 10 matches in a day is switched off until you turn it on again, so avoid
  broad ones such as "google photos".
- **Hacker News** can be searched freely through its [search API](https://hn.algolia.com/api).
- **Write every reply yourself.** A filter may pick threads, not draft answers.

What is set up now is in `docs/promotion-log.md`.

## 4. Directories (one afternoon, lasting trickle)

Free to list, some send steady traffic and help search ranking:

- AlternativeTo: list it as an alternative to duplicate photo finders and paid Google Photos cleaners
- There's An AI For That, Futurepedia, Toolify (AI tool directories)
- SaaSHub, Uneed, Microlaunch, Fazier, Peerlist (launch directories; Uneed and Microlaunch have weekly
  launches like Product Hunt)
- Indie Hackers: post the build story and the numbers after launch
- **Microsoft Edge Add-ons store:** the extension already works in Edge. Publishing there is free and
  reaches people who never visit the Chrome store

## 5. Search (the slow, biggest channel)

People search for the problem, not for "Photo Cleaner": "google photos delete duplicates", "google
photos storage full", "delete screenshots google photos", "free up google storage". The website today
is one scroll film, which search engines can't read much from.

- Add a few plain how-to pages to `site/`: "How to find duplicates in Google Photos", "Google storage
  full: what to delete first", "How to delete all screenshots in Google Photos", each answering the
  question honestly, with the tool as one of the answers.
- An FAQ on the main page: is it safe, what's uploaded, how long a scan takes, does it work on phones.
- The store listing title already has the keywords; reviews and ratings are what move it up the store's
  own search.

## 6. Press and creators

Tech sites write "how to free up Google storage" articles constantly and update them. A short, personal
pitch with the video works better than a press release.

- Android Police, 9to5Google, Android Authority, How-To Geek, MakeUseOf, Lifehacker, gHacks (covers
  extensions often)
- YouTubers who make "free up your Google storage" and Chrome extension round-up videos
- Your own short clip for YouTube Shorts / TikTok / Instagram Reels: "Google storage full? Here's what
  was filling mine", showing the real numbers

**Pitch email draft:**
> Subject: Free tool that finds duplicates in Google Photos, without uploading anything
>
> Hi [name], I saw your piece on [article]. I've built Photo Cleaner, a free Chrome extension that finds
> near-duplicate photos and clutter (screenshots, receipts) in Google Photos, something Google Photos
> itself can't do. Unlike the paid cleaner apps, the AI runs in the browser, so photos never leave the
> computer. A 45-second video: [link]. Happy to answer anything or set up a demo.

## 7. Inside the product (worth building later)

- After a successful clean-up ("You freed 4.2 GB"), one gentle prompt to rate it on the store. The
  happiest moment is the best moment to ask, and ratings drive the store's search.
- A "share what you freed" line people can post. Freed-space numbers are the story people tell.

## Order

1. Now – early January: reviews, video, screenshots, directories, Edge Add-ons, a how-to page or two.
2. Second week of January: Product Hunt (Tuesday–Thursday).
3. January: Reddit, one subreddit every few days, r/googlephotos first. Show HN later, once you are a regular there.
4. With launch numbers in hand: pitch the tech sites and write the Indie Hackers post.
5. Ongoing: answer old Reddit threads, add how-to pages, watch installs by `utm_source`.
