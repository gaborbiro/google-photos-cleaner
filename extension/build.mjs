import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { assertKotlinFresh } from './scripts/kotlinFresh.mjs';
import { builtManifest, builtPage, LOCAL_ICONS_DIR } from './scripts/localBuild.mjs';
import { firefoxManifest } from './scripts/firefoxManifest.mjs';
import { parseDaysAhead, pretendClockBanner } from './scripts/pretendClock.mjs';
import { installedPackages, kotlinVersion, noticesText, shippedLibraries } from './scripts/notices.mjs';
import { shipped } from './scripts/package.mjs';
import { usageConfig } from './scripts/usageConfig.mjs';
import { worktreeLabel } from './scripts/worktree.mjs';

try {
  assertKotlinFresh();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

// Builds the Photo Cleaner extension into dist-app/, or with --firefox for Firefox into dist-firefox/
// (scripts/firefoxManifest.mjs).

// The extension's version, built in: the background page (an offscreen document) can't ask Chrome for its manifest.
const manifest = JSON.parse(readFileSync('static-app/manifest.json', 'utf8'));
const version = manifest.version;
const release = process.argv.includes('--release');
const firefox = process.argv.includes('--firefox');
if (firefox && process.argv.includes('--usage')) {
  console.error("The Firefox build has no usage statistics: they would first have to follow Firefox's own data permission (docs/firefox.md).");
  process.exit(1);
}
const usage = usageConfig(process.argv.includes('--usage'), 'usage.config.json', release);
// A coding agent's worktree names its local build (scripts/worktree.mjs); the main checkout's and a release don't.
const worktree = release ? null : worktreeLabel('.');
// A local build may pretend days have passed (scripts/pretendClock.mjs); a release never.
const daysAhead = parseDaysAhead(process.argv);
if (release && daysAhead > 0) {
  console.error('--days-ahead is for local builds only, never a release.');
  process.exit(1);
}
const clock = pretendClockBanner(daysAhead);
if (daysAhead > 0) console.log(`\n  Pretending ${daysAhead} day(s) have passed: what this build saves carries pretend times. Rebuild without --days-ahead to go back.\n`);
const common = { bundle: true, target: firefox ? 'firefox142' : 'chrome116', legalComments: 'inline', logLevel: 'info', define: { __PHOTO_CLEANER_VERSION__: JSON.stringify(version), __PHOTO_CLEANER_LOCAL_BUILD__: JSON.stringify(!release), __PHOTO_CLEANER_USAGE__: JSON.stringify(usage), __PHOTO_CLEANER_WORKTREE__: JSON.stringify(worktree), __PHOTO_CLEANER_BROWSER__: JSON.stringify(firefox ? 'firefox' : 'chrome') } };
const gptkNotice = '/*! Includes code from Google Photos Toolkit (https://github.com/xob0t/Google-Photos-Toolkit), MIT License, Copyright (c) 2024 xob0t. See THIRD_PARTY_GPTK_LICENSE. */';

{
  const outdir = firefox ? 'dist-firefox' : 'dist-app';
  rmSync(outdir, { recursive: true, force: true });
  mkdirSync(outdir);
  // Everything the bundles read, for the third-party notices.
  const inputs = new Set();
  // [inGooglePhotos]: runs in Google Photos' own tab, so it keeps the real time.
  const bundle = async (options, inGooglePhotos = false) => {
    const banner = inGooglePhotos || clock === '' ? options.banner : { js: [options.banner?.js, clock].filter(Boolean).join('\n') };
    const { metafile } = await build({ ...common, ...options, ...(banner ? { banner } : {}), metafile: true });
    for (const input of Object.keys(metafile.inputs)) inputs.add(input);
  };
  const react = { jsx: 'automatic', define: { ...common.define, 'process.env.NODE_ENV': '"production"' }, minify: true };
  await bundle({ entryPoints: { page: 'src/app/page/main.ts' }, outdir, format: 'iife', banner: { js: gptkNotice } }, true);
  await bundle({ entryPoints: { content: 'src/app/content/main.ts' }, outdir, format: 'iife' }, true);
  await bundle({ entryPoints: { background: 'src/app/background/main.ts' }, outdir, format: 'esm' });
  // The background page holds the AI model; its runtime is packed in, because extensions may not
  // load code from the internet. The WebGPU backend uses the "asyncify" build of ONNX Runtime.
  await bundle({ entryPoints: { 'engine-guard': 'src/app/engine/guard.ts' }, outdir, format: 'iife' });
  await bundle({ entryPoints: { engine: 'src/app/engine/main.ts' }, outdir, format: 'esm' });
  // Its face model, in a worker of its own, so it runs beside the AI model rather than after it.
  await bundle({ entryPoints: { 'face-worker': 'src/app/ai/faceWorker.ts' }, outdir, format: 'esm' });
  // Firefox only: the timer that gets results from the graphics card without its 100 ms waits (src/app/ai/promptResults.ts).
  if (firefox) await bundle({ entryPoints: { 'tick-worker': 'src/app/ai/tickWorker.ts' }, outdir, format: 'esm' });
  // Search's AI model for descriptions, loaded by the review tab on its first text search.
  await bundle({ entryPoints: { 'search-ai': 'src/app/search/textModel.ts' }, outdir, format: 'esm' });
  mkdirSync(`${outdir}/ort`);
  for (const file of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
    cpSync(`node_modules/onnxruntime-web/dist/${file}`, `${outdir}/ort/${file}`);
    inputs.add(`node_modules/onnxruntime-web/dist/${file}`);
  }
  await bundle({
    ...react,
    entryPoints: {
      popup: 'src/app/popup/main.tsx', review: 'src/app/review/main.tsx',
      // Developer tool, not linked from the app: chrome-extension://<id>/dev-calibration.html
      'dev-calibration': 'src/app/dev/calibration.tsx',
      // Developer tool, not linked from the app: chrome-extension://<id>/dev-clutter.html
      'dev-clutter': 'src/app/dev/clutter.tsx',
      // Developer tool, not linked from the app: chrome-extension://<id>/dev-faces.html
      'dev-faces': 'src/app/dev/faces.tsx',
    },
    outdir,
    format: 'iife',
  });
  cpSync('static-app', outdir, { recursive: true });
  if (!release) cpSync('local-icons', `${outdir}/${LOCAL_ICONS_DIR}`, { recursive: true });
  for (const page of readdirSync('static-app').filter((file) => file.endsWith('.html'))) {
    writeFileSync(`${outdir}/${page}`, builtPage(readFileSync(`static-app/${page}`, 'utf8'), release));
  }
  const built = builtManifest(manifest, release, worktree, daysAhead);
  writeFileSync(`${outdir}/manifest.json`, JSON.stringify(firefox ? firefoxManifest(built) : built, null, 2) + '\n');
  // Mozilla's reviewers compare this folder with the package: the developer pages stay out of both.
  if (release && firefox) for (const file of readdirSync(outdir)) if (!shipped(file)) rmSync(`${outdir}/${file}`);
  cpSync('vendor/gptk/LICENSE', `${outdir}/THIRD_PARTY_GPTK_LICENSE`);
  const libraries = shippedLibraries(inputs, installedPackages('.'), kotlinVersion(readFileSync('../gradle/libs.versions.toml', 'utf8')));
  writeFileSync(`${outdir}/THIRD_PARTY_NOTICES.txt`, noticesText(libraries, (file) => readFileSync(file, 'utf8')));
  console.log(`\n  ${outdir}/THIRD_PARTY_NOTICES.txt: ${libraries.map((library) => library.name).join(', ')}\n`);
}
