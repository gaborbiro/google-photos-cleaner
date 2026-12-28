// `npm run try:firefox`: starts the developer's main Firefox (its default profile, so Google Photos is signed in and
// Photo Cleaner's data is there) with THIS checkout's Firefox build (dist-firefox) loaded. Run it from the main checkout
// or from any worktree: the Firefox that was open is closed first and started again with this build, so the build tried
// is always the one of the checkout it is run from. There is one profile, so its Photo Cleaner data (the scan, the
// analysis, the choices) is shared by every build tried in it: one Firefox, one build at a time. (Chrome and Edge, which
// can run several side by side, have `npm run try`: scripts/tryInBrowser.mjs.)
//
// Firefox is started by Mozilla's `web-ext run`, which loads the add-on as a temporary one and loads it again whenever
// the build changes: run `npm run build:firefox` and the open Firefox picks up the new build by itself (reload the Google
// Photos tab). Running this again from another checkout closes that Firefox and starts it with that checkout's build.
// web-ext is fetched by npx (not part of node_modules, which a worktree shares with the main checkout), so the first
// run needs the network. web-ext keeps the profile's changes (--keep-profile-changes: the sign-in and the add-on's data
// must stay) and sets a few preferences for developing add-ons in it.
//
// The add-on keeps the same id in every build, so Firefox gives it the same storage in the profile: data from a build
// loaded by hand in about:debugging earlier is there too.
//
//   npm run try:firefox      close Firefox if it is open, then start it with this checkout's build, on Google Photos
//
// PHOTO_CLEANER_FIREFOX names the Firefox program, PHOTO_CLEANER_FIREFOX_PROFILE the profile folder, if not the usual.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/** Where Photo Cleaner's Firefox opens. */
export const START_URL = 'https://photos.google.com/';

/** The web-ext that loads the add-on and reloads it after a rebuild (fetched by npx; Mozilla's own tool). */
export const WEB_EXT = 'web-ext@10';

/** web-ext's command line: the profile kept as it is (its sign-in and data stay), this build loaded, Google Photos opened. */
export function webExtArgs(profileDir, sourceDir, firefoxPath) {
  return ['--yes', WEB_EXT, 'run', '--source-dir', sourceDir, '--firefox', firefoxPath, '--firefox-profile', profileDir, '--keep-profile-changes', '--start-url', START_URL, '--no-input'];
}

/**
 * The folder of the profile Firefox starts with, from the text of its profiles.ini and the folder that holds it: the
 * default of this installation of Firefox ([Install…] Default=), else the profile marked Default=1. Null when it names none.
 */
export function defaultProfilePath(iniText, firefoxDir) {
  const sections = [];
  for (const raw of iniText.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) sections.push({ name: header[1], values: new Map() });
    else if (line.includes('=') && sections.length > 0) {
      const at = line.indexOf('=');
      sections.at(-1).values.set(line.slice(0, at), line.slice(at + 1));
    }
  }
  const install = sections.find((s) => s.name.startsWith('Install') && s.values.has('Default'));
  if (install) return join(firefoxDir, install.values.get('Default'));
  const marked = sections.find((s) => s.name.startsWith('Profile') && s.values.get('Default') === '1' && s.values.has('Path'));
  if (!marked) return null;
  const path = marked.values.get('Path');
  return marked.values.get('IsRelative') === '0' || isAbsolute(path) ? path : join(firefoxDir, path);
}

/**
 * Whether a process's [command] line runs Firefox (or the web-ext that starts it) on the profile [profileDir]: its
 * `-profile` or `--firefox-profile` argument, and that folder exactly.
 */
export function usesProfile(command, profileDir) {
  const lower = command.toLowerCase().replaceAll('/', '\\');
  const wanted = profileDir.toLowerCase().replaceAll('/', '\\').replace(/\\+$/, '');
  for (let at = lower.indexOf('-profile'); at !== -1; at = lower.indexOf('-profile', at + 1)) {
    let value = lower.slice(at + '-profile'.length).replace(/^[\s=]+/, '');
    if (value.startsWith('"')) value = value.slice(1, value.indexOf('"', 1) === -1 ? undefined : value.indexOf('"', 1));
    else value = value.split(/\s/, 1)[0];
    if (value.replace(/\\+$/, '') === wanted) return true;
  }
  return false;
}

/**
 * What to do with a running process whose [command] line is known: `web-ext` for the web-ext of an earlier run on
 * [profileDir] (ended with its Firefox), `firefox` for a Firefox that uses the profile (asked to close; Firefox started
 * without `-profile` uses the default one), or null for anything else (a helper process of Firefox, another profile's).
 */
export function processKind(command, profileDir) {
  if (command.includes('web-ext') && usesProfile(command, profileDir)) return 'web-ext';
  // The program itself (its path, quoted or not, ends in firefox), not an argument such as `node build.mjs --firefox`.
  if (!/^\s*"?([^"]*[\\/])?firefox(\.exe)?"?(\s|$)/i.test(command) || command.includes('-contentproc')) return null;
  if (!command.includes('-profile')) return 'firefox';
  return usesProfile(command, profileDir) ? 'firefox' : null;
}

function firefoxDirectory() {
  if (platform() === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Mozilla', 'Firefox');
  if (platform() === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Firefox');
  return join(homedir(), '.mozilla', 'firefox');
}

/** The profile folder Firefox starts with: PHOTO_CLEANER_FIREFOX_PROFILE, else the default one of this computer. */
function profileFolder() {
  const named = process.env.PHOTO_CLEANER_FIREFOX_PROFILE;
  if (named) return resolve(named);
  const dir = firefoxDirectory();
  const ini = join(dir, 'profiles.ini');
  if (!existsSync(ini)) throw new Error(`Firefox's profile list (${ini}) wasn't found: start Firefox once on its own, or set PHOTO_CLEANER_FIREFOX_PROFILE to the profile folder.`);
  const found = defaultProfilePath(readFileSync(ini, 'utf8'), dir);
  if (found === null || !existsSync(found)) throw new Error(`Firefox's default profile wasn't found in ${ini}: set PHOTO_CLEANER_FIREFOX_PROFILE to the profile folder.`);
  return found;
}

/** The Firefox to run: PHOTO_CLEANER_FIREFOX, else where it is usually installed. */
function firefoxPath() {
  const named = process.env.PHOTO_CLEANER_FIREFOX;
  if (named) return named;
  const candidates = platform() === 'win32'
    ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Mozilla Firefox', 'firefox.exe'), join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Mozilla Firefox', 'firefox.exe')]
    : platform() === 'darwin' ? ['/Applications/Firefox.app/Contents/MacOS/firefox'] : ['/usr/bin/firefox'];
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error(`Firefox wasn't found (looked in ${candidates.join(', ')}). Install it, or set PHOTO_CLEANER_FIREFOX to its program.`);
  return found;
}

/** The running processes that matter for [profileDir]: [{ pid, kind }] (see [processKind]). */
function runningFor(profileDir) {
  let lines;
  if (platform() === 'win32') {
    const script = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine } | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }";
    const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`The running programs couldn't be listed: ${result.stderr}`);
    lines = result.stdout.split(/\r?\n/).map((line) => line.split('\t'));
  } else {
    const result = spawnSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`The running programs couldn't be listed: ${result.stderr}`);
    lines = result.stdout.split('\n').map((line) => { const m = /^\s*(\d+)\s+(.*)$/.exec(line); return m ? [m[1], m[2]] : []; });
  }
  return lines
    .filter(([pid, command]) => pid && command && Number(pid) !== process.pid)
    .map(([pid, command]) => ({ pid: Number(pid), kind: processKind(command, profileDir) }))
    .filter((p) => p.kind !== null);
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Closes Firefox on [profileDir]: the web-ext of an earlier run is ended with the Firefox it started; any other Firefox
 * is asked to close like a window is, so its tabs come back when it starts again (never ended by force).
 */
async function closeFirefox(profileDir) {
  const running = runningFor(profileDir);
  if (running.length === 0) return false;
  for (const p of running.filter((r) => r.kind === 'web-ext')) {
    if (platform() === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(p.pid)], { stdio: 'ignore' });
    else process.kill(p.pid, 'SIGTERM');
  }
  for (const p of runningFor(profileDir).filter((r) => r.kind === 'firefox')) {
    if (platform() === 'win32') spawnSync('taskkill', ['/PID', String(p.pid)], { stdio: 'ignore' });
    else process.kill(p.pid, 'SIGTERM');
  }
  for (let i = 0; i < 40 && runningFor(profileDir).length > 0; i++) await pause(500);
  if (runningFor(profileDir).length > 0) throw new Error('Firefox did not close (it may be asking whether to close its tabs). Close it yourself, then run again.');
  return true;
}

async function main() {
  if (process.argv.length > 2) throw new Error(`Unknown option ${process.argv[2]}: npm run try:firefox takes none.`);
  const extensionRoot = resolve(import.meta.dirname, '..');
  const sourceDir = join(extensionRoot, 'dist-firefox');
  const manifestPath = join(sourceDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`There is no Firefox build in ${sourceDir} yet: run npm run build:firefox first.`);
  const built = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const firefox = firefoxPath();
  const profileDir = profileFolder();

  if (await closeFirefox(profileDir)) console.log('Closed Firefox, to start it with this build.');

  // web-ext keeps running to reload the add-on after a rebuild; the Firefox is its child, so both end together.
  const child = spawn(process.execPath, [npxCli(), ...webExtArgs(profileDir, sourceDir, firefox)], { cwd: extensionRoot, detached: true, stdio: 'ignore' });
  child.unref();
  console.log(`Starting Firefox with Photo Cleaner ${built.version_name ?? built.version} from ${sourceDir} (profile ${profileDir}). The first run fetches web-ext, so it may take a moment.`);
}

/** npm's own npx program, run by node itself, so no shell has to be started for it. */
function npxCli() {
  const beside = join(resolve(process.execPath, '..'), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  const lib = join(resolve(process.execPath, '..', '..'), 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js');
  const found = [beside, lib].find((path) => existsSync(path));
  if (!found) throw new Error("npm's npx program wasn't found next to node; run npx --yes web-ext@10 run by hand (see the top of scripts/tryInFirefox.mjs).");
  return found;
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
