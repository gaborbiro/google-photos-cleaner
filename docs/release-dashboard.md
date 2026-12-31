# The release dashboard

https://photocleaner.org/releases.html says how the last release went: whether it failed and where, which stores it was sent
to, what each store made of it, and whether master can be released next. Run the release and look here afterwards.
Nothing links to the page and search engines are asked to skip it, but anyone with the address can open it.

## Where each fact comes from

When the page opens, it reads GitHub's public API (`site/releases.mjs`; no sign-in, 7 or 8 requests of the 60 an hour GitHub
allows from one place):

| Fact | Read from |
|---|---|
| A release is running, or failed, and at which step | the latest run of **Submit to Chrome Web Store, Edge and Firefox**, and its jobs |
| The latest release | GitHub's latest release |
| What was sent to each store | the tags `store-v…`, `edge-v…`, `firefox-v…`, which a job adds once the store took the version. A failed job stops counting once its tag is there, also when added by hand |
| What's next | commits on master since the release, and the "Photo Cleaner test account" mark on the latest one |

The stores don't let a web page read them, so **Check stores** (`.github/workflows/check-stores.yml`,
`extension/scripts/storeStatus.mjs`) asks them every hour and saves the answer as `status.json` on the branch
`store-status`, which the page reads:

| Store | The version users get | The version in review |
|---|---|---|
| Chrome | the address Chrome itself asks for updates | Chrome Web Store API, with read-only access |
| Edge | the store page's own data | nothing: Edge's API has no request for it. Not live yet reads as "In review"; Microsoft emails a rejection |
| Firefox | Mozilla's public API | Mozilla's API, with the key the release uses |

Edge's address, and Chrome's, are undocumented and could change. A store that can't be read keeps its last known answer, and
the page says so. So does an hourly check that stopped: GitHub stops scheduled workflows after 60 days without a commit in
the repository, and Actions → Check stores → **Enable workflow** starts it again.

`status.json` is public, as the page is. It holds version numbers, dates and "pending" or "rejected", never a store's reasons.
