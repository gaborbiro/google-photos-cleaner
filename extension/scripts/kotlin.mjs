// Builds the shared Kotlin rules (protection and duplicates) for JavaScript and copies them into
// generated/kotlin (`npm run kotlin`). Run it after changing features/shared/* or a domain module they use.
// `--no-npm` skips the npm packages Kotlin installs for its own browser tests (Karma, from a git address): compiling
// doesn't need them. For Mozilla's reviewers, who build from the source package (scripts/firefoxPackage.mjs).
import { spawnSync } from 'node:child_process';
import { utimesSync } from 'node:fs';
import { resolve } from 'node:path';
import { GENERATED } from './kotlinFresh.mjs';

const root = resolve(import.meta.dirname, '..', '..');
const windows = process.platform === 'win32';
const gradlew = resolve(root, windows ? 'gradlew.bat' : 'gradlew');
const noNpm = process.argv.includes('--no-npm') ? ['-x', 'kotlinNpmInstall', '-x', 'kotlinStorePackageLock'] : [];
const result = spawnSync(windows ? `"${gradlew}"` : gradlew, [':features:shared:duplicates:exportToExtension', '--console=plain', ...noNpm], { cwd: root, stdio: 'inherit', shell: windows });
if (result.error) throw result.error;
// Gradle may skip an unchanged copy; marked as current either way, for the freshness check.
if (result.status === 0) {
  const now = new Date();
  utimesSync(GENERATED, now, now);
}
process.exit(result.status ?? 1);
