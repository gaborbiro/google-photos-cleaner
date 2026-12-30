# Usage events and funnels

Status: code implemented 2026-10-26 in 0.4.49; since 0.4.73 the question waits until the first
scan has finished, and events are kept on the computer until the answer. Live collection verified
and the privacy policy published (2026-10-30). Kept events are sent with the time each happened,
tested 2026-12-08 (see Consent and privacy). Once a release has sent
`clutter_ready` (GA lists an event only after receiving it; it was `categories_ready` before 0.6.17.4), add it, with `state` = usable, as a third
OR to the "Something to clean" step of the "New install to cleaned photos" funnel. Ordinary builds send
nothing. See [setup and release checks](usage-events-setup.md).
This develops the 2026-10-24 draft. The design below records the proposed reporting contract; the
exact implemented event names/fields are allowlisted in `extension/src/app/shared/usage.ts`.
The decision to ask first and send nothing until agreement is retained. User decision: send
directly to GA4 with no relay; accept the extractable submission secret and use reporting checks
to investigate suspicious traffic, without claiming event authenticity. See
[analytics-findings.md](archive/analytics-findings.md) for verified external requirements and citations.

The Clutter tab is "categories" in the code, but usage says `clutter`, as users see it: the `clutter` feature,
source and surface and the `clutter_ready` event. Before 0.6.17.4 these were `categories` and `categories_ready`, so
explorations over dates before and after that version need both.

## What we want to learn

1. Do people get from the toolbar popup into the review tab, and does it actually load?
   Then, do they reach a working scan or get stuck opening Google Photos or starting the engine?
2. Does the first analysis get through model loading and make progress? How long until completion?
3. Do people open Duplicates, see usable groups, make one decision, and continue reviewing?
4. Do people try Search, get results, select photos and confirm a sweep?
5. After approval, are photos actually confirmed in Google Photos' trash?
6. Which stages are paused, blocked or failing, and does the user return and recover?

Measure consenting installations, not identifiable people or Google accounts. There is no historical
usage to recover. Separate existing setups from new setups at opt-in. Chrome Web Store installs
remain a separate acquisition report; they cannot be joined to consenting installations to give an
accurate install-to-cleanup conversion rate.

## Findings from the project

All source paths below are relative to `extension/src/app/`.

| Area | Existing implementation and implication |
|---|---|
| Entry points | `popup/main.tsx`, `review/main.tsx`. People can enter through any surface. `background/main.ts` opens or focuses the review tab. A successful Chrome API call does not prove the destination rendered. Record fixed surface names, never URLs. |
| Start/pause/resume | `shared/actions.ts` saves jobs and wakes the engine. Distinguish a scan requested from work actually starting. |
| Library read | `scan/session.ts` distinguishes completed, paused, failed, stopped and not-started outcomes and knows the listing phase. |
| AI analysis | `ai/analysis.ts` has model loading, a first-run speed check, resumable progress and a no-new-work shortcut. Model loading is not mandatory on every scan. |
| Background lifecycle | `engine/main.ts` owns runs; `background/main.ts` starts the engine, resumes jobs and handles erase. Closing the popup does not stop a scan. |
| Duplicates | `duplicates/reviewModel.ts` and `duplicates/session.ts` build groups and save decisions. Shared Kotlin rules own grouping/protection. They can offer groups from partial analysis. |
| Search | `search/searchModel.ts` owns search, selection and confirmation; `search/session.ts` loads the text model and rechecks eligibility before a sweep. Text search has a separate model-loading failure point. |
| Trash and undo | `duplicates/trash.ts`, `googleTrash.ts`, `reviewStore.ts`. Both features share the queue. The background page runs it independently of the review tab; the review page only reads its saved status. Approval is not confirmed trashing. |
| Local diagnostics | `shared/runStats.ts`, `problemLog.ts`, `googleProblems.ts` already record timings and structured failures. Do not upload these records wholesale. |
| Storage | IndexedDB version 8; existing upgrade/erase and integration tests can be extended. |
| Analytics | The initial exploration found no sender or consent state. These are now implemented; live GA reporting still requires configuration and verification. |

## Reports to build

Use separate ordered funnels with indirectly followed steps, allowing unrelated events in between.
Configure an explicit time limit on each transition and label it in the report. GA4 supports at most
ten steps per funnel. The old draft's twelve-row event list should not become one funnel.

| Report | Steps | Initial window |
|---|---|---|
| Opening the side panel (versions up to 0.6.21.10 only: removed on 2026-12-23) | Popup visible → panel open requested → Chrome accepted the launch → panel visible and rendered | Up to 1 minute between steps; known API failures shown separately |
| Opening the review tab | Popup visible → review open requested → Chrome accepted the launch → review visible and rendered | Up to 1 minute between steps; new and reused tabs both covered |
| Starting a scan | Scan requested → scan actually started → library read completed | Up to 24 hours between steps |
| AI analysis | Analysis started with new work → model ready → first progress → analysis completed | Up to 7 days between steps |
| Duplicates | Duplicates visible → usable groups shown → first saved decision → 10 saved decisions | Up to 7 days between steps |
| Search | Search visible → search submitted → usable results shown → photos selected → sweep confirmed and queued | Up to 24 hours between steps |
| Trashing | Approval saved with at least one queued photo → at least one photo confirmed in trash | Up to 7 days; split by Duplicates/Search |

These windows are starting hypotheses, not permanent-abandonment definitions. Exclude no-work runs
from the model-loading funnel and report them as successful shortcuts. Explicitly label zero groups,
zero search results and blocked states; they are not usable-results opportunities. Keeping photos
is a valid review outcome. Do not require full analysis completion before counting useful review.

For launch funnels, the source and requested destination are fixed parameters, not a requirement to
visit the panel before the review tab. Record destination readiness independently of having a signed-in
Photos account: a rendered "Open Google Photos" or account-problem state still proves the UI opened.
Use a local attempt token and acknowledgement to distinguish accepted launches from destinations
that rendered, including an existing review tab brought forward without reloading. Do not send that
token, Chrome tab IDs, URLs or account details to GA. Direct/manual opens count as surface views even
without a matching launch request. A missing acknowledgement means unconfirmed opening, not a known
Chrome failure; late acknowledgements must not produce duplicate success events.

Alongside funnels, show feature adoption, analysis depth (first photo, 25%, 50%, 75%, complete),
review depth (1, 10, 50 decisions), time between stages and returns within 1/7/28 days. Separate user
pause, waiting for Google Photos, rate limiting, gentle-mode waiting and failure. Missing later
events can also mean offline use, withdrawn consent or lost telemetry. Do not infer an `abandoned`
event from closing a popup/tab.

GA4 funnels count users, not each attempt. Events can come from different scans or Google accounts
on one installation; the first qualifying sequence can hide later attempts. Label these as
installation journeys. Exact per-attempt or multi-account reporting is deferred; it needs deliberate
correlation and possibly BigQuery, not an account fingerprint sent as a custom dimension.

## Proposed event contract

Freeze names and definitions after the reporting spike. Ordinary parameters must be fixed enums,
fixed milestone labels or coarse ranges; only protocol identity/session/timestamp fields are exempt.

| Event | Trigger and distinguishing parameters |
|---|---|
| `usage_enabled` | After agreement is saved; `setup_state` = new/existing/unknown from current local setup, not install age. No replay of past activity. |
| `surface_open_requested` | User invokes opening the review tab; fixed `source_surface`, `target_surface` = review (and `panel`, from versions that had the side panel). Record intent before the launch outcome, without delaying the launch. |
| `surface_open_result` | Chrome launch APIs complete or reject; `source_surface`, `target_surface`, `result` = accepted/failed, fixed `reason` on failure. Accepted does not mean visible or rendered. |
| `surface_ready` | Destination confirms first usable render while visible; `surface`, `entry_kind` = requested/direct, fixed `connection_state`. Once per local launch attempt, including reused review tabs; independent of account/scan readiness. |
| `surface_view` | Popup/review Scan/Duplicates/Clutter/Search/Settings actually becomes visible; `surface`, fixed `connection_state`. No hidden mounts or rerender counts. |
| `scan_requested` | Start/restart request successfully saved; `entry_surface`, `attempt_kind` = initial/refresh. |
| `scan_started` / `scan_finished` | Engine begins/completes library read; `duration_bucket` on completion. Resume is distinct. |
| `analysis_started` | Engine starts analysis; `work_kind` = new_work/no_work. |
| `model_load_started` / `model_ready` | Actual model load begins/succeeds; `feature` = analysis/search, `duration_bucket` on ready. Cached files still need initialization. |
| `analysis_progress` | New work reaches first photo, 25%, 50%, 75%; fixed `milestone`. Never one event per photo. |
| `analysis_finished` | Completed outcome; `work_kind`, `duration_bucket`, `result` = complete/with_skips/no_work. Completion does not claim every photo succeeded. |
| `analysis_restarted` | The AI failed after real progress (20 or more photos this run) and the analysis started afresh on a new background page, carrying on unseen (since 0.6.16.8). No parameters. Before, it was a `feature_failed` with `reason` = model, so it set off the owner's error alert for a failure no one saw; `feature_failed` with `model` now means the model couldn't start or the AI failed before getting anywhere, which the person sees. Many per user means the fresh start isn't helping. |
| `duplicates_ready` | Active view builds its queue; `state` = usable/empty/blocked, `blocked_reason` = not_scanned/unfinished_scan, or none when not blocked (since 0.6.14.17). Sent again when only the reason changes. A scan more than a day old is not blocked (groups can be reviewed), so it is usable or empty. |
| `clutter_ready` | The Clutter tab, shown, has sorted the photos (once per showing, and again when it changes); `state` = usable (a "Probably clutter" category has photos)/empty/blocked (no finished scan). With `duplicates_ready` and `search_results`, the "something to clean" step. |
| `review_progress` | Saved actions in this local review visit reach 1/10/50; `milestone`, `decision` = approve/keep/later. |
| `search_submitted` / `search_results` | Accepted search action/latest result; `search_kind` = text/like/examples; result `state` = usable/empty/blocked and `duration_bucket`. No query text or example identifiers. |
| `search_selected` | First nonempty selection for this accepted search. No per-photo events. |
| `trash_confirmation` | Search's and the Clutter tab's confirmation opens/is cancelled; `action` = shown/cancelled. No new confirmation added to Duplicates for analytics. |
| `trash_approved` | Approval transaction actually queues photos; `source` = duplicates/search/clutter. A sweep or category recheck that queues nothing is a blocked outcome instead. One per decision, not per photo: a Duplicates decision is one group (a few photos), a Search sweep or a Clutter trashing a whole batch, so event counts are not comparable across sources; compare users. |
| `trash_result` | Newly committed outcome; `source`, `result` = confirmed/failed/uncertain/blocked/cancelled/restored/deleted_for_good (an undone trashing whose photo was in neither the library nor the trash: the user had emptied Google Photos' trash, so it couldn't be restored). Aggregate by decision/outcome, not photo or queue poll. A funnel step for trashed photos filters `result` (shown in GA as Outcome) on `confirmed`, not `complete` (that is `analysis_finished`'s). |
| `job_paused` / `job_resumed` | Saved transition; `job_stage`, fixed `reason`, `actor` = user/automatic. An automatic pause's `reason` is what stopped it: one of the failure reasons below, or `other_account`/`not_scanned` (since 0.6.17.5; before, every automatic pause but a closed Google Photos was `unknown`). Separately label bounded rate-limit/gentle-mode waiting transitions. |
| `graphics_unavailable` | The AI model couldn't start for want of a graphics card (since 0.6.22.3), beside that attempt's `feature_failed` with the same `reason`: `feature` = analysis/search, `reason` = `no_webgpu` (the browser has no WebGPU)/`no_graphics_card` (WebGPU, but no card offered), `os` = `linux`/`win`/`mac`/`cros`/`android`/`other`/`unknown` (the system family only, from the browser's platform; never a version, a device or the graphics card's name). One per failed attempt, as `feature_failed`. Shows how many people this keeps out and on which system. |
| `feature_blocked` / `feature_failed` | Cannot proceed; fixed `feature`, `reason` (for `feature_failed`, see Failure reasons below). Never raw errors or stacks. `feature` = scan/analysis/duplicates/clutter/search/trash/engine, or `account` for the popup's and review tab's check of which account is signed in (since 0.6.16.2; it and Clutter's previews used to count as `trash`). |
| `google_problem` | Google changed or refused something (`logGoogleProblem`, since 0.6.16.2), beside its `feature_failed`; alone for `scan_screenshots` since 0.6.21.8, as the scan goes on without Google's screenshots. Fixed codes and one number only: `feature`; `stage` = scan_library/scan_favourites/scan_archive/scan_screenshots/scan_album_list/scan_album_contents, analysis_library/analysis_preview, review_preview, trash_send/trash_restore/trash_list, account_check; `problem_kind` = changed (PROTOCOL: an answer's shape)/refused (BAD_REQUEST: a request no longer fits)/error_code (RPC_ERROR)/unclear_sign_in (the page lost its session values and can't say whether it is signed in)/other; `request` = Google's name for a reading request (lcxiM, EzkLib, Z5xsfc, snAcKc, yQelMe, zy0IHe), `trash_write` for trashing or restoring (its name stays in `page/trashOps.ts` alone), or `none`; `status_code` = Google's error code, else the HTTP status, else 0 (a whole number 0–999). Once a day per install for each different combination (a local receipt). Never the message, the parser's path, the answer's structure, or anything about photos or the account. Feeds the owner's alert on Google changes. |
| `undo_used` | Undo (or a Clutter batch's Restore, or a month's or year's in Duplicates: one event each) successfully saved; original decision's `source`. Restoration is a separate outcome. |
| `rating_prompt` | The request to rate Photo Cleaner on the Chrome Web Store, above the review tab's tabs (since 0.6.19.2; `shared/ratingCardModel.ts`): `action` = shown (first time it shows on a page, once 100 of the account's photos are confirmed in the trash and none are on their way), rated (Rate Photo Cleaner, which opens the store's reviews), declined (No thanks). Asked once per computer. Rated means the store page was opened, not that a rating was left. |
| `category_reviewed` | A Clutter review page's tab is closed (docs/categories-tab.md, "Feedback to the developer"); `category` = one of our own category ids (shared/usage.ts' CATEGORY_IDS, never a user's words), `verdict` = clutter/keep/neutral/tag (Hard to say counts as neutral), `size_bucket` of the page as it opened, `set_aside` count bucket of the photos kept (K) on this visit (named before Keep replaced Doesn't belong on 2026-12-08), `set_aside_place` = where those sat in the Best order when kept (top/middle/least_sure tenth, mixed, none), `trashed` = none/some, `least_sure_question` = not_asked/show_them/trash_anyway/cancelled. |
| `page_froze` | A page of the extension froze for a second or more (since 0.6.17.8; see Freezes and slow previews below). `surface` = the page: `popup`, `panel` (the side panel, until 0.6.21.10), the review tab's tab as `surface_view` names it (`scan`, `duplicates`, `clutter`, `search`, `settings`; `review` is not used), or `engine` (the background page); `duration_bucket` = `1s_5s`/`5s_30s`/`30s_plus`, or `closed_frozen` when the page went away while frozen (Exit page in the browser's "Page Unresponsive" dialog, or closed); `seen_by` = `page` (the page itself, once it ran again) or `service_worker` (the page's heartbeat stopped); `script` = `ours` (Photo Cleaner's own script of that page ran), `none` (none of its scripts: layout, memory clean-up, or another page of the extension sharing its process), `unknown` (the browser can't say, or `seen_by` = `service_worker`). One event per freeze; a page sends at most 50 of those it sees itself per load (`MAX_FREEZES_SENT`). |
| `preview_speed` | How fast previews came in a tab of the review tab (since 0.6.17.8), one event per 50 previews of that tab and one for the rest when the review tab is hidden or closed. `surface` = `duplicates`/`clutter`/`search`; `typical_bucket` (the median) and `slow_bucket` (the slowest tenth: the 90th percentile) = `under_250ms`/`250ms_1s`/`1s_3s`/`3s_10s`/`10s_plus`; `at_once_bucket` = the most previews being fetched at once in the whole review tab, `1`/`2_6`/`7_20`/`21_plus`; `failed` = `none`/`some`/`most` (more than half). Large previews in the viewers count with their tab. |

### Freezes and slow previews

Since 0.6.17.8 (2026-12-10), after a big library's user saw "Page Unresponsive — Photo Cleaner" and slow previews.
The code is `shared/pageWatch.ts` (in each page), `background/freezeWatch.ts` (the service worker) and
`shared/previewTiming.ts`; the details stay on the computer in the problem log, which Copy diagnostics copies.

- **Two ways of seeing a freeze, for different freezes.** Each page (popup, review tab, background page) reads
  its own long frames once it can run again (the browser's Long Animation Frames, or long tasks where it has none):
  frames of 1 s or more, less than 1 s apart, are one freeze, sent with `seen_by` = `page`. Each visible page also
  beats to the service worker about once a second; beats missing for 5 s while it is visible are a freeze, sent with
  `seen_by` = `service_worker` when the beats come back, or when the page goes away frozen (`closed_frozen`), or after
  10 minutes still frozen (`30s_plus`). Hidden pages are not watched (their timers are slowed down), nor beats missed
  while the computer slept. So one long freeze of a visible page usually arrives twice, once from each side: count
  one `seen_by` at a time. Only the service worker sees `closed_frozen`.
- **The pages of the extension usually share one process.** A long task in the background page (`engine`) also
  holds the review tab, which then sends a freeze with `script` = `none` (none of its own scripts ran) while the
  background page sends one with `ours`. Look at `engine` first when the review tab's freezes say `none`.
- **Copy diagnostics** lists the last 30 freezes with which scripts ran longest (the script's file in the extension, its
  function and position, what started it, and layout it forced), and the last 20 batches of preview timings. The
  extension's code is minified: a function name like `a` and a position are found again in that version's build.
- **Preview time** is from asking Google Photos (through the service worker and a Photos tab) to having the preview. A
  preview's wait in its tab's own queue before it is asked for is not in it (Search and Clutter ask six at a time),
  nor the time to draw it; a slow page then shows as a freeze instead.
- **What to look at.** Many `page_froze` from one `surface`: Copy diagnostics from people who see them gives each freeze's library size,
  which says whether that tab's work grows with the library (the size is not sent; see Consent and privacy below). `closed_frozen` means people gave up on a frozen page. `preview_speed` with `at_once_bucket` = `21_plus` and
  a slow `slow_bucket`: more previews asked for at once than the Photos tab serves quickly.

### Failure reasons

`feature_failed`'s `reason` is one of a complete fixed list (`FAILURE_REASONS` in `shared/usage.ts`), worked out by
`shared/failureReason.ts` from the error's type and, on the computer only, its message. The message is never sent;
`reportFailure` also keeps it, scrubbed, with 8 lines of stack, in the problem log, which the user can send with Copy
diagnostics. Since 0.6.17.5; before, anything but Google's problems and the AI model was `unknown`.

| Reason | What failed | Where to look |
|---|---|---|
| `photos_closed`, `signed_out`, `unclear_sign_in` | No Google Photos tab, signed out, or the page's sign-in values missing | Usually the user's doing; many users with `unclear_sign_in` means Google changed its page |
| `no_site_access` | The person took away Photo Cleaner's access to photos.google.com (the browser's Site access: off, or "On click"), since 0.6.19.3 (`shared/siteAccess.ts`) | The person's choice; many users with it means the store listing or the first screens don't explain why the access is needed |
| `rate_limit`, `google_error`, `preview_unavailable` | Google limited requests, answered with an error code, or had no preview | `google_problem`'s `status_code` |
| `google_changed` | Google's answer doesn't fit what Photo Cleaner reads | `google_problem`, the same day; pause trashing if unsafe |
| `network`, `timeout` | No connection, or a request took too long | Only worth chasing if many users at once |
| `storage`, `storage_full` | The browser database failed, or the disk/quota is full | `storage` from many users: a database bug (`shared/db.ts`) |
| `out_of_memory`, `too_big` | The browser ran out of memory, or more than JavaScript can hold (call stack, array, string) | Big libraries: what holds every photo at once |
| `extension_updated`, `messaging` | The extension was updated under an open page, or a page it talks to was gone | Normal right after a release; otherwise the message passing |
| `aborted` | A request was cancelled | |
| `model` | The AI model couldn't load, or the graphics card failed | `speed-log.md`, the user's graphics card. Since 0.6.17.9 the model's failures that point elsewhere (the download's `network` or `timeout`, a full disk's `storage_full`, `out_of_memory`…) come with that reason instead (`modelFailureReason`), in `feature_failed` and in `job_paused`; before, every one was `model` |
| `no_webgpu`, `no_graphics_card` | The AI model couldn't start: the browser has no WebGPU at all, or has it but offers no graphics card (`ai/graphics.ts`' `NoGraphicsError`; since 0.6.22.3, before which both were `model`). Beside it goes `graphics_unavailable` with the system family | Mostly Chrome on Linux, where WebGPU is on only for some cards (Intel Gen12+ from Chrome 144, NVIDIA on Wayland from 147). Count users by `os`; the message already tells them the Chrome start-up options that help |
| `check_failed` | One of Photo Cleaner's own checks (or the shared rules') refused its data | A bug: ask for Copy diagnostics, which has the message and stack |
| `code_error` | A mistake in the code (TypeError, ReferenceError…) | A bug: ask for Copy diagnostics |
| `not_started` | The background page couldn't start (`feature` engine) | Copy diagnostics: "background page: could not start" |
| `other` | None of these | See below |

**Keep the list complete.** `other` must stay rare. When a failure shows up as `other` more than once, or a new kind of
failure becomes possible (a new browser API, a new library, a new way Google refuses), give it a reason of its own, in
the same change:
1. add it to `FAILURE_REASONS` (`shared/usage.ts`), in its group;
2. teach `reasonOf` or `googleFailureReason` (`shared/failureReason.ts`) to recognise it;
3. add a real-looking example to `EXAMPLES` in `test/app/failureReason.test.ts` (which fails on a reason with no
   example);
4. add its row to this table.
Never rename or remove a reason that GA has received: explorations filter on them. A failure site never writes its own
reason by hand; it calls `reportFailure(feature, where, error)`, or, for Google's errors, `googleFailureReason`.

Common fields: `schema_version`, `extension_version`, consenting-install random `client_id`, and a
centrally managed `session_id` where appropriate. Include `setup_state` on journey-entry events.
Use shared range helpers, for example duration `<10s`, `10–59s`, `1–4m`, `5–29m`, `30–119m`,
`2–7h`, `8h+`, `unknown`. Do not fabricate engagement time with a constant 1 ms. Measure foreground
active time if the spike proves necessary; background analysis duration is not user engagement.

Review depth means saved interactions in a visit, including later and subsequent undo; it is not
net photos cleared or distinct groups permanently decided. Keep that definition beside the report.

## Consent and privacy

Since 2026-10-30 (0.4.72) the question waits until a library scan has finished, when people have
seen what the app does and say yes more readily; first launch is still measured, for those who agree.
Until the answer, the same events are kept on this computer only (`kept` in the usage record, at
most 200, none older than 72 hours, as far back as Google Analytics accepts dated events; the
15-second engagement ticks are not kept). Allow sends them, each dated when it happened
(`timestamp_micros`) and in its own session, in batches of 25; No thanks drops them; erasing removes
them. `setup_state` is `new` when the first kept event came before every scan started. Nothing
leaves the computer and no analytics ID exists before yes.

Event times (decided 2026-12-08): a kept event is sent with the time it actually happened, never the
time of the answer. Each event carries its own `timestamp_micros` parameter, and the request's
`timestamp_micros` is its first event's; GA uses an event's own time first, then the request's,
then the time it arrives. Events sent after the answer carry no time and are dated on arrival. GA's
Measurement Protocol accepts times at most 72 hours back, and by default moves an older event to
"72 hours ago" rather than refusing it. That would be a wrong time, so an event 72 hours old or
older (`KEEP_MS` in `usageSender.ts`) is dropped: while keeping, and again at the answer, for events
that aged past the limit while the question waited. A yes can therefore send fewer events than were
kept; nothing is sent at a made-up time. `test/app/usage.test.ts` checks both answers; manual checks
section 10.2 checks that GA's DebugView shows the events at their own times.

The popup and review Scan tab ask once a scan has finished; the review tab's Settings offers
the choice at any time, even without a connected Google account. The popup must still let people
open the review without answering. Persist unknown/yes/no globally. Remember refusal.
People who decline, or who never answer (for example, stuck before their first scan finishes),
remain unmeasured: their kept events never leave the computer.

Wording (since 2026-10-30, in the developer's own voice, which people say yes to more readily): “Help
improve Photo Cleaner? Photo Cleaner is made by one person, and Google changes Google Photos without
warning. Usage statistics show me quickly when something stops working for you: if you agree, Google
Analytics gets which features you use, how far you get and whether they work. Never your photos,
searches, albums or Google account. You can change this at any time. [What is sent] [Allow] [No
thanks]”. Both buttons keep the same weight: no highlighted Allow beside a faint refusal.
In the review tab the question is on Scan until answered; the setting is then in Settings. The popup
keeps the checkbox after an answer, a quiet second chance.

Say optional usage analytics rather than truly anonymous data: a persistent random ID links events,
and network services receive connection information such as IP addresses. Never send photo/group
keys, URLs (review URLs contain account fingerprints), dates taken, album titles, account hashes,
search text, examples, embeddings, GPU names, raw exceptions or diagnostic records.

Switching off stops new sends, clears unsent data and resets identity/session. Erase also resets the
answer. Do not send `data_erased` while erasing data. Serialize consent/erase/sends to reject stale
producers and abort pending requests where possible. Local erase cannot recall already transmitted
GA data; document retention and any remote-erasure process before release.

Library-derived sizes and result counts are sent only as ranges, and only once the privacy policy says so (`site/privacy.html`,
"Optional usage statistics"): today a Clutter page's size in `category_reviewed`. Ranges are not automatically
nonsensitive: add a new one together with its sentence in the policy, never before (`library_size` was taken out of
`page_froze` and `preview_speed` in 0.6.17.10 for this reason). Every event and field sent must be described there too. Confirm Chrome store disclosure categories against the actual payload and applicable
consent requirements. The existing opt-in decision is retained regardless of possible legal exceptions.

## Technical approach

Decided: bundled TypeScript contract → one consent-aware service-worker sender → GA4 Measurement
Protocol directly. No relay or collection server operated by us. The measurement ID and submission
secret are bundled in a production build and therefore extractable; this is an explicitly accepted
report-integrity tradeoff, despite the general GA guidance to keep the secret private. The Chrome
extension tutorial demonstrates direct collection. Neither an obscure event name nor a signature
made with another bundled key proves an event came from a genuine installation.

- Add `shared/usage.ts` for consent/view/range logic and storage beside existing stores. Extend
  `shared/messages.ts` with `app-usage-event`; validate sender provenance and exact payload fields
  at runtime. TypeScript types alone do not enforce what a message contains.
- Add a `usage` store via `create(...)` in `shared/db.ts`, using `openDatabase(factory, onClosed)`.
  Raise DB_VERSION once (currently 8 → 9; recheck when implementing) and preserve all upgrade paths.
  Store consent, identity/session and bounded local milestone receipts, not per-photo analytics.
- Instrument action/session/model boundaries. Views notify a shared visibility helper; business
  decisions, counts and states remain in models. Leave shared Kotlin rules and Photos writes unchanged.
- Instrument the existing panel launch in `ui/hooks.ts` and review launch in `background/main.ts`,
  with destination readiness acknowledgements from panel/review. Preserve the synchronous
  user-gesture path for `chrome.sidePanel.open`: never await consent reads, analytics or network
  calls before opening it. Catch/report launch errors with a fixed category, never the raw message.
- Deduplicate locally across page/worker restarts with operation/milestone keys. Never transmit
  account-based job IDs or decision/group/photo IDs. Use the existing decision relationship locally
  to preserve Duplicates/Search provenance through queue reconciliation and undo.
- The sender validates schema, bounds event frequency and fixes the GA destination locally. These
  protect against our bugs and malformed internal messages; a rogue sender can bypass all of them.
  Do not send IP/user-agent overrides; inspect received metadata during the reporting spike.
- Verify direct GA collection and CORS with a packaged extension. Review any required host permission
  and update-warning implications. Do not assume a successful opaque `no-cors` request proves
  ingestion; validate payloads and inspect the real reports separately.
- Analytics never blocks or throws into scanning, decisions, trash/restore or erase. Use short,
  bounded attempts and no persistent delivery queue initially. No indefinite retry or exact-once
  promise. Local milestone deduplication prevents normal restart inflation; some events will be lost.
  Every loss is logged with `console.warn` and a fixed text (never the event, nor the request's
  address, which holds the submission secret); a choice a page can't read turns reporting off there
  and is said once, not on every event. Switching off or erasing aborts sends quietly.
- Production credentials come from a git-ignored config supplied by the owner: never commit them,
  while explicitly acknowledging they are public in the shipped bundle. Dev/tests default to no-op
  or a separate test property. Packaging checks the intended environment. Preserve AI model downloads;
  the tripwire should enforce telemetry's sender/destination/schema, not ban every external fetch.

## Suspicious events and report integrity

Use a dedicated property/stream and report only known event names and supported schema versions.
Record extension version and use the existing random client ID. Prefer unique-installation counts
and milestone reach over raw event totals so one noisy client has less influence. An attacker can
still invent many client IDs and copy all those fields; none of them is authentication.

Start with a data-quality report and explicit review thresholds for sudden volume spikes, excessive
events per installation, repeated supposedly once-per-run milestones, unsupported parameter values
and suspiciously regular timing. Investigate questionable sequences against legitimate direct opens,
existing setup, pause/resume, consent mid-operation, offline loss and partial analysis. A missing
predecessor or an unusual fast completion is a signal to inspect, not proof of fraud. Real user growth
can also be an outlier. Retain raw and reviewed views and document any exclusions.

GA4's built-in anomaly detection finds statistical deviations, not forged senders, and needs history
(currently two weeks for hourly detection, 90 days for daily detection). Use manual/explicit threshold
checks from launch. GA4 collection filters are specific mechanisms, not a programmable per-client
fraud detector, and they do not clean historical data. Report/Exploration filters only affect that
analysis. Do not promise to remove arbitrary suspect installations from every GA report.

If actual per-client sequence/rate inspection and reproducible cleaned funnels become necessary,
add a separately agreed BigQuery export/query workflow, with retention/cost/privacy choices. That
would process analytics after collection, not relay events, and cannot authenticate plausible fake
journeys either. It is not required infrastructure for the first release. Avoid new high-cardinality
IDs solely for speculative anti-abuse work; use existing analytics identity in raw exports if enabled.

Keep a response procedure: identify affected versions/time ranges, compare raw versus reviewed
results, and revoke a spammed submission secret if necessary. Revocation also stops legitimate old
versions using that secret; replacement requires an extension update and is extractable again.
Do not rotate every release by default or claim rotation permanently blocks an attacker.

## Work packages, in order

1. **Prove direct reporting.** Create a test GA4 property/web stream and send a small synthetic
   ordered journey directly from an unpacked extension. Verify the packaged build's network path. Validate through
   `/debug/mp/collect`, then separately send collection events with debug mode and verify Realtime,
   DebugView and, after processing, an actual Funnel exploration. Test ordering/session continuity,
   background completion and restart. This gates broader instrumentation because official extension
   and general MP reporting guidance differ; see the findings.
2. **Consent and sender foundation.** Store/model, card/setting, runtime validation, direct sender and dev
   configuration, plus popup/panel/review launch events and destination acknowledgements. Test
   withdrawal/erase races and user-gesture preservation before emitting other product events.
3. **Scan and analysis.** Requested/started/completed milestones, model loading, progress, failures,
   pause/resume/wait categories. Check no-work and resumed runs separately.
4. **Review, Search and outcomes.** Readiness/depth/selection/confirmation, approval provenance and
   transition-based trash/undo events. Check empty/blocked states, partial analysis and close/reopen.
5. **Reports and release.** Register needed low-cardinality custom dimensions before release. Build
   the seven funnels and adoption/depth tables; break down by extension version, surface, setup state
   and failure stage/reason. Choose GA retention and disable advertising features. Record report
   denominators, windows, first collection date and sampling/consent/delivery limitations. Add the
   data-quality report and secret-revocation procedure; test known outlier scenarios with synthetic
   traffic only in the test property, including benign unusual use and plausible undetectable fakes.

The owner supplies access/configuration for GA and publishes store disclosures. Creating
a GA property alone does not instrument the extension. No account or live listing
has been changed during this exploration. Start with package 1, then the consent/sender foundation.

## Verification and release gates

- Test consent defaults/refusal, identity reset, unexpected payload rejection, ranges, error
  isolation, event order, simultaneous surfaces, worker restart, deduplication and erase/withdrawal.
- Extend `extension/test/app/db.test.ts` for the store/upgrades from every earlier version. Cover
  producer wiring in scan/analysis/model/background tests and `sessions.test.ts` when its wiring
  changes. Preserve protection rechecks and tests refusing protected/unknown photos.
- Extend `screens.test.tsx` for the consent card/buttons/toggle and persistence/erase. Hidden tabs,
  rerenders and repeated queue polls must not inflate counts. Use synthetic data and a fake sender.
- Cover popup consent before launch, panel/review launch rejection, accepted-but-no-render,
  account-problem rendering, direct opens, existing-tab reuse, late acknowledgements and popup
  closure during launch. Check the real Chrome user-gesture requirement for opening the side panel.
- Extend manual checks sections 1 (opening), 2 (scan/model), 4 (Duplicates), 5 (Search), 5b (real
  trash), 6 (erase), 7 (interruptions), 8 (Google changes), 9 (privacy), including opt-out network
  silence and real GA reporting. No production events during CI.
- For implementation releases: raise the source manifest version's fourth part before rebuilding (AGENTS.md);
  run `cd extension && npm run full`, verify the built version matches and report the version.
- Publish the revised privacy policy before analytics goes live. Update `site/privacy.html`, the
  live store listing/disclosures, `docs/chrome-web-store.md`, relevant README/roadmap privacy claims
  and the narrowly scoped privacy allowance in AGENTS.md. Replace the no-analytics promise; the
  no-server-operated-by-us statement can remain accurate with direct collection. Explain that
  optional usage events go directly to Google and the makers can view the resulting analytics.

Implementation: source and tests added, DB upgraded 8 → 9, manifest 0.4.49. Reporting is explicitly
enabled per configured build. No Analytics property, report, remote resource, live policy or live store
listing has been created or changed. The setup checklist is a release gate, not a claim of live success.
