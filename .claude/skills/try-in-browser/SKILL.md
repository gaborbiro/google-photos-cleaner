---
name: try-in-browser
description: Open this checkout's build of Photo Cleaner in a browser of its own (Microsoft Edge), side by side with other branches' builds, each with its own data and lab folder. Use when the user asks to try, test, open, launch or see the extension (or "my/your build", "this branch") in the browser, or to reload it there after a change.
---

# Try this checkout's build in its own browser

Each checkout (the main one, and every `.claude/worktrees/<name>`) gets its own Edge instance with its own
data folder (`~/PhotoCleaner-browsers/<name>`, or `$PHOTO_CLEANER_BROWSERS/<name>`), with this checkout's
`extension/dist-app` loaded. Several can be open at once, beside the user's own Chrome. The script is
`extension/scripts/tryInBrowser.mjs`; read its header if something below doesn't fit.

## Steps

1. Build, raising the version's fourth part first as `AGENTS.md` says (a docs-only or text tweak may use
   `npm run build`; otherwise `npm run full`), from `extension/`.
2. Run `npm run try` from `extension/`. You run it; don't ask the user to. It:
   - closes this checkout's browser if it is open (so the new build loads), then opens it at Google Photos;
   - the first time in a worktree, copies the main checkout's browser (signed in, with its scan and analysis).
3. Tell the user, in one or two lines, which window it is: the review tab's title starts with the worktree's
   name, and Settings shows `v<version> · local build · <worktree>`.

## When it stops

Report the script's message to the user plainly; don't work around it.
- **"The "main" browser is open"**: copying needs the main browser closed for a moment. Ask the user to close
  that window (only that one), then run again. Or, if they'd rather, `npm run try -- --empty` starts this one
  with nothing (they sign in, scan and analyse in it, about an hour).
- **No main browser yet**: the first worktree starts empty. Suggest the user runs it once in the main checkout
  (or ask that session to) and sets it up there (sign in, scan, analyse), so later worktrees start as a copy.
- **No build**: build first (step 1).

## As if days had passed

To see the app as users will tomorrow or next week (the scan out of date after a day, the trash queue checking
for new photos first, notes that go away after a week), run `npm run try -- --days-ahead <n>` from a worktree.
It builds again with a pretend clock (`extension/scripts/pretendClock.mjs`): every one of the extension's own
pages runs `<n>` days ahead, while Google Photos' tab keeps the real time. Settings and Chrome's extensions page
show `… <n> day(s) ahead`. It refuses the main checkout, and release builds refuse it.

What the browser saves meanwhile carries the pretend times, and going back leaves them in the future, which the
app distrusts (a scan from the future is out of date). Going back: `npm run build`, then `npm run try -- --forget`
and `npm run try` for a fresh copy of the main browser. Tell the user this when they pretend.

## Lab experiments

A worktree's build keeps a lab folder of its own (not the main checkout's `lab/`). The first time, the
developer page (`dev-clutter.html`) asks for one: point the user to **Connect a lab folder…** and to this
worktree's `lab` folder (create it if missing; it is git-ignored). Write lab requests only to this worktree's
lab folder.

## Cleaning up

When the worktree is finished, `npm run try -- --forget` closes its browser and deletes its data folder.
Never run `--forget` in the main checkout (the script refuses), and never delete another checkout's browser.
