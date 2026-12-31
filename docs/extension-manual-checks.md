# Browser extension: checks by hand

`npm run full` tests the rules, the stores and that every page draws. These are the things only a
real Chrome with a real Google Photos account can show. Go through the parts a change touches;
go through all of it before a release.

Each step says what you should see. Anything else is a bug: note what you did and what you saw,
and copy the console (right-click the page → Inspect → Console).

## Before you start

- Build: `cd extension && npm run kotlin && npm run build`. For a release, download
  `photo-cleaner-<version>.zip` from GitHub Releases instead and unzip it (see
  [chrome-web-store.md](chrome-web-store.md)).
- `chrome://extensions` → Developer mode → **Load unpacked** → `extension\dist-app` (or the unzipped
  release). If it is already loaded, press ↻ on it, then reload every Google Photos tab.
- photos.google.com open in one tab, signed in. A library of a few hundred photos is quick; the
  real library (about 19,000) is the speed and stamina test.

## 1. Opening it

1. Toolbar icon → popup: the account's email, the Scan card, then one button: **Open in tab ↗** (or
   **Review my photos ↗** once groups are waiting or the analysis has finished). Texts are comfortably readable (not tiny). Nothing of Photo
   Cleaner's is drawn on Google's page, and Chrome's side panel menu doesn't list it.
2. **Open in tab**: the review tab opens on **Scan** the first time, with the heading "Photo Cleaner",
   the account's email, and the tabs **Scan**, **Duplicates**, **Clutter**, **Search** and
   **Settings**. Afterwards it opens on the tab last open there; with the review tab already open,
   it only brings that tab forward, as it was.
3. With groups waiting, the popup's button says **Review my photos** and opens
   **Duplicates**. With the review tab already open on another tab, and a few photos selected in
   Duplicates: the button brings that tab forward and switches it to Duplicates without reloading
   (the selection and the place in the list are still there).
4. Close the Photos tab, open the popup: it says Photo Cleaner works inside Google Photos and offers
   **Open Google Photos**. Click it: the popup stays, says "Opening Google Photos…" while a Photos tab
   loads behind it, then shows the account and **Scan library**. One tab opens, not two.
5. The same while signed out of Google: Google's sign-in page (or the signed-out Google Photos page) comes forward
   once it has loaded, and the popup closes. Sign in, open the popup again: it shows the account.
6. The review tab's **Open Google Photos** ↗ brings the open Photos tab forward, also from another window; with none
   open, a new one opens in front.
7. Reload the extension (↻) with a Photos tab open, without reloading that tab, then open the popup:
   within a few seconds it shows the account; "Looking for Google Photos…" never stays longer than
   about 5 s. Without an account it says why and offers **Open Google Photos**.
8. Two Photos tabs, the one used last put to sleep (`chrome://discards` → Discard) and the other
   awake, with some other tab active: the popup shows the awake tab's account. With every Photos tab asleep, it says the tab is asleep and
   **Open Google Photos** wakes it.

## 2. Scan

1. Before starting, the popup and Scan tab show two numbered sections: **Read your library**
   and **Analyse photos**. **Full speed** is in the second section and can already be chosen.
   **Scan library** starts step 1: it counts entries and says how far back it has got, while step 2
   says **Up next**. The review tab's browser tab shows a spinning ring as its icon.
2. **Pause**, then **Resume**: it carries on where it stopped, not from the start. Both buttons
   stay at the top of the Scan card. Step 2 says **Paused** until resumed, then **In progress**.
3. Close the Google Photos tab while it scans: it pauses, saying Google Photos was closed, and the
   warning has an **Open Google Photos** button (in step 1 or step 2, whichever was running). Press
   it: Google Photos opens (same account) and the scan carries on by itself within a few seconds.
   Opening photos.google.com yourself does the same.
4. Switch the Photos tab to another Google account: the scan pauses and says it's a different
   account. Switch back and resume.
5. Step 1 says **Complete** and its **Protection details** can be opened immediately, while step 2
   runs automatically. The first time, the AI model downloads (a bar), then the speed check, then
   "Analysing photos", immediately followed by detail (140 or 70), then progress ("Analysed: 1,200 of
   17,368 photos"), photos per second and time left, all in step 2.
   **Full speed** keeps the earlier choice and changes the pace. Check the two sections in the
   narrow popup as well as the review tab; their labels and counts stay readable.
6. When it's done: "Scan (done)", "Scan complete", the tab icon goes back to the normal one,
   and both steps say **Complete**. **Protection details** stays under step 1, with space above
   **Copy report**; detail and **Full speed** stay under step 2. Open the report: its heading is
   larger than its body text, with a separate background, border and footer. Check it in light
   and dark mode and at the popup's narrow width; fold it again to get back to the short summary.
   Bookmark the review tab beforehand (Ctrl+D) and watch the bookmark during the next scan: while
   the ring turns, the tab's address carries "scanning" and the bookmark's icon stays still, with no
   flicker. When the scan ends, "scanning" leaves the address without the tab reloading, and the
   bookmark still opens the review tab. **Open in tab ↗** from the popup during the scan
   brings the same tab forward, without reloading it.
7. **Check for new photos**: it reads the photo list again but only analyses photos that are new;
   with none new it finishes quickly.
   The first time after updating to 0.5.336 or later, it looks for faces in every photo already
   analysed ("Analysed: 0 of 17,368 photos" climbing faster than a first analysis; no model download,
   no speed check). The faces load the face model from the extension's own files (`face/`): no
   error in the background page's console, and the next check finds nothing to do.
   With the analysis paused and the photo list more than a day old (pause it, then set the
   computer's clock a day ahead, or wait), the button says **Check for new photos** instead of
   Resume, and step 1's warning says the analysis carries on afterwards, with the same button
   beside it. Press it: step 1 reads the list
   again, then step 2 carries on without redoing photos already analysed.
   With the photo list more than a day old, Duplicates still shows its groups with a notice that
   photos you trash wait for a check for new photos. **F**, **S** and **D** work; after **D** the
   Scan tab shows a check running that nobody pressed, the banner above the tabs says
   "Checking for new photos before moving N photos to the trash. Keep Google Photos open…", and the
   photos reach Google Photos' trash only once the check is done (then the banner goes).
   Within a day of the last full read, **Check for new photos** is a quick refresh: it reads album
   contents again only for albums that changed. Add a photo to one album, and in another swap a photo
   for a different one (the count stays the same), then press it: Copy diagnostics shows
   "Quick refresh: N unchanged albums carried over" for that run, and with album protection on, both
   new photos are protected. Once the last full read is a day old (set the clock ahead), the run says
   "Full read" and is followed by a "Quick refresh check" whose **MISSED** is 0.
   Trashing rests on the full read, not the quick refresh: do a full read, a quick refresh a few
   hours later, then set the clock to a day after the full read. The Scan tab says "Scan out of
   date" ("your albums were last read in full more than a day ago"), although it was checked that
   day; Duplicates, Search and Clutter queue what you trash, and the trash queue starts **Check for
   new photos** (a full read now) itself and sends nothing until it has run.
   With a few new photos taken since the last check, the analysis after it uses the scan's photo list:
   in Copy diagnostics its run says "reading the library 0 s" and takes seconds, not the half minute
   a second read of the library took. The scan's preview links expire: pause the analysis of a large
   batch (or a first analysis) and resume it hours later, the next day if you can. It goes on without
   "Google Photos stopped sending photo previews" and without photos counted as failed, its run
   showing some time "reading the library" (fresh links).
8. Note the speed (photos per second) and how long the full library took. Before a release, add a row to
   [speed-log.md](speed-log.md) for your computer (photos a second and the "Per photo (ms)"
   line, at full speed, after 10 minutes or more). More than 10% slower than its last row: find out why
   before releasing.
   On a long analysis (an hour or more, thousands of photos), the background page's memory stays flat:
   in the browser's task manager (Shift+Esc) the extension's "Photo Cleaner" background page and its
   worker stay at about the same memory after the first few minutes, and Copy diagnostics shows no
   "The face model failed: RangeError: Array buffer allocation failed" (0.6.16 kept about 2 MB of
   previews a photo and ran out after about 7,600 photos).
9. Copy diagnostics (review tab, Settings, the card above the version): under **Recent runs** there is one
   entry for the library read (pages and time per listing) and one for the analysis (photos done,
   where the time went, detail, full speed, the graphics card). The times roughly match what you
   noted above. An analysis still running shows "running" and is updated every 30 seconds.
10. With an album that doesn't match Google's count (or can't be read), the warning names it ("No
   photo can be trashed: 1 album doesn't match Google's count"), step 1 offers Copy diagnostics,
   and its Protection section has an "Album issue" line with the numbers but no album name.
11. Check for new photos on opening. With a finished scan, set the computer's clock 18 hours past its
   last full read (Copy diagnostics: the run's "Full read"), Google Photos open. Open the popup: the
   Scan card shows a scan running that nobody pressed, with its Full speed switch as you left it; Copy
   diagnostics says "started by itself on opening". It reads every album (its run says "Full read"). With
   a few new photos, the analysis follows by itself at the speed the switch says: with Full speed off it
   waits on battery and slows down while you use the computer; ticking it there speeds it up. Open the popup again at once: nothing new starts. With the
   clock only 17 hours on, nothing starts. Close the Google Photos tab, then open the review tab:
   nothing starts until Google Photos is open again. In Settings, set **Checking for new photos** to
   1, add 2 photos to Google Photos and repeat: the scan finishes and step 2 stays as it was; Clutter
   and Duplicates say 2 photos aren't analysed yet, and **Check for new photos** analyses them.

### 2a. The status bar (along the bottom of the review tab)

It says what runs in the background, from any tab, and slides away when nothing does. Its only buttons are the
arrows that step through its lines.

1. Before any scan, and with nothing running: no bar. Start a scan: it slides up and says **Reading your library · back to
   <month year>**, the date going further back as the library is read. The page's bottom (the last photos of a tab, the toast
   of a Keep or a trashing) stays above it. Scroll a tab to its end: its last row is fully visible above the bar.
2. While the AI loads: **Getting the AI ready**; then **Analysing your photos · back to <month year>**, the date going back as
   photos are analysed (the newest first). The date is of the photos analysed in this run, so "Check for new photos" that finds a
   few new photos never says "back to" some year in the past; a run of under 1,000 new photos says nothing in the bar. The bar never changes on a timer, only when
   there is news: a job that starts (a Clutter sorting during the analysis) is shown, and when it ends the bar goes back to the one before.
   With more than one line there are dots and an arrow on each side of them (**‹ • • ›**). Click an arrow: the next or previous
   line shows, around the ends, and stays until there is news. With one line there are no dots or arrows. Narrow the window: the dots go, the arrows stay, and a long line ends in "…".
3. During the analysis, at about every 10% (never under 1,000 photos): **Sorting new photos into Clutter**, then **Found N new
   clutter photos** once, for 4 seconds, wherever the pointer is, then it is gone, with its dot: the
   arrows don't bring it back. (The first sorting after the page opens says **Sorting your
   photos into Clutter** and no find: it only counts the clutter there was already. Reload the page: no **Found…**.) Only clutter counts: photos of the categories to keep are not in N. The find is said only once the
   Clutter tab exists (it comes with a category of 200 or more photos, and its banner says so): before that the bar
   says only "Sorting…". Opening the Clutter tab yourself shows no "Sorting…" line in the bar, though the find is said.
   The work lines turn a small spinner; the find has none (it is a result) and a soft glow rises behind it and settles
   (with reduced motion: a faint steady glow).
4. Pause the scan or analysis: the bar goes, and the Scan tab says Paused. Resume: it comes back.
5. Queue some photos for the trash (Duplicates, Clutter or Search) with the scan out of date: a second row, always there
   (the arrows don't reach it), says **Checking for new photos, then moving N photos to the trash**, then **Moving N photos to the
   trash** (then "120 of 400" as they go), and goes once they are in the trash. A thin bar under that row fills with the
   share moved, and moves back and forth while it waits on a scan or a check (no bar while trashing is paused). While a scan runs it says **Waiting for the
   scan to finish, then moving N photos to the trash**. With the pause switch on (8a): **Trashing is paused for now**.
6. A photo viewer or a dialog with a dimmed backdrop covers the bar; closing it shows the bar again. With reduced motion
   on in the system, the bar fades in and out without sliding.

## 3. Protection choices

From here on, approving moves photos to Google Photos' trash: use photos you don't mind losing.

1. In the review tab's Settings (the gear at the end of the tabs), untick **favourites**. The line under Scan, Duplicates and Search no longer names favourites; the popup shows the change without a reload;
   Protection details count favourites as eligible.
2. Tick it again. Duplicates and Search no longer offer favourites.
3. With favourites unticked, approve a favourite for the trash: the trash queue line counts it in the
   trash within a few seconds, since approved photos are sent at once. **Z** brings it
   back. (A photo re-protected while still queued is blocked; that is tested automatically, because
   by hand there is no time to tick the box before it is sent.)

## 4. Duplicates

1. The first group shows with its first photo focused, without pressing anything. Previews load;
   a missing preview says why underneath. Every photo but the keeper says once how close it is to the
   keeper, in words (**Practically identical**, **Very close** or **Similar, check it**), with the exact
   "% similar" after them, small and grey; its reasons don't repeat it. The line above the group says
   where each word starts.
2. Arrows move the focus. Holding an arrow, after a short wait, slides along the row or column and
   stops at the end without bouncing. Tapping an arrow at an edge bounces the photo once. Down on
   the bottom row stays in its column. **Shift+Arrow** extends or shrinks the outlined range.
3. **A** (**Select all photos**) outlines the whole group (every photo bounces); **A** again returns
   to one outline. A plain click outlines just that photo and toggles it between TRASH and KEEP.
   **Ctrl/Cmd-click** adds or removes a photo without changing any TRASH or KEEP mark (the last one
   stays); **Shift-click** outlines a range from the photo last clicked without changing the marks.
   **Space** then toggles all outlined photos together. Its button is second, beside **Trash marked**: a
   checkbox, empty, half ticked or ticked as none, some or all of the outlined photos that can go are for the trash.
   Clicking blank, non-interactive space in the tab removes every outline without changing TRASH or KEEP.
4. **D** trashes the selection, **K** keeps the photos (**K · Keep these**: every photo of the group, kept by you
   in every tab), **S** skips (**S · Skip for now**: the group comes back at the end). **F** does nothing. **Z** undoes, with a spinner while it works.
4a. **Kept by you.** Approve a group with **D**: the copy left behind is kept (open it in Clutter or Search: it is
   not offered). Keep a photo in Clutter that is also in a Duplicates group: there it is **KEEP · kept by you** with
   **Protected: kept by you**; click it: "You kept this photo, so it is never trashed." with **Stop keeping**, which
   makes it selectable again (not selected) in this tab and offered again in Clutter and Search.
4b. **Months.** Above the group: the month being reviewed, **December 2026 ▾ 9 to go**, with a bar of how much is done; it
   stays in sight in a long group. Its name is a button (**December 2026 ▾**; **All months ▾** while a celebration shows) that opens a map of the library over the photos: a row per year,
   newest first. A number is groups to go (the more, the stronger the colour): click it to go there. A green ✓ is a month reviewed,
   a dot has no duplicates, … is not all analysed yet, empty has no photos: these can't be clicked. The month being reviewed is
   outlined. Esc or a click beside the map closes it, and no other key acts behind it. A long library scrolls inside the map.
   Within a month the largest groups come first.
4c. Decide the last group of a month: **December 2026 is clean!**, a tick with sparks, how many groups were reviewed, and
   **Enter · Carry on with November 2026 · 31 groups**. D, K and S do nothing there but say to press Enter. **Z** brings the last group
   back. Finishing a year's last month is the same but bigger (**2026 is clean!**). With reduced motion on in the system
   nothing moves. A month with a skipped group is not clean. Once the photos are in the trash and new photos were checked for, the
   bar has not gone back.
4d. **Trashed from Duplicates.** Once something was trashed here, a clock shows at the far right of the month's line. It opens a list by
   the month the photos were taken, under their year (only the newest unfolded), each with how many photos and until when they can be
   restored. **Restore** (or **Restore year**) asks first, then brings back everything trashed from there: the photos are in Google Photos
   again, their groups to review again, and the month loses its ✓. Groups kept with K stay decided. Esc or a click beside it
   closes the list, and no other key acts behind it.
5. In a long group scrolled down, the next long group brings its top row into view without opening
   the folded toolbars.
6. Switch to Scan and back: the groups are still there, not rebuilt.
7. **Enter** opens the large viewer; arrows go through the group; **Esc** closes it. Beside a photo
   other than the keeper it says how close it is to the keeper ("Very close to the keeper") and,
   small and grey, the exact "% similar"; nothing for the keeper.
8. In the viewer, **R** (or **Rotate right**) turns the photo a quarter clockwise and **Rotate left**
   turns it back, with a note that it is for viewing only. A photo turned on its side fits the
   screen without being cut off. Step to another photo and back: it is still turned. Open the photo
   in Google Photos: it is not turned there.
9. **−** and **+** (keys or buttons) make the photos smaller and larger; the outlined photo stays
   in view and larger photos sharpen after a moment. Reload the tab: the size is kept.
10. Right-click a photo: Chrome's usual image menu items are unchanged and **Stats for nerds** is
    also present (Chrome chooses its position). Open it: the dialog names the model and dimensions,
    shows the quality measurements and the complete embedding vector. **Esc**, × and the dark area
    close it. Repeat on another Duplicates photo, a Search result and a large-viewer photo; each shows
    that photo's vector.

## 5. Search

1. Type a description (e.g. "food", "receipt") → **Search**. The first time, the description
   model downloads (a bar). Results appear best match first; protected photos never appear.
2. Select a few → **M** (more like these): they show as + examples and the results change.
   **L** (less like these) shows − examples and drops look-alikes. Removing an example works.
   **Start over** clears everything.
   A plain click selects just one photo (clicking it again keeps it selected); **Ctrl/Cmd-click**
   adds or removes a photo (a removed one loses its outline), **Shift-click** selects a range from
   the photo last clicked. The arrows move a single selected photo; **Shift+Arrow** extends or
   shrinks a range. Clicking blank, non-interactive space in the tab clears the selection. **A** selects all,
   and again clears. Only selected photos have the thin outline. **Space** marks them for the trash
   (a red frame with **Trash** on it; **D · Trash marked (3)** counts them), and again unmarks them; a
   click elsewhere keeps the marks. **D** asks about the marked ones only. With the library scan more than a day old, searching still works
   and **D** queues the photos; they wait for the check for new photos the queue starts (the banner says so).
3. **D** asks to confirm; **Enter** moves them to the trash queue, **Esc** cancels.
   **Z** undoes it.
4. From Duplicates, **Search more like these** opens Search with that group as examples.
5. **M** keeps the selected photos selected. **−** / **+** and the viewer's rotate work as in
   Duplicates (section 4, items 8 and 9).
6. **Hide from results** / **H**: one selected photo disappears immediately; with several selected,
   a question gives the count and says nothing will be trashed. **Esc** / **Cancel** keeps them;
   **Enter** / **Hide from results** confirms. Each photo's top-right **×** (shown on hover) hides just that result
   immediately, leaving other selections alone. The trash queue and Google Photos stay unchanged.
   Sorting, **Show more**, More/Less like refinements, and switching tabs keep those photos hidden.
   A fresh **Search**, **Search more like these** from Duplicates, or **Start over** brings them back.
7. In Search's large viewer, selection says **Selected** / **Not selected**, and **Space** toggles
   selection. **H** hides one selection immediately and keeps a remaining photo in the viewer;
   several selections close the viewer to ask for confirmation. Hiding all results leaves an empty
   grid without an error. **H** does nothing while typing in the search field or while another tab
   is active; **Delete** and **Backspace** never hide or trash results.

## 5a. Clutter (the Categories tab)

1. Open **Clutter** after an analysis. The first visit (until the shipped fingerprints file exists) says it is
   getting the categories ready, then sorting; the list then shows **Probably clutter** (largest first, small ones
   under **A few more**), the tag chips, and **You also have a lot of these** with **Hard to say** last. With part of
   the library still being analysed (faces included) it says how many are sorted and points to **Check for new
   photos**. Once the faces are in, compare People (and a few other categories) with the developer page on the
   same library and the shipped settings: a category's photos plus its protected or unknown on the page make the tab's count, less any kept or already in the trash queue.
2. **↑ ↓** move between folds (held, they slide), **Enter** / **→** open one, **←** closes it. An open fold shows its
   surest photos and its least sure; clicking one does nothing (no pointer cursor), and **R** does nothing either. Its
   **Review** button opens the review page in a tab in the
   main tab row, after **Clutter ›**: a pill per page open, staying there on every main tab; a click on one from Duplicates or Search opens Clutter on that page, and **Clutter** itself shows the list. Open two categories, select or keep on one, switch: each
   comes back as left. Each tab, here and in the main tabs, scrolls in its own frame (its scrollbar at the window's
   edge): scroll one page to the bottom, open another, come back: still at the bottom, whatever the header did.
   Scrolling down over the photos hides the header first, then the photos move; scrolling up brings the photos to
   their top first, then the header, each as one smooth scroll with no stop in between (mouse wheel and touchpad). **Review** opens a new tab at its top (the tab drops in with a purple glow, the page
   slides in). Check that a photo outlined at the left edge isn't cut off, the bars stay pinned at the top of the
   frame, and arrow keys bring the outlined photo into view in the frame. The open tabs slide out
   from behind **Clutter** with the first category, and fold back into it when the last one closes. The
   page's bar and the outlined photo stay clear of the tabs while scrolling. **×** closes a page. Each bar (here, in
   Search and in Duplicates) is one row at a normal window width; wheeling down over the photos makes it step
   aside, wheeling up or pressing any key brings it back, and a question (D) or the trashed banner keeps it shown.
   The magnifier after Best / Least sure / Newest / Oldest grows into the Like box with the cursor in it; Enter
   sorts, Esc or × closes it and the order before comes back.
3. On a large category (thousands of photos), scroll the review page from top to bottom and back: it stays
   smooth, thumbnails arrive as rows come near, and the scrollbar spans every photo. **End** jumps to the least
   sure; the outline never hides under the pinned bar. **−** / **+** change the size and keep the outline in view.
4. Every page, clutter and tags too, opens with nothing selected, and selects as Search does: a click selects one
   photo (the plain outline), Ctrl/Cmd-click adds or removes one, Shift-click and Shift+arrows select a range,
   Ctrl/Cmd+Shift-click adds another range, a click on blank space clears, **A** selects every photo that can be
   trashed. **Space** marks the selected photos for the trash (a red frame with a **Trash** label; **D · Trash
   marked (N)** counts them; a protected one isn't marked and says why), and again unmarks them; clicking elsewhere
   keeps the marks. Space's button is a checkbox: select marked and unmarked photos together and it is half ticked;
   Space (or a click on it) marks the rest and ticks it. **K** on a selected photo keeps it (locked, with a
   **Kept by you** label; hover says why); on several it asks first ("Keep these photos?"); selected again, **K**
   stops keeping it. **H** does nothing here. Protected photos are grey with a lock and a click says why, with
   **Open Settings**; a kept one says "You kept this photo…" with **Stop keeping**. **D** trashes only the marked
   photos. Leave and come back: the kept photo is left out, counted in the fold ("· 1 kept"), and "Kept: 1 · Show"
   brings it back, at the top. Then open Duplicates and Search: the kept photo is protected there too.
5. In the viewer, Space marks the photo shown for the trash or unmarks it ("Marked for the trash").
6. **D** before scrolling to the end says you haven't looked at the least sure ones: **Show them** jumps there.
7. While a Categories page is open, trash from Search or Duplicates in the same review tab: the photos leave the
   Categories page and its fold at once. Trash from Categories: Duplicates' groups and Search's results lose them.

## 5b. Real trashing (Google Photos changes: start small)

Use photos you don't mind losing, a few at first. Everything trashed stays in Google Photos' trash
for 30 days.

1. Approve a group of 2–3 photos. Within a few seconds the queue line counts them in the trash, and
   Google Photos' **Trash** shows them (reload it). Nothing else is there that you didn't approve.
2. **Z**: the line counts them restored, and they are back in Google Photos (reload), in their albums
   as before, not in the trash.
3. Search: select 2 photos, **D**: the question says they go to Google Photos' trash; **Enter**: they
   appear in Google Photos' trash.
4. Approve a group, then close the review tab at once, leaving Google Photos open: the photos still
   reach Google Photos' trash. Open the review tab again: its queue line has the confirmed count.
5. Approve a group, then close the Google Photos tab at once: the queue line says it is waiting for
   Google Photos; reopen it: the photos are trashed, once (not twice, nothing else).
6. Approve groups quickly (D, D, D…): the line's queued count rises, then drains to "in trash".
7. Approve a few groups quickly, then quit Chrome at once (close every window). Open Chrome and
   Google Photos again, without opening the review tab: the photos still waiting reach Google
   Photos' trash, each once. Open the review tab: its queue line has the confirmed count.
8. Categories: trash 2–3 photos from a category (**D**, **Enter**): they appear in Google Photos' trash. **Undo**
   brings them back. Trash again: the history icon (a clock with an arrow turning back) appears at the top right of
   the page, with **1**; hovering says how many trashings and photos can be restored, and a click lists the batch
   with its date. **Esc** closes the list, and a second **Esc** leaves the page as it is. Click the **Clutter** tab:
   the list's own history icon, **Recently trashed**, lists each trashing (named after its category or tag, newest
   first) with Restore. **Restore** brings it back to the library (reload Google Photos), the line then counts them
   restored, read back from the trash, in grey, and the icon loses its number. Trash every photo of a small category and close its tab: it leaves the list,
   and its trashing is still in Recently trashed.
9. A photo saved from someone else (partner sharing, or from a shared album you've left), in no
   album: it is offered like your own. Trash it: it appears in Google Photos' trash; **Z** brings it
   back to the library. The person who shared it still has their copy (ask them, or check that the
   shared album or partner's library still shows it).
10. Emptied trash: trash 2 photos you don't mind losing (Search, **D**, **Enter**), wait until they are in Google
    Photos' trash, then empty Google Photos' trash there. Undo them (**Z** in Search, or Restore in Clutter): the
    banner above the tabs says the 2 photos were deleted for good from Google Photos' trash, so they can't be
    restored; Duplicates' queue line counts them "deleted for good", not restored; the Clutter history line says so
    too. Nothing is tried again (the banner stays; no "trying again"). Then the normal case: trash 2 more, undo them
    without emptying: they count as restored and are back in the library (reload Google Photos).

## 6. Erase Photo Cleaner's data

Automated against the test account (`tools/test-account/erase.mjs`, part of `npm run release-check`): 6.1 to 6.3 and 6a.1 to
6a.3 (Cancel, a second review tab starting over, what each erase empties and keeps, the model's cache), and 6a.5's
first half (a rescan after the AI erase shows the same library, with no model download). By hand still: 6a.4 and the
trash history's Restore in 6a.5, and watching the model download after a full erase.

1. Review tab → Settings → **Erase Photo Cleaner's data from this computer**: the explanation appears with
   **Confirm to erase** and **Cancel**. Cancel: nothing happens.
2. With two review tabs open, confirm: "Erasing…", then every open page starts over;
   the review tab says the data has been erased from this computer. Nothing changes in Google Photos.
3. The Scan says "Not scanned yet", the protection choices are back to all ticked, and the AI
   model downloads again on the next analysis.

### 6a. Erase the AI data, keep my choices

Before: a library scanned and analysed, a few photos kept (Keep in Duplicates and in Clutter), a protection
choice changed from the default, one photo trashed through Photo Cleaner, and (for step 4) a scan or analysis
running.
1. Review tab → Settings: the Erase card says the data is kept only in this browser, that uninstalling deletes
   it and turning Photo Cleaner off keeps it, and offers **Erase the AI data, keep my choices** beside the full erase.
   Click it: the explanation (what goes, what stays, Google Photos not touched, about an hour to get results back)
   appears with **Confirm to erase** and **Cancel**. Cancel: nothing happens.
2. With two review tabs open, confirm: "Erasing…", then every open page starts over; the review tab
   says the AI data has been erased and what was kept. Nothing changes in Google Photos. The review tab's last
   tab and photo size are remembered (unlike after the full erase).
3. The Scan says "Not scanned yet"; Duplicates and Clutter show nothing; the protection choice is as you left it;
   the AI model does not download again. Chrome's DevTools → Application → IndexedDB → photo-cleaner: `items`,
   `fingerprints`, `faces`, `albums` and `analysisSettings` are empty; `decisions`, `choices`, `trashJobs` and `preferences` are not.
4. Erase while a scan or an analysis runs: it stops (the background page closes), and nothing resumes it.
5. Scan and analyse again: the analysis starts with a new speed check (Copy diagnostics gives its time), the photos you kept are not offered (Kept by you), and the photo trashed before can
   still be restored from the Clutter or Duplicates history.

## 7. Updates and interruptions

1. Reload the extension (↻) in the middle of a scan, then reload the Photos tab: the scan can be
   resumed and carries on. It must not say "Stopped by an unexpected error…": a request cut off by
   the reload counts as a hiccup and is tried again.
2. During a scan, `chrome://discards` shows the Photos tab's **Auto Discardable** as ✗ (Memory Saver
   won't put it to sleep); once the scan ends or is paused, and no trashing is queued, it is ✓ again.
   Put it to sleep by hand there (Discard) during a scan: the scan wakes it (reloads it) and carries on.
   The computer stays awake too: plugged in, during a scan or analysis, `powercfg /requests` in a terminal run as
   administrator lists Chrome under SYSTEM (not DISPLAY: the screen may turn off). Within about 15 s of pausing it,
   or of unplugging the charger without Full speed, it is gone. With Windows' sleep timer at a minute or two, a
   scan left alone past it carries on.
3. A database update with an old page still open: load a build with a newer database version while
   an old review tab is open. A message says to reload Google Photos tabs and close other Photo
   Cleaner tabs; after that it carries on by itself.
4. The background page dying mid-scan: `chrome://extensions` → Photo Cleaner → Inspect views
   `engine.html`, and in its console type `close()`. Within about 90 s the Scan card says "Scan not
   responding" with **Restart** and Copy diagnostics; Restart carries on from where it was, and
   Copy diagnostics lists "scan: background page not responding".
5. The background page failing to start (pretended): while a scan runs, type in that console
   `__photoCleanerEngineStarted = false; setTimeout(() => { throw new Error('test') })`. The scan
   pauses with "Photo Cleaner's background work couldn't start…", the background page closes, and
   Copy diagnostics lists "background page: could not start" with "Error: test". Resume carries on.
6. Access to photos.google.com taken away (`shared/siteAccess.ts`). Install a packed or store build if you
   can: an unpacked one never shows the install dialog, but its Site access works the same.
   - During a scan, `chrome://extensions` → Photo Cleaner → Details → **Site access** → "On click", then
     reload the Photos tab. The scan pauses with "Photo Cleaner isn’t allowed to use photos.google.com…" and an
     **Allow access to Google Photos** button; the popup says the same with the same button, never
     "No Google Photos tab is open" or "not responding", and offers no Open Google Photos.
   - Click **Allow access to Google Photos** in the popup: the browser asks; allow. (The popup may close as the
     browser's dialog opens; that's the browser's doing.) Without reloading anything, within a few seconds the
     Photos tab gets the page script and the scan carries on by itself; Site access says "On all sites" or
     "On photos.google.com".
   - Do it again, but refuse in the browser's dialog: nothing changes, and the button is still offered.
   - With photos queued for the trash, take the access away: the trash queue waits, saying so, and sends nothing;
     allowed again, it carries on. Nothing is trashed twice.
 7. Memory across runs, in Firefox (the AI's graphics memory, `embedder.ts` `release`). Note the graphics process's
    memory (Task Manager → Details, or Firefox's about:processes → GPU). Pause and resume the analysis five times,
    a minute of photos each: the graphics process grows by about 0.2 GB a time at most (it grew 0.7 GB a time before
    the page gave its graphics memory back when it closed), and the analysis still starts each time.

## 7a. Freezes and slow previews

What the tests can't do: a real browser's long frames, its "Page Unresponsive" dialog and Exit page
(docs/usage-events.md, "Freezes and slow previews"). Use a big library if you can.

1. **A freeze the page recovers from.** Open the review tab on Search, then its DevTools console
   (F12), and freeze it for 10 s: `const t = Date.now(); while (Date.now() - t < 10000) {}`. Wait
   a few seconds after it thaws, then Settings → Copy diagnostics: "Freezes" lists two for
   `search`: one seen by the page (about 10 s, 1 long frame, "None of this page's scripts ran
   long", as the console's code isn't one of them), one "stopped answering … seen by the service
   worker". In a browser without Long Animation Frames the first says "long tasks" instead.
2. **Exit page.** Freeze it for longer (`60000`); when the browser shows "Page Unresponsive —
   Photo Cleaner", choose **Exit page**. Reopen the review tab and Copy diagnostics: a freeze for
   `search` that "went away still frozen" (Exit page, or closed).
3. **The background page.** During an analysis, `chrome://extensions` → Photo Cleaner → Inspect
   views `engine.html`, and run the same 10 s loop there: Copy diagnostics lists a freeze of
   `engine`, and, if the review tab was in front meanwhile, one for its tab with "None of this
   page's scripts" (they share a process) and one from the service worker.
4. **Hidden pages aren't freezes.** Leave the review tab in a background tab for 10 minutes, and
   put the computer to sleep for a few minutes with it in front: no freeze is listed for it.
5. **Preview timings.** Scroll through Search's results and Clutter's pages, then switch to another
   browser tab: Copy diagnostics lists "Preview loading" lines for each tab, with typical and
   slowest-tenth times and how many were fetched at once.
6. With usage statistics on, the same show in GA's DebugView as `page_froze` (`seen_by` page and
   service_worker) and `preview_speed`, with nothing but fixed codes.

## 8. When Google Photos changes

These can't be triggered on purpose. If they ever appear, the message should say that Photo
Cleaner no longer understands Google Photos' answers, that nothing in your library was changed,
and to check for an update.

1. The stopped step shows a "For support: …" line and a **Copy diagnostics** button, in the popup
   and the review tab, also when the scan stopped before the library was read (for
   example while reading albums).
2. Copy diagnostics, then paste it somewhere: it starts with the extension's version, says where
   the scan stopped, and lists the problem with its request (e.g. `listAlbumsPage (Z5xsfc)`),
   "Gave up at: …" and the structure of Google's answer. Keep it for the fix.
3. Close Chrome, open it again, and open the review tab: the same problem is still under
   **Copy diagnostics** (always there in the review tab's Settings).
4. "What it copies" unfolds to show the same text.
5. If it happens while trashing or restoring, the trash queue stops for that account: its line
   shows the message, nothing more is sent (not even after reloading or restarting Chrome), and the
   photos already waiting stay listed, not counted as trashed.
6. **Signed out, or Google changed something.** In a signed-in Photos tab, open DevTools → Elements and
   check the page has Google's account button, a link starting `https://accounts.google.com/SignOutOptions`
   (the avatar, top right), and in the Console that `document.cookie` lists a `SAPISID` cookie (only its name
   matters): these are the signs `page/rpc.ts` reads. Then sign out in another tab and reload the Photos tab:
   Google sends it away from photos.google.com, and the popup says "Google Photos is signed out" (or that no
   Photos tab is open), never that Google changed something. To see the other answers, in the signed-in tab
   run `delete WIZ_global_data.SNlM0e` in the Console (the page itself keeps working until reloaded): the
   popup says Photo Cleaner no longer understands Google Photos' answers, and Copy diagnostics lists an
   "account check" problem. Reload the tab to undo.

## 8a. Pausing trashing for everyone

Check it with a copy of the switch you control, or on the real website at a quiet time, as it pauses every user.
See [pause-switch.md](pause-switch.md).

1. Set `"pauseTrashing": true` with a message and publish. Approve a photo in Duplicates within five minutes:
   the banner above the tabs says "Trashing is paused for now. *your message* …", on every tab, and the
   photo stays queued; Google Photos' trash doesn't get it. An undo's restore waits too. Scanning and the
   analysis carry on.
2. Set it back to `false` and publish: within about five minutes the photo goes to the trash and the banner
   line goes away.
3. DevTools → Network on the background page (`chrome://extensions` → Photo Cleaner → the offscreen page):
   the request for `status.json?minute=…` carries no cookie and no referrer, and is made only while photos
   wait for the trash.
4. Block `photocleaner.org` (for example in DevTools → Network request blocking) and approve a photo:
   it still goes to the trash, and the console warns that the pause switch could not be read.

## 9. Privacy

1. Look through the console of the review tab, the Photos tab and the service worker
   (`chrome://extensions` → Photo Cleaner → service worker): no photo keys, photo addresses
   (`googleusercontent.com/…`), album titles or tokens.
2. DevTools → Network on the review tab: requests go only to Google Photos (through its tab) and,
   for the AI models, Hugging Face; while photos wait for the trash, the background page also reads
   `status.json` from Photo Cleaner's website (section 8a). In a configured build, only after opting in, the service worker
   may also send the allowlisted usage events directly to Google Analytics (see section 10).
3. Copy diagnostics (review tab, Settings) and read what it copied: no photo or album keys
   (`AF1Qip…`), addresses, album titles, tokens, your email or the account's fingerprint.

## 10. Optional usage statistics

Only a release build sends anything (local builds stay silent unless built with `--usage`). Use a
test Google Analytics property, set up as in [usage reporting setup](usage-events-setup.md). Watch
what is sent in DevTools → Network on the service worker (requests to Google Analytics) and in
Google Analytics' DebugView. The automated tests never contact Google Analytics, so these checks
are the only proof.

1. **When it asks.** Before a scan has finished, the popup and Scan tab don't ask; Settings
   offers the choice even with no account signed in. Erase Photo Cleaner's data, finish a scan:
   the question now appears in the popup and Scan tab. Answer No, close and reopen: the
   answer is kept. Turn it on and off in Settings. Before Yes, and after No, nothing goes to Google
   Analytics.
2. **Kept until the answer.** Do a few things before answering (scan, open the review tab), then
   answer Yes: what you did is sent, with the times it happened, not the time of the answer.
3. **Opening screens.** Open the review tab from the popup: it counts once, when it
   is actually showing, and a click that fails to open it doesn't count as opened. Do it again with
   the review tab already open, and switch between its tabs: switching tabs doesn't count as opening
   a new screen.
4. **Scan and analysis.** Follow a scan through the model download and the analysis. Try a tiny
   library, a Check for new photos with nothing new, Pause and Resume, closing and reopening Google
   Photos, Restart after "Scan not responding", Full speed on and off. After a resume, earlier
   steps aren't sent again. Keeping a page in front for 15 seconds counts as time spent.
5. **Review and Search.** Keep (**K**), Skip for now (**S**) and Trash (**D**) in Duplicates; in Search, a description, More and
   Less examples, selecting, confirming and cancelling. What is sent never contains the words
   searched for, which photos were picked, photo keys, the account or the text of error messages.
6. **Trashing.** Approve a few photos: approving and the photos actually reaching the trash are sent
   as two separate things. Waiting for the queue doesn't send anything new. Also check a photo
   refused because it became protected, an undo before it was sent, and a restore. The safety
   checks in sections 3 and 5b still apply.
7. **Switching off.** Turn it off, or erase, while a scan or a send is in progress: nothing more is
   sent, and turning it on again later starts as a new, unrelated install. After erasing, the
   question comes back.
8. **Before a release.** In Google Analytics, check Realtime, DebugView and the funnels with real
   data (a request leaving the browser doesn't prove it arrived). Check data retention and that
   advertising features are off, and that the privacy page and the store's data-use answers are
   published and match.
