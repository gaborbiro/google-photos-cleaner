# The Categories tab ("Clutter" for users): kinds of clutter for users

Design agreed with the user on 2026-12-03/04. It replaces the "chips in Search" plan in
[cleanup-roadmap.md](cleanup-roadmap.md) (milestone 1, "In the product").

**Status (2026-12-04): step 1 built**, on branch `claude/categories-tab-f713d90` (`extension/src/app/categories/`,
`review/Categories.tsx`, `ui/VirtualGrid.tsx`), except:

- Search still drew its own grid; only the Categories tab used the virtualised one. (Search has used it too since
  0.6.17.6.)
- The categories are worked out on each visit to the tab (and again only when the analysed photos change), not
  saved between visits.
- A batch's history says how many were restored (found back in the library) and how many were deleted for good,
  because the user had emptied Google Photos' trash (0.6.18.1). Batches trashed before 0.6.18.1 can't tell: their
  jobs don't have the photos' taken times, so out of the trash still counts as restored for them.

**2026-12-05: the developer page's work shipped** (lab ship01, `exportList`): its list (Rooms and moving, the reworded
and added descriptions) and settings, the face vote included, are the shipped ones, and
`static-app/category-fingerprints.json` holds their descriptions' fingerprints. The page's list had all four forms in
one check, "Form", which nothing recorded choosing; the user kept the two shipped checks (Screenshots, Quality).

## What it is for

The categories are the product; clutter and keep only decide their order and wording. Users may trash from any
category. What matters most:

- **Trust at the worst edge.** Users must be able to see where a category is least sure, and take photos out.
- **Fast retuning.** When users report misplaced photos, the rules are rebalanced on the developer page
  (`dev-clutter.html`) and shipped quickly. The tab records users' choices so that this can grow into learning
  from them (roadmap milestone 6).
- **Knowing what you have a lot of** is worth showing in itself, even with nothing to trash.

## The list page

A new tab in the review tab, **Categories**, between Duplicates and Search. Later, other places may deep-link
to a category. Users see it as **Clutter** (the user, 2026-12-06: it says what the tab is for and matches the
extension's name, "Duplicates & Clutter"); the code and these docs still call it Categories.

1. **Probably clutter**: the clutter categories as folds, largest first. Under the heading: *"Photos like
   these are rarely worth keeping. Trashing them tidies your library and can free up storage. Best matches
   first. Open Review, scroll to the end and check the least sure ones before you trash."* Categories with
   fewer than 20 photos are sub-folds of a last fold, **A few more**.
2. **Tag chips**, the separator between the two sections: *"Tagged across all categories:"* [Screenshots ·
   449] [Accidental shots · 54]. A chip opens the tag's review page. Counter-tags (Not a screenshot, Intended
   photos) are never listed.
3. **You also have a lot of these**: neutral and keep categories, largest first, the same way. *"Not
   suggestions, just what's in your library. Trash from them only if you want to."* **Hard to say** is always
   last: *"Photos that don't clearly fit any category."*

Empty categories are not shown. Search's protection line (what is protected, with a link to Settings) sits
under the title.

### One photo, one category

Users see one flat list of categories; subjects and settings are never named. Every photo is in exactly one:

- **clutter** or **keep**: the category the rules' outcome names (`axisOutcome` in `search/clutterAxes.ts`);
- otherwise its best **neutral** category that counts, the subject first, then the setting;
- otherwise **Hard to say**. A photo whose best is clutter but doesn't count lands here, never in a clutter
  category, so nothing doubtful is suggested for the trash.

This is new: today neutral categories only compete, and a photo is clutter, kept or "neither". In the user's
library (lab pr04) "neither" is 1,623 photos (9%), neutral winners and nothing-counts together. The developer
page's Results will report the two apart, so Hard to say can be watched and tuned like any category.

**Tags** are independent of categories and may offer a photo that a category has too. They are shown as labels,
never as folds: chips on the list page, a small badge ("Screenshot") on a tagged tile in a category's page, and
the tile's category as its caption on a tag's page.

**Google's own screenshots** (2026-12-07): a photo in Google Photos' automatic "Screenshots and recordings" album
(read by the scan) is in the **Screenshots** tag whatever the AI says, first in it (surest), its closest match "a
screenshot, says Google Photos" (`categories/places.ts`). Google knows a phone screenshot by how it was made; the
AI's tag still finds the rest (years before Google's album, screenshots Google filed in another Documents album or
never sorted). Not a category of its own: the user wants the one Screenshots tag. Protection is unchanged: a
protected screenshot shows locked, as any photo. Only analysed photos are sorted, Google's screenshots included.

### A fold

- The name and an **`about` line** written for users (a new field per category in the shipped list,
  translatable; descriptions stay English and stay in the lab).
- "1,047 photos · 127 protected · 12 kept" (kept in any tab, left out of the previews).
- **Surest**: one row of the best photos. **Least sure, worth a look**: the 10 with the smallest leads.
  **Hard to say** has neither: its photos are there because nothing fitted them, so how sure it is means little.
  It shows **A random sample** of 20 instead, drawn when the fold opens and kept until it closes.
- **Review**, which opens the category's page.

Its trashings are not in the fold: they are behind the list's history icon (Recently trashed, below), and behind
its page's own (the user, 2026-12-07).

Nothing can be selected on the list page. The preview photos are only a glimpse: clicking one does nothing, and
the fold's **Review** button is where its photos are looked at and chosen. Keys on the list page: arrows move
between folds, Enter or → opens one, ← closes it. No key opens Review: several folds can be open at once, and a
key would act on only one of them.

### Before the analysis is done

Categories cover the photos analysed so far, with a line: "Sorted 12,000 of 50,000 photos. The rest are still
being analysed (Scan tab); categories grow as they are." Counts update as analysis continues, never under an
open review page. Trashing works as usual.

## A category's review page

One page per category or tag, inside the tab. Each page opened gets a tab of its own in the main tab row, right after
**Clutter** and a › (the user, 2026-12-05; a second row of its own before that, too many rows over the photos):
the open pages, each with a ×, as pills, a level below the main tabs. They stay in the row whichever main tab shows
(2026-12-06), so a click on one brings that page forward from anywhere; the Categories tab itself shows the list
(there is no "All categories" tab). A page keeps its selection, order and place while another shows; the Clutter
tab returns to the list and leaves the page open. Esc never leaves a page (the user, 2026-12-07): it cancels the
question, or closes the Like box, or the trashings behind the history icon, and otherwise does nothing. There is no
button back to the list either, nor a line of how clicks select (each photo says so on hover; the keys are on their
buttons). Under the page's title, one line says what the grid leaves out: Never trashed (with Change) and the
photos kept before the page opened, "Kept: 12 · Show", as Search and Duplicates do. × closes it and shows the tab before it,
or the list. Every tab of the review tab, and each open category's tab, scrolls in a frame of its own and comes back as far
down as it was left, whatever the others and the header did (the user, 2026-12-05; `ui/scrollFrames.tsx`). The page
itself scrolls only as far as the header: scrolling down over a frame hides the header first, then moves the frame;
scrolling up moves the frame to its top first, then the header comes back, as one gliding scroll without a stop
between them (the wheel over a frame is handled by the page, not the browser). While the wheel moves a frame down, its
pinned bar steps aside over the photos; scrolling up or any key brings it back (not while it asks or says something).
A new tab drops in and glows in the accent colour, and its page slides in, so the opening is seen; the open tabs
slide out from behind Categories with the first page and fold back into it with the last. It is Search's workbench (focus,
viewer, tile sizes, trash queue) on the category's photos:

- **Every photo, nothing folded**, in a **virtualised grid**: only rows near the screen exist on the page,
  thumbnails load as rows come into view (at most 6 at once, a capped cache as in Search), the scrollbar spans
  the whole category. Search uses the same grid (since 0.6.17.6), but still shows 300 results at a time with Show more.
- **Order**: Best first, by default. A sort menu (Best, Least sure, Newest, Oldest) and a key to jump to the end.
  The bar is one row: the selection, the buttons, then the order and the photo size at the far end.
  The **magnifier** after the order's buttons opens the **Like** box in their place (the user, 2026-12-05: it ends
  the other orders, so it replaces them): the cursor goes in it, Enter sorts, × or Esc closes it, emptied, and the
  order before comes back. It sorts by a description, most alike first (a sort, not a filter: similarity has no
  cut-off, so nothing is hidden and left selected). It loads the text model if needed, saying so meanwhile.
- **Selection** works as Search's results do (the user, 2026-12-07; `shared/gridSelection.ts`, which both use):
  every page, clutter and tags too, opens with nothing selected. A click selects just that photo, Ctrl/Cmd-click
  adds or removes one, Shift-click selects a range from the photo last clicked, Ctrl/Cmd+Shift-click adds a range,
  a click on blank space clears; the arrows move the selection (Shift extends it), Home and End select the first
  and last photo. The selection has the plain outline and is only what you're working on.
- **Marked for the trash** is apart from the selection (the user, 2026-12-07: a stray click lost a selection built
  for the trash). **Space** marks the selected photos, or unmarks them when they all are already, as Space toggles
  the trash in Duplicates; a click never unmarks. Space's button is a checkbox of the selection (the user,
  2026-12-07): empty when none of the selected photos is marked, half ticked when some are (Space then marks the
  rest), ticked when all are (Space unmarks them), so a press that only changes photos off screen still shows. The
  same checkbox is in Search and, for the outlined photos, in Duplicates. A marked photo is framed in red, as in Duplicates, with a small
  "Trash" label on it, and can be selected too. Only photos that can be trashed from here are marked; one kept
  (K) is unmarked. Marks last while the page's tab is open; after a trashing none are left. There is no green:
  nothing is marked "keep". The bar: "1,047 photos · 127 protected", and how many are marked is on the Trash button,
  "D · Trash marked (920)", as in Search; it is only a red outline, so it doesn't look like a toggle that is on.
  (Before, clutter and tags opened with every photo selected and a click set one aside; then for a day the
  selection itself was what D trashed.)
- **Keys**: Space mark or unmark the selected photos, D trash the marked ones (asking first), A select all
  (trashable photos, or none when all are), K keep the selected photos, as in Search otherwise. In the viewer,
  Space marks or unmarks the photo shown, and K keeps it. **No Z**: every action here is a visible toggle or a confirmed trashing.
- **Captions**: tag badges on a category's tiles, the category on a tag's tiles. The viewer shows the photo's
  **closest match**, the one description it matched best ("Closest match: a product on a shop shelf").

### Protected photos

Every photo shows, protected or not. "Protected" means protected by the current protection settings, which are
the only say:

- A protected photo is greyed out with a lock; hovering over it says why ("In an album", "Favourite"…).
- Clicking it selects it (so K can keep it) and a message says why it can't be trashed and how: *"This photo
  is protected because it's in an album. To trash it, turn off album protection in Settings."* with **Open
  Settings**. Protected photos are never marked, and D trashes only the marked photos that can still be trashed;
  the question says how many marked ones stay because they became protected since.
- A takes trashable photos only. Photos of unknown status get the same treatment, with their own wording; they
  are never trashable.
- With a protection switched off, those photos are ordinary photos everywhere.

### Keep

One "keep" for the whole app (the user, 2026-12-08): **Kept by you** is a protection, like a favourite, that no
setting turns off. A kept photo is never offered for the trash in any tab, and the trash queue checks it again just
before it trashes (`shared/kept.ts`, `KEPT_BY_YOU` in the shared rules). It replaced **Doesn’t belong** (H), which hid
a photo from one category only, so Duplicates could still trash the copy a user had set aside here.

- On every page, K keeps the selected photos: one photo at once, several after a question ("Keep 12 photos? They
  won’t be offered for the trash again, in any tab. Nothing is trashed."). They leave the selection and the marks,
  and stay on screen locked, with a **Kept by you** label, until the page is left. Selected again (all of them
  kept), K stops keeping them. Protected photos can be kept too. In the viewer, K keeps or stops keeping the photo
  shown.
- Clicking a kept photo says so, with **Stop keeping**: "You kept this photo, so it is never trashed." A copy kept
  because the others of its moment were trashed in Duplicates adds "It’s the last copy left of this moment."
- Next visit, kept photos are left out of the page, its fold and its tags. "Kept: 12 · Show" brings them back,
  together at the top, labelled, each with a way to stop keeping it.
- Kept photos are worked out, not stored apart: the latest of these per photo wins, a keep at a tie. Duplicates'
  **Keep these** (every photo of the group), a Duplicates approval (the copies left behind), K and Stop keeping
  here or in Duplicates (the choices store's `keep` and `unkeep`), and the photos marked Doesn’t belong before
  2026-12-08 (still set aside in some category). Undoing a Duplicates decision takes back the keeps it made.
- Search leaves kept photos out of its results; its H still only hides a result until the next search.

### Trashing

D opens a confirm. Each line shows only when it applies:

1. *"Trash 920 photos from Products? They stay in Google Photos' trash for 30 days, and you can restore them
   from here."*
2. If the least sure were never on screen: *"You haven't looked at the least sure ones yet."* with **[Show
   them]** (jumps to the end) and **[Trash anyway]**.
3. On a keep or neutral page: a caution that people usually keep these (keep) or don't usually trash them
   (neutral).
4. When a protection is switched off: *"Includes 40 photos in albums (album protection is off)."*

After confirming, the message stays up with **Undo** (cancels what hasn't been sent, restores what has: the
same code as Search's Z). The photos come back on the page at once, not selected (nothing is after a trashing, as in Search); any already in Google
Photos' trash are restored in the background. Every open page follows trashings and undos from anywhere.

## Trash history and restoring

Every trashing is a batch with its own **Restore**, for 30 days, until Google empties its trash; later batches
never push it out. The records already exist: each trashed photo is a job in the trash queue's store
(`duplicates/reviewStore.ts`), tied to its decision.

- **Restore brings back everything that batch trashed**, even photos trashed again later: bringing back too much
  is the safe direction, and the rule is predictable. Results are read back from the trash ("812 restored · 108
  no longer in the trash").
- A restored photo comes back as an ordinary photo: in its category after the next scan, like the
  rest. Nothing is recorded as kept.
- **Recently trashed**, behind a history icon (a clock with an arrow turning back) at the top right of the list
  (the user, 2026-12-07; a fold at the top of the list before that): every batch from this tab that Google
  still keeps (30 days), newest first, each named after its category or tag, with Restore. It is the first step of
  the app-wide page below, and the one place to find a trashing whatever the categories' counts do. A category
  trashed empty leaves the list; its batches are here. A fold with photos left says "· 28 in the trash", and each
  review page has its own "Trashed from here" behind the same icon at the top right of its head. The icon carries
  how many trashings can still be restored, says the rest on hover, and is not there while nothing was trashed; a
  click opens the list below the head, × or a second click closes it. The arrow keys pass it by. A batch that can no longer be restored
  (undone, or past its 30 days) is a grey line, quieter than the ones with Restore, here and in every "Trashed
  from here".
- A batch keeps the category's name at the time. After 30 days its Restore disappears; its records stay in the
  choices store until the user erases Photo Cleaner's data.
- Trashed photos leave the library at the next scan; their fingerprints stay, so restored photos aren't
  analysed again.

## Every tab updates at once

A trash or restore in any tab (Duplicates, Categories, Search, the trash history) updates every other tab
immediately: counts, grids, folds and history. The tab is driven by the shared trash queue and the choices
store, and `test/app/screens.test.tsx` gets a test that trashes in one tab and checks another.

## The choices store

One generic store for what users choose about photos, not a table per feature (one `DB_VERSION` bump, per
`AGENTS.md`):

- one record per choice: photo key, kind (`keep`, `unkeep`, `trashed`; `setAside` and `putBack` from before Keep), time, and a `context` JSON (at least the
  category or tag, the list's version, where it was chosen: review page, fold preview). Each kind has a typed
  context in the code.
- **Append-only**: choosing again adds a record; the current state is the latest record per photo and category.
- Local only, erased with "Erase Photo Cleaner's data".

## Feedback to the developer

- **First version: usage events** (opted-in installations only, allowlisted fields, never keys): per category
  reviewed, its size, how many were kept and trashed, where the kept ones sat (least sure 10%, middle,
  near the top), and whether the confirm's [Show them] or [Trash anyway] was chosen.
- **Next: "Report this photo"** on a kept photo: a prefilled GitHub issue or email the user reads before
  sending (the category, how sure we were, the photo's score against each description: our numbers and our
  texts, nothing of the photo), and an "import a report" box on the developer page that replays it against the
  current list. Fingerprints are never sent.

## Working the categories out

- The shipped list carries its descriptions' fingerprints, exported by the developer page with the list, so
  users never load the text model for categories. Matching every analysed photo against them takes seconds.
- Results are saved and worked out again only when the analysis changes or an update ships a new list.
- They are worked out as soon as the review tab is open, on whichever tab (2026-12-07: the user shouldn't have to
  click Clutter to get them started), but only while no library scan or analysis runs or is about to start: the
  sorting takes the processor for seconds, and Chrome runs the extension's pages, the background page included, in
  one process. Opening Clutter itself starts them at once, whatever runs.
- Shipped settings as in `STARTING_AXIS_SETTINGS` (trips, pooling, leads), the face vote on since 2026-12-05 (the
  user: ship what the developer page was tuned with). The analysis looks for faces in every photo with the
  developer page's face model and preview size (`ai/faceModel.ts`, 640 px), and keeps them (the `faces` store, boxes
  and certainties only); a photo is sorted once its fingerprint and its faces are in. A library analysed before then
  gets its faces at the next **Check for new photos**, without fingerprinting anything again.

## Built in this order

1. The tab: list page, review pages, Keep (Doesn’t belong at first), the choices store, the confirm and its Undo, "Trashed from
   here" with Restore, usage events, the virtualised grid (Search too), the lab's export of description
   fingerprints and its Hard to say split.
2. **Storage per fold**, optional and in the background: once the list is up, each clutter fold fetches its
   photos' sizes and whether they count against storage (a read-only request GPTK parses as `size` and
   `takesUpSpace`, `vendor/gptk/src/api/parser.ts`), with a small progress indicator, interruptible, never
   holding anything up. Old "high quality" uploads free nothing, and the fold says so. A new Google request:
   `PROTOCOL` handling as for the others.
3. **Recently trashed**, one page for the whole app, linked from every tab's bar: every batch from Categories,
   Search sweeps ("Search: *parking tickets* · 40") and Duplicates (grouped per day), each with Restore.
4. **Report this photo** and the lab's import.

Manual checks: `docs/extension-manual-checks.md` section 5a (the virtualised grid's feel on a large library, the
tabs updating each other) and 5b item 8 (restore read back from Google's trash).
