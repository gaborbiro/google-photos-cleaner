# Set up and verify optional usage reporting

Implemented in extension 0.4.49. Direct collection only: no relay. All developer/CI builds are
silent unless explicitly built with `--usage`. Consent is still required in a configured build.
The GA4 property was set up on 2026-10-30, with its measurement ID and API secret in the
repository's Actions settings. Real collection was verified on 2026-10-30: events arrive, and
Realtime, DebugView and the funnels work. The privacy policy covering it is published. Still to
do: verify that events kept before the answer land at the times they happened (any build from
0.4.73 on), and update the store's data-use disclosure.

## Configure a test property first

1. Create a separate GA4 property for the extension and a Web data stream. Keep development/test
   traffic separate from production and from the Chrome Web Store listing's analytics.
2. Create its Measurement Protocol API secret. Locally create `extension/usage.config.json` with
   `measurementId` (the `G-…` value), `apiSecret`, and optional `debug: true` for the test property.
   Do not paste the secret into chat or commit the file. It is git-ignored, but is extractable from
   any configured extension bundle. This is the agreed direct-collection tradeoff.
3. Set event and user retention to two months (user data defaults to 14), disable reset on new
   activity, Google signals, user-provided data collection, granular location and device data
   collection, and ads personalisation in every region (it defaults to allowed). Verify these
   settings before publishing the updated privacy policy. All checked on the live property
   2026-11-13.
4. Run `npm run build -- --usage` from `extension` after incrementing the manifest patch version
   for that rebuild. Reload the extension and your Photos tab. Ordinary `npm run build` or
   `npm run full` produces a silent build even when a config file is present.
5. Release ZIPs are built on GitHub after master pushes; see [automatic releases](github-releases.md).
   GitHub supplies `PHOTO_CLEANER_GA4_MEASUREMENT_ID` and `PHOTO_CLEANER_GA4_API_SECRET` from the
   repository variable/secret. To run `npm run package` locally, copy `local.properties.example` to
   the git-ignored `local.properties` and fill in the same two properties. Environment settings take
   precedence when present, so a partial CI configuration still fails instead of falling back to a
   developer's file. Debug is always forced off, and the local test `usage.config.json` is never a
   release fallback. Packaging itself does not publish anything.

## Verify real collection before release

The sender posts only to `https://www.google-analytics.com/mp/collect`, with omitted credentials and
referrer, a plain-text JSON body and `no-cors`. This avoids asking for another host permission. Its
response is opaque and says nothing about event acceptance. The chosen transport must be checked
in a real packaged extension; no live GA configuration was available during automated tests.

- Before answering the question, inspect the popup, review and worker Network tools: no GA
  requests. Choose No thanks, reopen, and verify that remains true. The setting must work without
  a signed-in Google account or a finished scan.
- Allow reporting. The popup offers the choice before launching another surface. Check
  `usage_enabled`, `surface_view`, review launch requested/accepted/failed, and `surface_ready`
  only once the destination actually renders visibly. Check opening an already-open review tab.
- Keep a page focused for 15 seconds: `surface_engagement` carries measured focused-visible time.
  Engine/GPU time never masquerades as engagement. Use debug mode only in the test property.
- Validate captured **synthetic** payloads with `/debug/mp/collect`, separately from collection.
  The validation endpoint does not populate reports. Confirm actual collection in Realtime,
  DebugView and, after processing, a real Funnel exploration with a fresh test client ID. This is
  necessary because general MP guidance assumes tagging while Chrome documents extension-only MP.
- Run the manual scan, model download, progress, pause/resume, duplicates, Search, approval,
  confirmed trash and undo checks. Distinguish no new work, empty results, blocked protection and
  unknown trash outcomes. Use a small, deliberate selection for real Google Photos changes.
- Turn reporting off while requests/work are pending; verify no new requests. Re-enable and verify
  a new random client ID. Erase stops pending requests and forgets consent/identity; the question
  returns. Local erase cannot erase usage history already sent to Google.
- Verify actual GA reports, not just HTTP calls. Do not publish if the transport or funnel reporting
  fails. No new host permission has been added; investigate the real network response before
  changing permissions or promising this arrangement works everywhere.

## Reports and data quality

Create event-scoped custom dimensions for the fields needed in reports: `schema_version`,
`extension_version`, `setup_state`, `surface`, `source_surface`, `target_surface`, `result`, `feature`,
`reason`, `actor`, `duration_bucket`, `attempt_kind`, `work_kind`, `state`, `milestone`, `decision`,
`search_kind`, `action`, `source`, `blocked_reason` (Duplicates' blocked reason, since 0.6.14.17), and for `google_problem`
(since 0.6.16.2) `stage`, `problem_kind`, `request` and `status_code` (Google's error code or the HTTP status, a
number: register it as a dimension, not a metric). For freezes and preview speed (since 0.6.17.8; `page_froze` and
`preview_speed`), also register `seen_by`, `script`, `typical_bucket`, `slow_bucket`, `at_once_bucket`
and `failed` (`surface` and `duration_bucket` are registered already; `page_froze` uses the latter with its own values).
For `graphics_unavailable` (since 0.6.22.3) register `os` (`feature` and `reason` are registered already).
Until they are registered, GA keeps these events but explorations can't break them down by these fields, also not
afterwards for what arrived before. Register before collecting production data. Do not register
client/session IDs or local receipt keys as custom dimensions. GA reserves parameter names that start with `google_`,
`ga_` or `firebase_` and refuses to register them, so no parameter may be named that way.

Use the seven funnels in [usage-events.md](usage-events.md). Filter each step by its event and fixed
parameters (for example `surface_ready` with `surface=review`, or `review_progress` with
`milestone=10`). Use indirectly followed steps, label the time limits, and distinguish setup_state
new/existing/unknown. The current launch events show observed visibility and API outcomes, rather
than authenticated or exact per-attempt conversion. Visibility can precede an API reply; inspect
those cases during the reporting check rather than silently counting them as launch failures.

Start with event counts, users reaching milestones, events per user, unsupported event/schema values
and sudden changes in traffic. The sender locally caps 120 events per minute, at most eight in-flight
requests and five seconds per request, with no retry queue. It stores the latest 1,024 local milestone
receipts to suppress normal restarts/polls. These protect against bugs, not rogue external clients.
Do not automatically discard fast/partial journeys: existing setup, consent timing, offline loss,
small libraries and real user growth can all explain them.

GA's anomaly detection needs history and does not authenticate senders. Review suspicious traffic
before report exclusions; exclusions in one report do not clean every GA report. A later BigQuery
workflow can inspect raw events if needed, with separate cost/retention decisions. No such workflow
or automation has been provisioned here. If spam requires revoking the submission secret, old
legitimate extension versions using it also stop sending; replacement needs a new build.

## Alert on any error

What is set up in GA: `feature_failed` is marked as a key event, and a custom insight emails hourly when Key events is
at least 1, filtered to web traffic. The alert rides on the key event because GA couldn't build one on
`google_problem`'s own count. Every `feature_failed` sets it off, whatever its feature or reason. A fresh start of the
analysis after the AI failed part-way, which no one sees, is `analysis_restarted` instead (since 0.6.16.8), so it
doesn't.

Two saved explorations (Explore, owner's account): "Photo Cleaner errors (all feature_failed)" lists every error by
feature, reason, extension version and date; "Google problems (open when the error alert fires)" breaks
`google_problem` down by stage, problem_kind, request and status_code.

### Staying on top of errors

- **When the email comes**, open "Photo Cleaner errors". Google changed something (`google_changed`, or any
  `google_problem`): open "Google problems" and act the same day; if trashing could be unsafe, pause it first
  ([pause-switch.md](pause-switch.md)). Anything else: note it and look at it in the weekly check, unless several users
  hit it at once.
- **Once a week** (about five minutes), open "Photo Cleaner errors" for the last 7 days and ask: is any error new, or new
  in the latest version? Does one keep coming back (several days, several users)? Is anything coming up as `other` (give it a reason of its own: [usage-events.md](usage-events.md), "Failure reasons", which also says where to look for each)? Is the AI failing (`model`) for more
  than one or two users? Also add `analysis_restarted` to its filter now and then: a few are normal, many from one user
  means the fresh start isn't helping.
- **After each release**, look the next day and again after a week, filtered to the new `extension_version`.
- **Read Users and Event count together.** Every failure is sent each time it happens, so one person stuck on a failure
  that comes back on every reload shows as many events from 1 user (2026-12-10: Clutter failed on every re-sort while
  one person trashed 118 photos, 138 events). Users says how many people; Event count says how often it bites them.
- **Times** in explorations (`Date + hour`) are in the property's reporting time zone (Admin → Property settings →
  Property details), not the viewer's; GA has no time-zone column. The insight email says its hour in the same zone.
- GA can't say who, or show messages and stacks. For a bug worth chasing, ask a user for Copy diagnostics.
- The email can be quiet for other reasons: GA's insight emails are sometimes late or batched, and only users who agreed
  to usage statistics send anything. The weekly check is what catches slow trends the hourly alert doesn't.

Every `google_problem` (since 0.6.16.2, sent when Google Photos changes or refuses something, once a day per install
for each different problem) comes with a `feature_failed`, so this alert covers it. When it fires, look at
`google_problem` in an exploration: its `stage` and `request` say where to look first, and `status_code` gives
Google's error code or the HTTP status. `problem_kind` `unclear_sign_in` alone, spread over several users, means
Google's page lost the values Photo Cleaner reads while it couldn't tell whether the page was signed in. Then pause
trashing if it is unsafe: [pause-switch.md](pause-switch.md).

## Publish as one coordinated release

Publish `site/privacy.html` before releasing a configured extension. Update the live store listing
and data-use disclosures using `docs/chrome-web-store.md`, including optional usage activity and
the random installation identifier. Core scans and photo data remain on-device. Nothing is sent
before opt-in, and no photo/account/search contents are included. Keep the no-server-operated-by-us
promise and replace the old no-analytics promise. Remote aggregate reports can outlive the two-month
event/user retention window; the policy explains the difference.
