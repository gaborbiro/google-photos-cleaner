// `npm run try`: opens this checkout's local build (dist-app) in a browser of its own, so builds of several
// branches can be tried side by side, each with its own Photo Cleaner data, sign-in and lab folder.
//
// Each checkout gets its own browser data folder, named after its worktree (scripts/worktree.mjs), or "main" for
// the main checkout: <PHOTO_CLEANER_BROWSERS, else ~/PhotoCleaner-browsers>/<name>. The browser is Microsoft Edge:
// Google Chrome no longer loads an unpacked extension from the command line (--load-extension, removed in Chrome
// 137), Edge still does, so nothing needs loading by hand. PHOTO_CLEANER_BROWSER names another browser that does.
//
// The first time, a worktree's browser starts as a copy of the main one (or of --from <name>), so it is signed in
// and has the scan and the analysis already; the main one has to be closed for that, as a browser's data can't be
// copied safely while it runs. Run again after a rebuild: an instance already open is closed and opened again, so
// it loads the new build.
//
//   npm run try                  open (or reopen) this checkout's browser
//   npm run try -- --from <name> the first time, copy <name>'s browser instead of main's
//   npm run try -- --empty       the first time, start with nothing (sign in, scan and analyse in it)
//   npm run try -- --forget      close this checkout's browser and delete its data folder
//   npm run try -- --days-ahead <n>  build again pretending <n> days have passed (scripts/pretendClock.mjs), then
//                                open it; a worktree's browser only, as what it saves carries the pretend times
//
// A build pretending days have passed stays so until built again without it (npm run build); npm run try says so.

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { parseDaysAhead } from './pretendClock.mjs';
import { worktreeLabel } from './worktree.mjs';

/** Where Photo Cleaner's own browser opens. */
export const START_URL = 'https://photos.google.com/';

/** The main checkout's browser: the one a worktree's is copied from, unless told otherwise. */
export const MAIN = 'main';

/** Folders of a browser's data that are only caches, and its lock files: not copied. */
const NOT_COPIED = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache', 'GraphiteDawnCache', 'Crashpad', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile']);

/**
 * What `npm run try` was asked: [from] the browser to copy, [empty] to start with nothing, [forget] to delete it,
 * [daysAhead] days to pretend have passed (0: build nothing, open the build as it is).
 */
export function parseTryArgs(argv) {
  const options = { from: MAIN, empty: false, forget: false, daysAhead: 0 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--empty') options.empty = true;
    else if (arg === '--days-ahead') {
      options.daysAhead = parseDaysAhead(argv.slice(i, i + 2));
      i++;
    }
    else if (arg === '--forget') options.forget = true;
    else if (arg === '--from') {
      const name = argv[++i];
      if (!name || name.startsWith('--')) throw new Error('--from needs the name of a browser to copy, e.g. --from main');
      options.from = name;
    } else throw new Error(`Unknown option ${arg}. Use --from <name>, --empty, --forget or --days-ahead <n>.`);
  }
  if (options.empty && options.from !== MAIN) throw new Error('Use either --empty or --from, not both.');
  if (options.forget && options.daysAhead > 0) throw new Error('Use either --forget or --days-ahead, not both.');
  return options;
}

/** The browser's command line: its own data folder, this checkout's build, Google Photos. */
export function browserArgs(dataDir, extensionDir) {
  return [`--user-data-dir=${dataDir}`, `--load-extension=${extensionDir}`, '--no-first-run', '--no-default-browser-check', START_URL];
}

/**
 * Whether a file or folder of a browser's data is copied to a new one: everything but caches and lock files. Its name
 * is read after the last / or \, as either may separate folders on Windows, so it answers the same on every system
 * (node:path's basename only knows the separators of the system it runs on).
 */
export function copied(path) {
  return !NOT_COPIED.has(path.split(/[\\/]/).pop());
}

/**
 * Whether a process's [command] line runs a browser on [dataDir]: its `--user-data-dir`, quoted or not (Node quotes
 * it when it starts the browser; the browser's own helpers repeat it either way), and that folder exactly, not one
 * whose name only starts the same ("main" is not "main-old").
 */
export function usesDataDir(command, dataDir) {
  const flag = '--user-data-dir=';
  const lower = command.toLowerCase();
  const wanted = dataDir.toLowerCase();
  for (let at = lower.indexOf(flag); at !== -1; at = lower.indexOf(flag, at + 1)) {
    let value = lower.slice(at + flag.length);
    if (value.startsWith('"')) value = value.slice(1, value.indexOf('"', 1) === -1 ? undefined : value.indexOf('"', 1));
    else value = value.split(/\s/, 1)[0];
    if (value.replace(/[\\/]+$/, '') === wanted.replace(/[\\/]+$/, '')) return true;
  }
  return false;
}

/** The browser to run: PHOTO_CLEANER_BROWSER, else Microsoft Edge where it is usually installed. */
function browserPath() {
  const named = process.env.PHOTO_CLEANER_BROWSER;
  if (named) return named;
  const candidates = platform() === 'win32'
    ? [join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')]
    : platform() === 'darwin' ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] : ['/usr/bin/microsoft-edge'];
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error(`Microsoft Edge wasn't found (looked in ${candidates.join(', ')}). Install it, or set PHOTO_CLEANER_BROWSER to a browser that loads an extension with --load-extension.`);
  return found;
}

/** The processes of the browser using [dataDir], main process first: [{ pid, main }]. */
function browserProcesses(dataDir) {
  let lines;
  if (platform() === 'win32') {
    const script = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine } | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }";
    const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`The running browsers couldn't be listed: ${result.stderr}`);
    lines = result.stdout.split(/\r?\n/).map((line) => line.split('\t'));
  } else {
    const result = spawnSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`The running browsers couldn't be listed: ${result.stderr}`);
    lines = result.stdout.split('\n').map((line) => { const m = /^\s*(\d+)\s+(.*)$/.exec(line); return m ? [m[1], m[2]] : []; });
  }
  return lines
    .filter(([pid, command]) => pid && command && usesDataDir(command, dataDir))
    .map(([pid, command]) => ({ pid: Number(pid), main: !command.includes('--type=') }))
    .sort((a, b) => Number(b.main) - Number(a.main));
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Closes the browser using [dataDir]: asks its windows to close, then ends it if it hasn't within 10 s. */
async function closeBrowser(dataDir) {
  const main = browserProcesses(dataDir).find((p) => p.main);
  if (!main) return false;
  if (platform() === 'win32') spawnSync('taskkill', ['/PID', String(main.pid)], { stdio: 'ignore' });
  else process.kill(main.pid, 'SIGTERM');
  for (let i = 0; i < 20 && browserProcesses(dataDir).length > 0; i++) await pause(500);
  const left = browserProcesses(dataDir);
  if (left.length > 0) {
    if (platform() === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(main.pid)], { stdio: 'ignore' });
    else for (const p of left) process.kill(p.pid, 'SIGKILL');
    for (let i = 0; i < 10 && browserProcesses(dataDir).length > 0; i++) await pause(500);
    if (browserProcesses(dataDir).length > 0) throw new Error(`The browser using ${dataDir} didn't close; close it by hand and run again.`);
  }
  return true;
}

async function main() {
  const options = parseTryArgs(process.argv.slice(2));
  const extensionRoot = resolve(import.meta.dirname, '..');
  const name = worktreeLabel(extensionRoot) ?? MAIN;
  const browsers = process.env.PHOTO_CLEANER_BROWSERS || join(homedir(), 'PhotoCleaner-browsers');
  const dataDir = join(browsers, name);

  if (options.forget) {
    if (name === MAIN) throw new Error("--forget is for a worktree's browser; the main one is the one the others are copied from. Delete it by hand if you mean to.");
    await closeBrowser(dataDir);
    rmSync(dataDir, { recursive: true, force: true });
    console.log(`Deleted the browser of ${name} (${dataDir}).`);
    return;
  }

  if (options.daysAhead > 0) {
    // The main browser is the one worktrees' are copied from: pretend times saved there would spread to them all.
    if (name === MAIN) throw new Error("--days-ahead is for a worktree's browser: what it saves carries the pretend times, and the main one is copied to the others.");
    const built = spawnSync(process.execPath, ['build.mjs', '--days-ahead', String(options.daysAhead)], { cwd: extensionRoot, stdio: 'inherit' });
    if (built.status !== 0) throw new Error('The build failed; nothing was opened.');
  }

  const extensionDir = join(extensionRoot, 'dist-app');
  const manifestPath = join(extensionDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`There is no build in ${extensionDir} yet: run npm run build first.`);
  const built = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const browser = browserPath();

  if (await closeBrowser(dataDir)) console.log(`Closed the browser of ${name}, to open it with the new build.`);

  if (!existsSync(dataDir)) {
    const source = join(browsers, options.from);
    if (options.empty || name === options.from || !existsSync(source)) {
      console.log(options.empty || name === options.from
        ? `A new, empty browser for ${name}: sign in to Google Photos in it, then scan and analyse.`
        : `There is no "${options.from}" browser to copy yet, so ${name}'s starts empty: sign in to Google Photos in it, then scan and analyse. (Run npm run try in the main checkout once and set it up there, and later worktrees start as a copy of it.)`);
    } else {
      if (browserProcesses(source).length > 0) {
        throw new Error(`The "${options.from}" browser is open, and a browser's data can't be copied safely while it runs. Close that window (only it) and run again, or run with --empty to start with nothing.`);
      }
      console.log(`Copying the "${options.from}" browser (sign-in, scan, analysis and choices) for ${name}…`);
      cpSync(source, dataDir, { recursive: true, filter: copied });
    }
  }

  const child = spawn(browser, browserArgs(dataDir, extensionDir), { detached: true, stdio: 'ignore' });
  child.unref();
  console.log(`Opened ${name}'s browser: Photo Cleaner ${built.version_name ?? built.version} from ${extensionDir}, data in ${dataDir}.`);
  if (/\bdays? ahead\b/.test(built.version_name ?? '')) {
    console.log('This build pretends days have passed. To go back: npm run build, then npm run try -- --forget and npm run try (what it saved carries the pretend times).');
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
