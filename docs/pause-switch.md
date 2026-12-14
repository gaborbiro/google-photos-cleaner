# Pausing trashing for everyone

If Google changes Google Photos in a way that could make trashing unsafe, you can stop every installed copy of
Photo Cleaner from trashing (and restoring) within minutes, before a fixed version reaches the store. Reading the
library, the analysis and reviewing carry on; approved photos wait in the queue and go once you switch it off.

The switch is [`site/status.json`](../site/status.json), published with the website to
https://photocleaner.org/status.json.

## Flip it

1. On GitHub, open `site/status.json` on `master` and click the pencil (Edit this file).
2. Set it, for example:

   ```json
   {
     "pauseTrashing": true,
     "message": "Google changed how its trash answers; an update is on its way.",
     "pauseVersionsBelow": null
   }
   ```

3. Commit to `master`. The **Publish website** workflow deploys it (about a minute; watch the Actions tab).

To switch it off, set `"pauseTrashing": false` the same way. Leave `message` as it is or empty it.

## How long it takes to reach users

About five minutes after the workflow finishes:
- each open Photo Cleaner page reads the file again at most every 3 minutes (`STATUS_CACHE_MS` in
  `extension/src/app/duplicates/trashPause.ts`), and only while photos are waiting to be trashed or restored;
- the request carries a query string that changes every minute, so GitHub Pages' 10-minute cache adds at most a
  minute.

A batch already sent to Google when the file changes finishes; the next one waits.

## The fields

| Field | Meaning |
|---|---|
| `pauseTrashing` | `true` pauses, `false` doesn't. Required: a file without a true or false here counts as unreadable. |
| `message` | Your words for users, shown in the banner above the review tab's tabs as "Trashing is paused for now. *message* Nothing in your library was changed; approved photos wait here and go to the trash once it resumes." Empty or missing: "Photo Cleaner is checking a change in Google Photos." Keep it to a sentence or two (it is cut at 400 characters). |
| `pauseVersionsBelow` | Optional. A version such as `"0.6.17"`: only older versions pause (`0.6.16.3` does, `0.6.17` doesn't), for when a release already has the fix. `null` or missing: every version pauses. A value that isn't a version pauses every version, to be safe. |

## When the file can't be read

Trashing carries on (it fails open), with a console warning: a website that is down, blocked by a firewall or
returns something that isn't the JSON above must not stop everyone. So check your edit: the website's copy should
open in a browser and show the JSON. Stopping on an unfit answer from Google is separate and unchanged: the trash
queue still stops by itself when Google answers in a way it can't use.

## Privacy

The extension sends nothing but the request: no identifier, cookie or account detail. GitHub, which hosts the
website, sees the computer's IP address; the privacy policy says so. No new permission was needed (GitHub Pages
allows any page to read the file).
