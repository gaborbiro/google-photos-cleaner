# Apple Photos and iCloud feasibility

Investigated 2026-12-08. Documentation and repository research; no Mac prototype or live Apple library was tested. Recommendations below are engineering judgments, not measured delivery estimates.

## Verdict

**Proceed with a small, read-only macOS PhotoKit experiment.** Reading an Apple Photos library and feeding its previews into Photo Cleaner's existing analysis is feasible using supported Apple APIs. Shipping the same verified trash-and-restore behaviour is **not yet established**. Do not promise full feature parity or begin a production connector before resolving that gap.

For maximum reuse, start with the existing Chrome extension plus an installed, signed Mac companion that accesses PhotoKit. A standalone Mac application is another viable product direction, with more packaging/runtime work. An iCloud.com-only extension is a separate, undocumented-protocol project with greater maintenance risk.

## What “Mac photos” means

| Storage arrangement | Implication for Photo Cleaner |
|---|---|
| Apple Photos System Photo Library, with iCloud Photos enabled | Primary Apple integration target: access through native PhotoKit, while Apple's software handles cloud sync. |
| Apple Photos System Photo Library, without iCloud Photos | Same native access direction, with a local library. |
| Additional Apple Photos libraries, including external-drive libraries | Do not assume arbitrary library selection through PhotoKit. Other applications normally use the System Photo Library. |
| Google Photos used on a Mac | Already the current product's target; the roadmap records Chrome on a MacBook working. |
| Ordinary image folders, including cloud-synced folders | A separate file connector, without Photos favourites/albums/protection semantics. |
| Lightroom, other photo managers, NAS services | Separate integrations; being on a Mac does not identify a single storage service. Not researched individually here. |

Apple describes the System Photo Library as the library that syncs through iCloud Photos; its default location is Pictures, and it can reside on external storage. Apple also explains that other applications continue using the System Photo Library even if Photos has another library open. Switching the system library and enabling iCloud can merge libraries and trigger redownloads, so this is not a casual workaround for library selection. Sources: [library overview](https://support.apple.com/guide/photos/photo-library-overview-pht211de786/mac), [system library scope and switching](https://support.apple.com/en-us/104946).

This establishes the relevant Apple architecture, not statistics about where most Mac owners keep their photos.

## Supported native access

Apple's [PhotoKit overview](https://developer.apple.com/documentation/photokit) covers assets managed by Photos, including iCloud Photos and Live Photos. [PHPhotoLibrary](https://developer.apple.com/documentation/photos/phphotolibrary) exposes authorization, local and iCloud assets, changes, and change notifications. A native component can request library permission rather than ask for Apple credentials or intercept browser sessions.

[PHAsset](https://developer.apple.com/documentation/photos/phasset) exposes dates, dimensions, media types, favourites, hidden status, and burst information. These provide useful inputs for inventory, protections, clutter, and grouping. Apple's [collection subtypes](https://developer.apple.com/documentation/photos/phassetcollectionsubtype) include regular albums and smart collections such as favourites, screenshots, bursts, and Live Photos. Exact completeness and OS availability still need testing.

Optimized storage is an important performance case. PhotoKit's [isNetworkAccessAllowed](https://developer.apple.com/documentation/photos/phimagerequestoptions/isnetworkaccessallowed) lets Photos download an unavailable requested image from iCloud and report progress. We should request analysis-sized previews and measure network traffic, local storage growth, and throughput. The documentation does not establish that requesting small previews always avoids downloading larger underlying resources. Do not require users to download all originals, or promise that it will never happen, before measuring.

## Trashing is the deciding constraint

Apple publicly supports [deleteAssets](https://developer.apple.com/documentation/photos/phassetchangerequest/deleteassets(_:)) inside a photo-library change block. Its [change-request documentation](https://developer.apple.com/documentation/photokit/requesting-changes-to-the-photo-library) describes atomic updates, completion callbacks, and permission alerts for change submissions. Actual alert behaviour and practical batching on supported macOS versions need a device test. A completed local change also must not be presented as proof that every remote device has finished syncing.

The native bundle needs the appropriate Photos privacy description and, where applicable, the [Photos Library entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.personal-information.photos-library). Check [whether each asset supports deletion](https://developer.apple.com/documentation/photos/phasseteditoperation) independently of shared eligibility: provider capability does not mean the user's protections permit a write.

Three limits matter:

1. **Recovery is conditional.** Apple says normal removals can be recovered in Recently Deleted for 30 days, but an account exceeding its iCloud storage limit may have newly removed items immediately removed without recovery there. Changes propagate across devices. Apple also says Shared Album removals are immediate. This is especially relevant to a cleaner aimed at people running out of storage. Source: [Manage your iCloud storage, “Delete photos in iCloud Photos”](https://support.apple.com/en-us/108922).
2. **Public trash verification and restore are unproven.** I did not find a documented public API to enumerate Recently Deleted or restore an asset in the reviewed [PHPhotoLibrary](https://developer.apple.com/documentation/photos/phphotolibrary) and [collection subtype](https://developer.apple.com/documentation/photos/phassetcollectionsubtype) APIs. Absence from the active library does not prove that the asset is safely recoverable. This is a research limitation, not proof that every possible approach is impossible.
3. **Shared content needs separate treatment.** [typeCloudShared](https://developer.apple.com/documentation/photos/phassetsourcetype/typecloudshared) identifies Shared Album assets; it does not establish that every iCloud Shared Photo Library asset can be recognized by that flag. Keep both sharing cases outside initial write support until identification, permissions and effects are established. Unknown scope must block writes.

The current queue requires `inTrash()` and `restore()` (`extension/src/app/duplicates/trash.ts`), and GoogleTrash reads the trash after each request (`googleTrash.ts`). A PhotoKit completion callback cannot silently replace that guarantee. Full support requires either a proven equivalent or an explicit product/safety decision about different behaviour. Manual recovery in Photos is a possible limitation to discuss, not parity with the current Undo feature. Nor does it solve Apple's storage-limit exception. An export-based backup would be a separate feature involving images on disk, which conflicts with today's numbers-only storage promise unless deliberately redesigned.

## Integration options

| Approach | Reuse and tradeoff | Assessment |
|---|---|---|
| Chrome extension + native Mac companion | Keep React review screens, WebGPU inference, JavaScript Kotlin exports and IndexedDB; add PhotoKit access and an installer. Requires both Chrome and companion. | Best first experiment for this codebase. |
| Standalone Mac app with a web UI/runtime + native PhotoKit layer | Can reuse much TypeScript/React; must validate WebGPU, persistence, lifecycle and browser API replacements. | Plausible product after the connector experiment. |
| Fully native Mac app | Natural macOS integration, but more UI/runtime work and a new AI execution path if browser inference is replaced. | Feasible direction; largest immediate port. |
| Extension operating inside iCloud.com | Reuse browser inference but implement and maintain Apple's private web protocol, authentication/session handling and safety verification. | Technically plausible, not validated or preferred. |
| Plain website using an official iCloud Photos web API | No suitable official API was identified. | No supported route found. |

Chrome officially supports [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). The companion must be installed and registered independently of the extension, with an allowed extension origin. Host-to-extension messages are limited to 1 MB: paginate metadata and bound/chunk preview payloads. Validate permission prompts under the actual signed app/helper arrangement. For direct distribution, plan Developer ID signing and [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

[CloudKit JS](https://developer.apple.com/documentation/cloudkitjs) provides access to an application's own CloudKit containers; it is not a general grant of access to the user's Apple Photos library. The [pyicloud Photos source](https://github.com/picklepete/pyicloud/blob/master/pyicloud/services/photos.py) demonstrates third-party use of Apple's Photos web service, including library and smart-album queries. It is evidence that private web access exists, not that our extension's required protections, writes and recovery are supported or tested.

Browser access also depends on the user's iCloud web settings. Apple says [Advanced Data Protection](https://support.apple.com/en-gb/108756) disables web access by default; re-enabled web access requires trusted-device approval for temporary access. Do not ask users to weaken encryption as an integration strategy. A trusted Mac's normal Photos access is the more promising direction, to validate under these settings.

[iCloud for Windows](https://support.apple.com/en-gb/guide/icloud-windows/icw2ed20ffd1/icloud) can expose photos locally and propagate changes. That is not evidence that filesystem access provides the album, protection and recovery information we require. It is not the recommended starting point for Mac users.

## What carries over from this repository

Inspected the working tree; existing unrelated UI changes were left alone.

- **Strong reuse candidates:** embeddings, quality/face analysis, search and clutter logic, review models and React screens, and shared Kotlin duplicate/grouping/keeper rules. Reusing the Chrome runtime avoids an immediate model conversion project. Preview differences still need recalibration against labelled Apple examples.
- **Useful seams, not a finished provider abstraction:** `extension/src/app/scan/source.ts` defines `PhotosSource` and `AnalysisSource`; `duplicates/trash.ts` defines `TrashService`. Their implementations, scan phases, error text and identities still assume Google.
- **Protection needs deliberate Kotlin work:** `EligibilityRules.kt` requires Google archive evidence and `DedupKeys.kt` validates Google's ID format. Passing Apple local identifiers directly would yield UNKNOWN; inventing Google-shaped IDs or treating missing archive evidence as false would bypass the intent. Add explicit provider capabilities/evidence and Apple protection semantics in Kotlin, with tests, before writes.
- **Album protection must distinguish user organization from automatic collections:** treating every Apple smart collection as a protected album could protect most of the library. Hidden is a separate Apple concept, not an automatic synonym for Google Archive.
- **Source isolation:** key data and queues by provider plus library identity; handle permission revocation, system-library changes and unavailable external drives without mixing records. Revalidate current protections and explicit user approval immediately before writes, through one controlled write path. The current Photos-only page-write tripwire would need an intentional extension for a native writer.
- **Kotlin target reality:** current shared modules declare JVM and JS targets. A Swift-only implementation cannot assume an existing Apple framework; either keep the JavaScript exports in the web runtime or add and validate native targets across dependencies. Do not duplicate safety rules in Swift.

The [roadmap](roadmap.md) currently commits to one Chromium extension and records removal of the earlier desktop app. A Mac companion/standalone app is an intentional scope expansion, not completion of an existing roadmap task.

## Product value and next experiment

Apple already has a [Duplicates collection and merge workflow](https://support.apple.com/guide/photos/remove-duplicates-pht5a3157c1d/mac). Do not pitch simple duplicate removal as a missing Apple feature. Photo Cleaner's possible advantage is its configurable review, similar-shot selection, clutter categories, search and explicit protections. Comparative effectiveness against Apple's built-in detection has not been tested.

Before a delivery estimate, run a small macOS experiment with these gates:

1. **Read-only connector:** grant permission; inventory the System Photo Library, favourites, user albums, screenshots, hidden/burst/Live Photo states, and uncertain/shared cases. Compare aggregate counts with Photos without logging identifiers or personal metadata.
2. **Analysis:** stream bounded previews into the existing browser engine. Measure a representative library with Optimize Mac Storage enabled, including cloud-only items, on Apple Silicon. Record throughput, bandwidth, disk growth, cancellation and restart behaviour. Test edited/rotated/HEIC images and model thresholds.
3. **Write feasibility, using a separate disposable test library/account only:** establish change confirmation, partial/interrupted outcomes, cloud sync, actual recovery, and whether a documented API can meet trash-readback/restore requirements. Investigate how an over-quota account can be detected; unknown recovery guarantees must block automatic writes. This report does not authorize or perform such live writes.
4. **Decision:** if supported verification/recovery cannot meet the existing guarantee, choose explicitly between a read-only review product, a different disclosed workflow, or no Apple write support. Do not silently downgrade safety to make the connector fit.

No connector was implemented or tested against a live Apple library. Repository-required `npm run full` passed: Kotlin build/tests, extension typecheck, 1,103 extension tests, two CPU tests, and build. Rebuilding required a local manifest increment from 0.6.14.20 to 0.6.14.21; source and built manifest versions match. Existing unrelated working-tree edits were preserved. No commits or pushes.
