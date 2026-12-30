# The browser start-up test

Opens the ZIPs a release sends to the stores in the real Chrome, Edge and Firefox (`extension/scripts/browserStartup.mjs`).
Build and Package runs it on every pull request and push, and on a release before the GitHub Release is published, so a
release that doesn't start in one of the browsers reaches no store.

## What it checks, in each browser

1. The last published release is installed in an empty profile, opened, and a setting is saved.
2. The new ZIP is installed over it. The browser runs the new version, the setting is kept, and the database opens.
3. The popup gets an answer from the background.
4. The Settings tab shows the saved setting.
5. The background page starts, and the AI's runtime loads under the extension's own security policy.

An error logged by a page fails it too, and in Chrome and Edge one logged by the background. On a run that isn't a
release, Chrome's ZIP is built without the Analytics settings; otherwise it is the same.

## What it doesn't check

- **Anything with Google Photos:** scanning, analysing, trashing. It opens no Google page and has no account. The test
  account's check does that, in Edge only ([test-account-gate.md](test-account-gate.md)); Firefox still needs hand checks.
- The AI on a graphics card.
- An error Firefox's background only logs, if the popup still gets its answer: Firefox doesn't pass those on.

## On the laptop

It starts browsers of its own, without a window and on empty profiles in the temporary folder, and never touches the ones in
use. It takes well under a minute. In `extension/`, with everything committed (the Firefox package is made from the last commit):

```
node build.mjs --release
node scripts/package.mjs
npm run package:firefox -- --trial
gh release download --pattern "photo-cleaner-*.zip" --dir previous-release
npm run startup -- --chrome release/photo-cleaner-<version>.zip --firefox release/photo-cleaner-firefox-<version>.zip --previous previous-release
```

`--only firefox` tests one browser. `PHOTO_CLEANER_CHROME`, `_EDGE` and `_FIREFOX` name a browser's program when it isn't
where Windows installs it. Run `npm run build` afterwards: `dist-app` then holds a release build.
