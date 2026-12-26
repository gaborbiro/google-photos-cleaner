# Photo Cleaner for Firefox {version}: building it from these sources

These are the complete sources of the add-on. The three commands below give exactly the files of the uploaded
package, in `extension/dist-firefox/`.

## What you need

- **Node.js 24** with its npm (https://nodejs.org/). Built with 24.18.0.
- **A Java JDK, version 21** (https://adoptium.net/installation/; on Ubuntu: `sudo apt install openjdk-21-jdk`),
  with `JAVA_HOME` pointing to it or `java` on the PATH. Only the Kotlin part needs it. Gradle is started by the
  included wrapper (`gradlew`), which downloads Gradle itself from gradle.org.
- Network access to the npm registry, Maven Central, the Gradle Plugin Portal and gradle.org.
- Any operating system: the output doesn't depend on it. The uploaded package was built on Windows 11 (x64), from
  this very archive.

All tools are open source, and every npm package is pinned by `extension/package-lock.json`.

## Build

On Linux and macOS, if your unzip program doesn't keep file permissions: `chmod +x gradlew`. Then:

```
cd extension
npm ci
npm run kotlin -- --no-npm
npm run build:firefox -- --release
```

Compare `extension/dist-firefox/` with the unpacked add-on: there are no differences.

- `npm run kotlin` compiles the shared Kotlin rules to JavaScript, into `extension/generated/kotlin/`. `--no-npm`
  skips the npm packages Kotlin would install for its own browser tests, which the add-on doesn't use.
- `npm run build:firefox` bundles everything with esbuild (`extension/build.mjs`) and makes Firefox's manifest from
  Chrome's (`extension/scripts/firefoxManifest.mjs`).

## Where things are

| In the add-on | Made from |
|---|---|
| `background.js` | `extension/src/app/background/` |
| `content.js`, `page.js` (run in photos.google.com) | `extension/src/app/content/`, `extension/src/app/page/`, `extension/src/page/`, `extension/vendor/gptk/` |
| `engine.js`, `engine-guard.js`, `face-worker.js`, `tick-worker.js` (scans and the AI, in a pinned tab) | `extension/src/app/engine/`, `extension/src/app/ai/` |
| `popup.js`, `review.js`, `search-ai.js` | `extension/src/app/popup/`, `extension/src/app/review/`, `extension/src/app/search/` |
| `*.html`, `app.css`, icons, data files | `extension/static-app/`, unchanged |
| `ort/` | ONNX Runtime Web, unchanged from the npm package `onnxruntime-web` |
| The rules for what is protected and what counts as a duplicate, inside the scripts above | Kotlin: `features/`, `repositories/` |

Third-party code, all release versions, unmodified: React, Transformers.js (`@huggingface/transformers`), ONNX
Runtime Web and the Kotlin standard library, from npm and Maven Central; Google Photos Toolkit (MIT), copied into
`extension/vendor/gptk/` (`UPSTREAM.md` there says from where). `THIRD_PARTY_NOTICES.txt` in the add-on lists them.

Data, not code: `extension/static-app/face/*.onnx` (YuNet, a small face-finding model) and
`category-fingerprints.json` (numbers describing kinds of photos, such as receipts, that the AI compares with).

## What the validator warns about

- **`new Function` / `eval`, dynamic `import`:** in the ONNX Runtime and Transformers.js libraries. The add-on's
  content security policy allows scripts only from the add-on itself (with `wasm-unsafe-eval`, for the AI runtime),
  so no code can be made from text or loaded from elsewhere.
- **`innerHTML`:** inside React's own library. The add-on's code doesn't use it.
- **`power.requestKeepAwake`:** Chrome's build calls it; Firefox's returns before it (`keepComputerAwake` in
  `extension/src/app/background/main.ts`) and doesn't ask for the permission.
