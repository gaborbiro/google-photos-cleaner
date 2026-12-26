// Makes the two files a Firefox release needs on addons.mozilla.org (`npm run package:firefox`), in release/:
//  - photo-cleaner-firefox-<version>-source.zip: the sources, with their build steps (firefox-source-readme.md) as
//    README.md. Mozilla's reviewers rebuild the add-on from it and compare: there must be no differences.
//  - photo-cleaner-firefox-<version>.zip: the add-on, built from an unpacked copy of those very sources with the
//    README's own commands, so the two match, line endings included (a Windows checkout has other ones).
// It packages the last commit, so everything must be committed, and only a release version (three parts), as for
// Chrome. `--trial` allows any version, to check the packaging itself: never upload what it makes.
// On GitHub, Build and Package runs it and attaches both to the release (docs/firefox-add-ons.md).

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { storeFiles, zip } from './package.mjs';

/** What the add-on is built from, and nothing else: no docs, website, experiments, tests of the extension or tools. */
export const SOURCE_PATHS = [
  'extension', 'features', 'repositories', 'gradle', 'gradlew', 'gradlew.bat',
  'settings.gradle.kts', 'build.gradle.kts', 'gradle.properties',
  ':(exclude)extension/test', ':(exclude)extension/local-icons', ':(exclude)extension/firefox-source-readme.md',
];

/** The README's commands, after unpacking and (on Linux and macOS) making gradlew runnable, in extension/. */
export const BUILD_COMMANDS = ['npm ci', 'npm run kotlin -- --no-npm', 'npm run build:firefox -- --release'];

/** Refuses a [version] that isn't a release's (three parts), unless [trial]. */
export function assertReleaseVersion(version, trial) {
  if (trial || /^\d+\.\d+\.\d+$/.test(version)) return;
  throw new Error(`${version} is a local build's version, not a release's. Package the commit "Release x.y.z" that the Submit workflow made (docs/firefox-add-ons.md), or try the packaging with --trial.`);
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..', '..');
  const extension = join(root, 'extension');
  const run = (command, args, cwd, options = {}) => {
    const result = spawnSync(command, args, { cwd, stdio: 'inherit', ...options });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status ?? result.signal})`);
    return result;
  };
  const git = (args, options) => run('git', args, root, options);

  const { version } = JSON.parse(readFileSync(join(extension, 'static-app', 'manifest.json'), 'utf8'));
  assertReleaseVersion(version, process.argv.includes('--trial'));
  const uncommitted = git(['status', '--porcelain'], { stdio: 'pipe', encoding: 'utf8' }).stdout.trimEnd();
  if (uncommitted !== '') {
    throw new Error(`Commit everything first: the package is made from the last commit. Uncommitted:\n${uncommitted}`);
  }

  const release = join(extension, 'release');
  mkdirSync(release, { recursive: true });
  const sourceZip = join(release, `photo-cleaner-firefox-${version}-source.zip`);
  const addOnZip = join(release, `photo-cleaner-firefox-${version}.zip`);
  for (const file of [sourceZip, addOnZip]) rmSync(file, { force: true }); // a failed run leaves no old file that looks new

  const work = mkdtempSync(join(tmpdir(), 'photo-cleaner-firefox-'));
  try {
    // git's own archive keeps gradlew runnable; its line endings are the repository's, not this checkout's.
    const readme = readFileSync(join(extension, 'firefox-source-readme.md'), 'utf8').replaceAll('\r\n', '\n').replaceAll('{version}', version);
    const readmeFile = join(work, 'README.md');
    writeFileSync(readmeFile, readme);
    const archive = (format, out) => git(['-c', 'core.autocrlf=false', 'archive', `--format=${format}`, `--output=${out}`, `--add-file=${readmeFile}`, 'HEAD', ...SOURCE_PATHS]);
    archive('zip', sourceZip);
    archive('tar', join(work, 'source.tar'));
    mkdirSync(join(work, 'source'));
    run('tar', ['-xf', '../source.tar'], join(work, 'source'));
    const unpacked = join(work, 'source', 'extension');
    for (const command of BUILD_COMMANDS) {
      console.log(`\n=== From the sources: ${command}`);
      run(command, [], unpacked, { shell: true });
    }
    writeFileSync(addOnZip, zip(storeFiles(join(unpacked, 'dist-firefox'))));
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  console.log('');
  for (const file of [addOnZip, sourceZip]) console.log(`${relative(extension, file)}: ${(statSync(file).size / 1e6).toFixed(1)} MB`);
}
