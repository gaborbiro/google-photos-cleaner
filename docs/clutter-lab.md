# The clutter lab folder

The developer page `dev-clutter.html` can watch a folder, so a coding agent can tune the subjects,
settings and forms on its own, against the real library and the real AI model, without anyone clicking.
The folder is `lab/` in the project, git-ignored: it holds contact sheets and scores of the user's photos.

## Changing the list: for every user, not one library

The list ships to every user. Tuning it on one library must not make it fit only that library.

- **Describe kinds of photo, not things seen in this library.** "a cardboard delivery box", not a
  courier's name; "a price tag", not a shop's; no brands, places, people or habits of one user.
- **A change needs a reason that holds for most people's photos**: say it in a comment by the change
  (what went wrong, and why that happens in any library). "Real screenshots of posts left with a room
  rival" holds; "my flat has red rugs" doesn't.
- **Prefer what generalises**: a neutral category for a common kind of photo over a weight or a
  category's own minimum lead tuned to a handful of photos; weights and own minimum leads stay on the
  developer page, not in the shipped list, unless the reason holds everywhere.
- **Keep wins, so be generous with keepers and strict with clutter**: a description that takes photos
  people keep into clutter in one library will do it in others.
- **Check on a second library** before a change is called done (the roadmap's "Try one other library").

## When a category is done

Perfect isn't the goal: the user sees every suggestion before it is trashed, the riskiest a short scroll
away, can take a photo out with one tap, and trashed photos stay in Google Photos' trash for 30 days.

What counts as clutter, and the measures the whole list is held to (precision and recall on random
photos), are in [clutter-rules.md](clutter-rules.md).

- **Done**: at its **edge** (its riskiest 24, the smallest leads, where mistakes bunch up), **at least 10
  photos are labelled and at most one of them is labelled keep**. The page and every lab result say this
  per category (`edge`: pass, fail, or needs labels; **Label edges and misses…** tops each edge up to 10). Then the
  whole category is well above that. Clutter under another category's name (a printed letter among
  Screenshots) is still rightly trashed, so it isn't wrong. Before it ships, its wrong photos are looked
  at: a face, a child or a once-only moment stops it, whatever the numbers.
- **Not done**: change one or two things that hold for every library (above), and look again.
- **Can't get there**: the category ships low in the list of suggestions, or is held back until
  better descriptions exist. Say which, and why, in its comment in `AXIS_LIST`.

## Labels

**Label edges and misses…** on the developer page shows a sample (each category's edge topped up to 10
labelled, a few it just missed, and some photos no category offers) one photo at a time and asks one
question: *if Photo Cleaner offered this for the trash, would that be fine, or wrong?* The answer is on a
key: **Space** (or **K**) keep (don't offer), **Delete** clutter (fine to offer; **Enter** until 2026-11-25, when it also confirmed and so switched a keeper picked with the arrows to Clutter), **U** unsure: people differ,
a matter of taste (saved at once; counts for nothing, see [clutter-rules.md](clutter-rules.md)). Since
2026-11-24, after Keep or Clutter the screen asks what should have decided the photo (`kindChoices`): after
**Keep**, the keep categories (which should have kept it); after **Clutter**, the clutter categories and forms
(which should have offered it); each in the AI's order, its best guess highlighted, then **Other** (o): no
category of that side covers it. **Enter**, or the same key again (Space Space, Delete Delete), saves with the highlighted
kind; a kind's key or a click saves with that kind; the arrows move the highlight; **Backspace** goes back to
the answer. Neutral categories (Food and drink, Vehicles…) are in neither list: they neither keep nor offer, so
a meal is Either, a drink with friends Keep → People. Which category offered a keeper needs no label: the
page works it out. For a missed photo the kind says which category should have found it; for a keeper offered
by mistake, which should have kept it (Copy scores: "Keepers offered all the same"). (Labels from before stay
valid: until 2026-11-24 a grid of every subject, neutral ones too, with the answer apart; until 2026-11-23
clutter kinds only, a kind's key answering clutter, and **0** clutter with no kind. Clutter labelled with a
neutral or keep kind is still tallied apart in Copy scores; Food and drink stays taste.) **Backspace** on the
answer goes back a photo (its label stays, its answer ringed ✓, and its kind when that answer's kinds are
shown, until another answer replaces it), **Shift+Delete** clears an answer (the photo unlabelled again), and **→** skips a photo labelled before, its label kept (not a
new one, so a random sample can't lose its hard photos), and **←** goes back a photo, like Backspace. The two arrows do this
only while the answer is asked; once the kinds are shown, they move between kinds. By touch,
the same as large buttons: tap Keep or Clutter, then a kind. The labels are about the outcome, not how the matcher works, so they stay valid whatever is changed.

**Near-duplicates** (2026-11-24, `withDuplicates` in `clutterLabels.ts`): a label covers the photos the
Duplicates review groups with it (its moments, by the shared rules, decided ones too: `duplicateMoments` in
`duplicates/session.ts`). Each time the page counts, a moment's unlabelled photos take the answer and kind of
its labelled ones when they all agree (a moment whose labels differ copies nothing; nor do Accidental shots,
about the shot rather than what it shows, or clutter with no kind: `NOT_COPIED_KINDS`); copies are never kept,
so they follow the label they came from, never overwrite an own label, and are never random. They count in
the scores and the edges, and the samples skip them and ask one photo of each moment (`oneOfEachMoment`). A
photo drawn at random that has a copy keeps it as its own, now random. The page says how many are copied
next to the labels' line.

**The label book** (2026-11-28, `search/labelBook.ts`, in the browser as `dev-clutter-label-book`): every
labeller's answers in one place, yours (`you`) and the agent's (`agent`), one answer per photo per labeller. The
latest answer is the one that holds, from whichever screen gave it: the idea of clutter changes over time. Each
answer keeps where it was given (Label edges and misses, Label random photos, Review labels, Results, the lab
folder) and when. Which photos were drawn at random is kept apart, per labeller, as how a photo was chosen, not
what was said about it: a photo drawn at random and answered again later, anywhere, stays random, and its newer
answer counts in the random scores. One labeller's answers never touch another's; the lab compares them (`both`).
The labels kept before the book (`dev-clutter-labels`, `dev-clutter-agent-labels`) were carried over whole the
first time the page opened, with no date (none was kept); where each was given is told from its marks: answered in
the old Review my random labels → Review labels, otherwise random → Label random photos, the rest → Label edges and
misses. The old keys are left as they were. Under Keep, the keep settings (Adventures and events, Occasions…) are
kinds too (`isLabelKind`): what should have kept a photo is sometimes where it was.

**In Results** (2026-11-28): a photo opened large, in a category's samples or in the tab of all its finds, has
**Keep. Don't offer**, **Clutter. Fine to offer** and **Either. Fine both ways** (Unsure until 2026-12-02), which save your answer there and then (with the
kind given before when the answer is the same; none otherwise), and **Clear my label**. Beside them, your label
(or the near-duplicate's it takes) and the agent's. Labelling a keeper found among a category's photos is the
point: it counts in all labels' precision at once, and in the random ones' when the photo was drawn at random.

**Review labels** (2026-11-28, `search/labelReview.ts`), folded in the Labelling lab, finds answers again by
filters: whose (yours or the agent's), how the photo was drawn (at random or not), where it was answered, on which
day (in this computer's time zone; "no date" for those carried over), the answer, the kind (or none given), whether
the list offers it now, and the AI's top subject or setting. They are shown in a grid, each with its answer under
it (the first 200, then Show all); opened large, they can be answered as in Results. **Copies** shows instead the
moments whose labels near-duplicates take, the labelled photos first, then the copies. **Go through these one at
a time…** asks each again on the labelling screen, its earlier answer marked; your answers are saved as yours, also
when going through the agent's. The go-through is remembered (`dev-clutter-review-run`): **Carry on…** brings back
its photos you haven't answered since it started. It replaces Review my random labels (drawn at random), Label these
again (a kind and answer, or a top subject or setting) and Label again: unsure or missing a kind (unsure, taste,
and clutter with no kind not offered now).

**Simple mode**, a switch at the top of the answers, off by default, for anyone: the answer alone, **Space**
keep, **Delete** clutter, **U** unsure, and the AI's guess at the kind in small type as a hint. Precision,
recall and the edges need no kind. For a friend labelling their own library: ask them to switch to Simple,
and to decide first whether they'd mind the photo being offered for the trash. Kept in the browser
(`dev-clutter-label-mode`).

The sample (`labelSample` in `clutterLabels.ts`): each clutter category's riskiest 8 and just missed 6, 40
photos that are "neither", and 150 from the whole library (what shows clutter missed altogether), only
photos that may be trashed, shuffled, none labelled already. The labels stay in the browser, in the label book.

**Label random photos…** draws 100 photos at a time at random from the whole library (only photos that may be
trashed) and adds them to your random draw once answered; a drawn photo labelled before in the sample above keeps its
answer and joins the draw too, so the close calls aren't left out. The mixed sample is for finding mistakes fast;
the random labels alone measure the library: **precision** (of the labelled photos offered, the share that is
clutter) and **recall** (of the labelled clutter, the share offered), shown in the labels line on the page.
Both are for the whole list, not per category (per category: right, another kind, wrong and missed, in Copy
scores and the edge). Results shows them under its totals, random photos first; the Save popups for the
categories and the settings show what the change does to them (before → after), from 2026-11-23.

**Copy scores** copies the scores as text, for someone who labelled their own library to send back (a second
library, without a lab folder): the version, the list's changes from the shipped one and the settings, the
labels line, per category on the random labels and on all of them (right, another kind, wrong, missed), and
the edge. Numbers and the list's own words only, never a photo key or a label (`scoresReport`). Before they
label, apply the list to be tested on their page, so their scores are for that list.

Every lab result then has `labels`: before and after, per clutter category its offered photos that are
right, harmless (clutter of another kind) or wrong (keep), and the clutter of its kind it misses; and in
all, how many offered photos are wrong, and how much labelled clutter is found. That scores a change
without looking at a single photo. `labelParts` has the same for parts of the labels: `random` (the
library's precision and recall), and `a` and `b`, all labels in two fixed halves by photo: tune looking at one
half, and keep a change only if it holds on the other, so the list isn't fitted to a few hundred photos.

## Connecting (the user, once)

1. Load the extension, open the developer page, let it work out the suggestions.
2. **Connect a lab folder…** → pick `<project>/lab` (create it first). Chrome asks to allow editing files.
3. After a reload of the page (or the extension), press **Reconnect the lab folder**: Chrome asks again.

The page looks for `lab/request.json` every 3 seconds while it is open. A code change still needs the
user to reload the extension and the page; a change of the list or settings doesn't.

The AI work is kept across reloads (`dev/clutterCache.ts`, the `dev-clutter-cache` database): each
description's fingerprint by its words, and the photos' scores (with how the descriptions overlap) under a
hash of the descriptions in order, the model and every photo's key and fingerprint, the newest three lists.
A reload after a code change to the screens or the settings alone skips both; a new description is the only
one the AI model describes, and a photo added, removed or analysed again scores the library afresh. Erase
Photo Cleaner's data doesn't clear it (nor the lab folder's database); Chrome's site data for the extension
does.

## A request

Write `lab/request.json`; give each request a new `id` (letters, digits, `.`, `-`, `_`). A request whose
folder `lab/<id>/` already has a `result.json` is done and is not run again.

```json
{
  "id": "r12",
  "list": { "categories": [ … ], "exceptions": [] },
  "scoring": "raw",
  "settings": { "margins": { "products": 0.03 }, "pooling": 0.02 },
  "apply": false,
  "review": ["screenshots", "products"]
}
```

- `list` (optional): the whole list, as `AXIS_LIST` in `extension/src/app/search/clutterAxes.ts`
  (`id`, `label`, `kind`, `axis`, `verdict`, `descriptions` per category, and a form's `tag`: since
  2026-11-25 forms are in tags (called checks until 2026-12-03, and `check` is still read), each a
  competition of its own, so a photo can be in Screenshots and in Accidental shots, and a counterweight such
  as Not a screenshot holds back its own tag only; a form without `tag` is in the tag "Form"). Checked as the page checks a
  list it keeps; refused with the reasons when it can't be used. New descriptions are described to the AI
  model, which takes a while the first time.
- `scoring` (optional): `raw` or `evened`; the settings below are that scoring's.
- `settings` (optional): fields of `AxisSettings` to replace (`subject`, `setting`, `form`, `margins`,
  `categoryWeights`, `descriptionWeights`, `pooling`, `pooledVotes` (how many of a pool's votes count, 1 to 20; 3 to start with), `pooledRuns` (true: a pool counts only its run, down to the first description of another verdict), `poolKeepers` (false: a keeper close behind is judged by its best description alone, not pooled), `keepersCloseBehind` (false: only a keeper that leads keeps a photo), `removed` (raw scores only, 2026-11-28: leans
  taken out of every photo's fingerprint before it is scored, `[{ "label": "Writing", "toward": ["a photo with writing on it"],
  "away": ["a photo"], "strength": 1 }]`: the direction from the average of `away`'s descriptions to `toward`'s, taken out by
  `strength` from 0 to 1, so writing in the background stops pulling a photo to Signs or Products; `search/clutter.ts`
  `withoutDirections`), `faces` (raw scores only, 2026-11-29: the face vote, `{ "weight": 1, "fullAt": 0.05,
  "minCertainty": 0.85, "minSize": 0.01, "maxCut": 0.3, "minFacing": 0, "notAgainst": [] }`, weight 0 off; `notAgainst`, clutter categories whose photos carry faces (`cards`, `screens`): when one is the best subject without the face, the face doesn't vote; a face the face model finds that is sure,
  large, whole and facing the camera enough (`minFacing` 0–1, 1 straight on, 0 a profile; left out, 0) counts as one more description of People, scored from People's typical score in the library (the median of each
  photo's best) up to its strongest (99th percentile) by the face's size up to `fullAt`, a little less when barely sure, cut off
  or turned away, times `weight`; `search/clutterFaces.ts`), `sharpness` (2026-12-08: the sharpness check, `{ "forms":
  ["accidental"], "sharpAbove": 300, "blurBelow": 10 }`, `forms` empty off: after matching, a form named in `forms` that is
  a photo's best in its tag doesn't count when the scan measured the photo sharper than `sharpAbove` (the variance of the
  Laplacian on its 512 px preview), and counts on any lead at `blurBelow` or less; trips then hold it back as any form;
  from `qualityLabels`' run ql01, where no keeper was at 10 or less; `search/clutterSharpness.ts`. The hover cards and
  `moves.txt` show the AI model's scores without it)); a field replaces the whole of it.
  The floor (`baseline`) is gone (2026-11-28), and a list with a baseline category is refused.
- `apply` (optional, default false): keep the change on the page afterwards, as Apply does. Otherwise
  it is only measured against what the page has now.
- `review` (optional): category ids, or `"all"`, to save review files for, with the change.
- `labelSheets` (optional, default false): contact sheets of the labelled photos the change offers though
  they're labelled keep (`label-wrong.png`), and of the labelled clutter it misses, by kind
  (`label-missed-<kind>.png`), with their scores in `labels.txt`. By both labellers' labels (the user's answer where
  both labelled a photo), without the user's random ones under `holdout`.
- `blind` (optional, default 0, at most 500): that many labelled photos, drawn the same way for the same `id`,
  as numbered sheets `blind-01.png`… for the agent to label without seeing the answers. The user's answers
  (verdict, kind, random, and what the list offers it in) are in `blind-answers.json` by number, never a photo
  key. The agent writes its own labels down before it opens that file. The page keeps the photos of its last
  10 draws in the browser (never in `lab/`), so their numbers keep naming the same photos.
- `relabel` (optional): `{ "from": "<a blind request's id>", "labels": [{ "number": 3, "verdict": "unsure",
  "kind": null }, …] }` saves new answers for that draw's photos, by number, as the user's latest answers, given in the lab folder (a photo drawn at random stays so).
  Only when the user asks the agent to relabel them. `kind` is a category id of the verdict's side,
  `"other"`, or null; unsure has none. A draw from before the page kept them is drawn again, and used only when all
  its answers match `blind-answers.json`; otherwise, or for a number or kind that doesn't fit, it is refused and
  nothing changes. The scores in its result are from before.
- `zoom` (optional): `{ "from": "<a blind request's id>", "numbers": [90, 7], "size": 512 }` draws those photos of
  that draw (up to 24) at `size` px a side (192 to 1024), four to a sheet, as `zoom-01.png`…: a closer look at
  what the 192 px sheets hide. The agent labels from the sheets, and zooms only on the ones it doubts.
- `draw` (optional): `{ "kind": "random" | "edge", "size": 1–500 }` draws photos for the agent to label, none it
  labelled yet, as numbered sheets `draw-01.png`… with nothing else: no answers, no categories, no keys. `random`
  is any photo of the library (those the user labelled too, so the close calls stay in), for honest precision
  and recall; `edge` is each clutter category's and form's 24 riskiest and its just missed, where tuning
  happens. The page keeps the draw in the browser, like a blind one.
- `agentLabel` (optional): `{ "from": "<a draw's id>", "labels": [...] }`, as `relabel`, saves the agent's
  answers by number as the agent's in the label book, never mixed with the user's, which stay the reference. A
  random draw's photos join the agent's random draw. The page says how many the agent has labelled.
- `open` (optional): `{ "from": "<a draw's id>", "number": 2 }` opens that photo in Google Photos in a new tab, for
  the user to find it there. A draw is a blind one, the agent's, or a run's label sheets, kept as `<id>-labels`
  (which `relabel` takes too). The key goes only to the browser, never to a file.
- `faces` (optional, default 0, at most 500): a trial of the face model (YuNet, MIT, in `static-app/face/`, run by
  `ai/faceModel.ts`, which the analysis uses too since 2026-12-05): that many
  photos at random, the faces it finds drawn in green on `faces-NN.png`, largest face first, each captioned with
  how many faces and the largest one's share of the photo, then `nofaces-01.png`, some it found none in.
  `faces.json` gives each number's boxes and scores, no keys; `open` takes `<id>-faces`. Nothing is kept or used.
- `faceLabels` (optional, default 0, at most 5000): the face model on that many labelled photos (both labellers', keep
  or clutter, without the user's random ones under `holdout`), drawn the same way for the same `id`. `face-labels.json`
  gives each number's answer, kind, whether random, the categories that offer it, its best subject and lead, and how
  many faces, the largest one's share of the photo and the surest face's score; no keys. `open` and `zoom` take
  `<id>-facelabels`. The faces found are kept while the page is open, so asking again is quick. Nothing is kept or used.
- `qualityLabels` (optional, default false; 2026-12-04): every labelled photo that may be trashed (both labellers', keep
  or clutter, without the user's random ones under `holdout`) beside the quality the scan measured of its 512 px preview
  (`ai/quality.ts`): `sharpness` (variance of the Laplacian), `brightness` (mean, 0–255), `dark` and `bright` (shares of
  near-black and near-white pixels). `quality-labels.json` gives each number's answer, kind, whether random, the
  categories that offer it, and each tag's best form with its lead and whether it counts; no keys. To see whether the
  numbers tell accidental shots from intended photos where the AI model alone can't (the cleanup roadmap's "Failed
  shots"). `open` and `zoom` take `<id>-quality`. Nothing is kept or used.
- `shotMeasures` (optional, `{ "form": "accidental", "window": 0.1 }`; 2026-12-09): every labelled photo that may be
  trashed (both labellers', keep or clutter, without the user's random ones under `holdout`) where the form leads its tag
  or is behind its best by less than `window`, its 512 px preview fetched again and measured (`ai/shotMeasures.ts`):
  `oneWay` (0–1, how much its edges all run one way, as a smear leaves them), `edges` (the share of pixels on an edge) and
  `spread` (the luma's standard deviation), beside the scan's `sharpness`, `brightness`, `dark` and `bright`.
  `shot-measures.json` gives each number's answer, kind, whether random, the categories that offer it and the form's
  `lead` (negative when behind, null with no rival); no keys. `open` and `zoom` take `<id>-shots`. Nothing is kept or used.
- `answerTimes` (optional, a day `"YYYY-MM-DD"`; 2026-12-04): your answers given in a photo opened large (Results,
  Review labels, a change's photos) since that day's local midnight, oldest first. `answers.json` gives each number's
  time, the seconds since the one before, where it was given, the answer, the kind and the categories that offer it
  now; no keys. Until 0.5.339, ← and → in a photo opened large also stepped a focused category box and saved it, so
  answers a second or two apart, photo after photo, are the ones to check. `open` and `zoom` take `<id>-answers`.
  Nothing is changed.
- `googleScreenshots` (optional, default false; 2026-12-07): Google's own screenshot album, as the latest scan read it
  (refused if that scan hasn't read it to the end), beside what the Screenshots tag offers (`search/googleScreenshots.ts`).
  `google-screenshots.json` gives the counts: Google's screenshots, how many are videos, not analysed or no longer in the
  library, how many of the analysed ones the tag offers and why it leaves the rest, the tag's offers Google doesn't
  call screenshots (since the day Google's album mostly starts, and before it), and both per year; no keys. Sheets
  `google-missed-NN.png` (Google's, which the tag leaves; the note is why) and `tag-only-NN.png` (the tag's, in Google's
  period, which Google leaves; the note is the other Documents album holding it, or the month and "no album"), at
  most 240 photos each. Google's other Documents albums (Recipes and menus, Event information…) are read then from
  the Google Photos tab, not kept: `tagOnlyInPeriodByAlbum` counts, for each, its photos and how many of the tag's
  own it holds. `open` and `zoom` take
  `<id>-google-missed` and `<id>-tag-only`. Nothing is changed.
- **Needs a face** (2026-11-29): a category in the list can need a face (`"needsFace": true`, the "needs a face" tick
  box in the editor; People and Children ship with it). In a photo where the face model found no face that passes the
  face vote's checks (certainty, size, cut off, facing; whatever the vote's weight), it drops out of its side, as if
  it weren't in the list, and the hover card says so. A photo the face model hasn't looked at yet keeps it, so it
  does nothing until faces are found (`findFaces`, or "Find faces in every photo").
- `exportPhotos` (optional, default false): writes `photos.json` into the result's folder: every photo's fingerprint, taken
  time, quality and faces found (null where not looked for yet; send `findFaces` too), newest first, with no keys, links or
  images. For `extension/test/app/sortingStability.test.ts` to run on a real library; the lab folder is git-ignored.
- `findFaces` (optional, default false): looks for faces in every photo not looked at yet before measuring, so the face vote
  counts them all (a photo not looked at counts as without a face; the result's notes say how many were). Kept in the page's
  cache (`dev-clutter-cache`, version 2), so it is done once; refused if stopped before the end. Settings has the same as
  **Find faces in every photo**.
- `moveKind` (optional): `{ "from": "<a kind>", "to": "<a category in the list>" }` gives every labeller's labels of
  that kind the other, keeping their verdict, date and source: for a category merged into another (2026-12-02: Screen
  photos into Screenshots). The notes say how many moved; the scores in that result are from before.
- `holdout` (optional, default false): leaves the user's random labels out of everything the result says
  (`labels`, `labelParts`, `edge`, `both`, the label sheets and blind draws), so the list can't be tuned to them.
  Tuning runs with it on; a run with it off, at the end, checks the tuning on them.
- The result also scores the change against the agent's labels (`agent`: all and random) and against both
  labellers together (`both`, the user's answer where both labelled a photo, and `edgeBoth`).
- `exportList` (optional, default false): writes the list in use (`list.json`, as `AXIS_LIST`) and its tuning
  (`tuning.json`, as `STARTING_AXIS_TUNING`), to make what the page has the shipped list, and its descriptions'
  fingerprints (`fingerprints.json`: copy it to `extension/static-app/category-fingerprints.json`, so the
  Categories tab needn't load the text model; `categories/fingerprints.ts`). Descriptions and numbers only.
  It also writes `differences.txt`: every way the page's list and settings differ from what ships, as the page's
  **Differs from what ships** fold lists them (`shippedDifferences` in `search/clutterEdits.ts`).

## Shipping the page's work

What users get is only what is in the code; the page's edits stay in its browser. To ship them:

1. A request with `exportList: true` (it changes nothing on the page).
2. Read `differences.txt` with the user, line by line. Ship only what they chose: a line nobody remembers
   choosing (on 2026-12-05 the two checks had become one, "Form") is asked about, not shipped.
3. Copy into the code: `list.json` into `AXIS_LIST` and `tuning.json` into `STARTING_AXIS_SETTINGS`
   (`search/clutterAxes.ts`), each change with a comment saying why; `fingerprints.json` to
   `extension/static-app/category-fingerprints.json`. A new category needs its line for users
   (`categories/about.ts`) and its name in `CATEGORY_IDS` (`shared/usage.ts`); a removed one goes into
   `GONE_CATEGORIES`. The tests refuse a shipped description without a fingerprint, and a category without its line.
4. Tests whose counts or expectations change on purpose are updated, saying so; then the version, the checks, the build.
5. Once the page reloads with the new build, its **Differs from what ships** fold lists only what wasn't shipped.

## The result, in `lab/<id>/`

- `result.json`: `state` (`done` or `refused`, with `problems`), `notes` (weights dropped), every
  category's photos `before` and `after` (those Search would offer), the totals, and `moves`: the groups
  of photos the change moves (leave a category, join one, move between them), numbered as on their
  contact sheets. Photos are only numbered; no photo keys or addresses are written.
- `<group>.png`: a numbered contact sheet per group (up to 24 photos, 192 px each), `moves.txt`: each moved photo's
  scores after the change.
- `<category>-riskiest.png`, `-lowest-scores.png`, `-just-missed.png` and `<category>.txt`: the review
  files of the categories asked for.

`lab/status.json` says whether the page is working on a request, and the last one it finished.
