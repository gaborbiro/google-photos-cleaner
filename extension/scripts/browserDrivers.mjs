// Drives the real browsers for the start-up test (browserStartup.mjs), each through its own maker's protocol and without
// a window: Chrome and Edge through DevTools over a pipe (the only way they let a program install an unpacked
// extension), Firefox through WebDriver BiDi. Always a new process on an empty profile: the user's own browsers, open or
// not, are never touched. Both give the same few things:
//   { version, problems, install(folder, zip), open(page) → { evaluate(expression), close() }, close() }
// [problems] fills with every error the extension's pages and background log or leave uncaught.

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { FIREFOX_ID } from './firefoxManifest.mjs';

const WINDOWS_PATHS = {
  chrome: ['Google', 'Chrome', 'Application', 'chrome.exe'],
  edge: ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
  firefox: ['Mozilla Firefox', 'firefox.exe'],
};

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Where [browser] is on this computer: PHOTO_CLEANER_CHROME (_EDGE, _FIREFOX), else where Windows installs it. */
function browserPath(browser) {
  const named = process.env[`PHOTO_CLEANER_${browser.toUpperCase()}`];
  const places = named ? [named] : [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).map((root) => join(root, ...WINDOWS_PATHS[browser]));
  const found = places.find((path) => existsSync(path));
  if (!found) throw new Error(`${browser} was not found; set PHOTO_CLEANER_${browser.toUpperCase()} to its program.`);
  return found;
}

/** Requests with numbered answers over [write]; the caller passes each message that comes in to `receive`. */
function requests(write, onEvent) {
  let nextId = 1;
  const waiting = new Map();
  return {
    send(method, params = {}, extra = {}) {
      return new Promise((done, fail) => {
        const id = nextId++;
        const timer = setTimeout(() => { waiting.delete(id); fail(new Error(`${method}: no answer within 60 s`)); }, 60_000);
        waiting.set(id, { done, fail, method, timer });
        write(JSON.stringify({ id, method, params, ...extra }));
      });
    },
    receive(text) {
      const message = JSON.parse(text);
      const asked = waiting.get(message.id);
      if (!asked) return onEvent(message);
      waiting.delete(message.id);
      clearTimeout(asked.timer);
      if (message.error) asked.fail(new Error(`${asked.method}: ${message.error.message ?? `${message.error}: ${message.message}`}`));
      else asked.done(message.result);
    },
    stop(why) {
      for (const { fail, method, timer } of waiting.values()) { clearTimeout(timer); fail(new Error(`${method}: ${why}`)); }
      waiting.clear();
    },
  };
}

/** Waits for the browser [child] to end by itself, then ends it and what it started (only this test's own processes). */
async function end(child) {
  for (let i = 0; i < 25 && child.exitCode === null; i++) await pause(200);
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

/** An expression whose answer comes back as JSON, whatever the protocol: awaited when it is a promise. */
const asJson = (expression) => `(async () => JSON.stringify((await (${expression})) ?? null))()`;

export async function startChromium(browser, profile) {
  const child = spawn(browserPath(browser), [
    '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-component-update', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const problems = [];
  let id = null;
  const ours = (url) => url.startsWith('chrome-extension://') && (id === null || url.startsWith(`chrome-extension://${id}/`));
  /** Each page or worker being watched: its session → its address. */
  const watched = new Map();
  const channel = requests((text) => child.stdio[3].write(`${text}\0`), ({ method, params, sessionId }) => {
    if (method === 'Target.attachedToTarget') {
      const session = { sessionId: params.sessionId };
      watched.set(params.sessionId, params.targetInfo.url);
      const quiet = (error) => { if (!/session|target|closed/i.test(error.message)) problems.push(error.message); };
      // Held at its first line until its errors are listened to, so none of its start is missed.
      channel.send('Runtime.enable', {}, session).catch(quiet);
      channel.send('Log.enable', {}, session).catch(quiet);
      channel.send('Runtime.runIfWaitingForDebugger', {}, session).catch(quiet);
      return;
    }
    if (method === 'Target.detachedFromTarget') { watched.delete(params.sessionId); return; }
    const note = (text, url) => { if (ours(url || watched.get(sessionId) || '')) problems.push(`${(watched.get(sessionId) || url || '').split('/').pop() || 'page'}: ${text}`); };
    if (method === 'Runtime.exceptionThrown') {
      const { exceptionDetails: e } = params;
      note(e.exception?.description ?? e.text, e.url);
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      note(params.args.map((arg) => arg.description ?? String(arg.value)).join(' '), params.stackTrace?.callFrames[0]?.url);
    } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      note(`${params.entry.text} ${params.entry.url ?? ''}`.trim());
    }
  });
  let rest = '';
  child.stdio[4].setEncoding('utf8').on('data', (data) => {
    const parts = (rest + data).split('\0');
    rest = parts.pop();
    for (const part of parts) channel.receive(part);
  });
  child.stdio[3].on('error', (error) => channel.stop(error.message));
  child.on('error', (error) => channel.stop(error.message));
  child.on('exit', () => channel.stop(`${browser} closed`));

  const { product } = await channel.send('Browser.getVersion');
  await channel.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  return {
    version: product.split('/').pop(),
    problems,
    /** Installs the unpacked extension in [folder]; again on the same folder is an update: the same ID, its data kept. */
    async install(folder) {
      const { id: installed } = await channel.send('Extensions.loadUnpacked', { path: folder });
      if (id !== null && installed !== id) throw new Error(`the update got another ID (${installed}, was ${id})`);
      id = installed;
    },
    async open(page) {
      const { targetId } = await channel.send('Target.createTarget', { url: `chrome-extension://${id}/${page}` });
      const { sessionId } = await channel.send('Target.attachToTarget', { targetId, flatten: true });
      return {
        async evaluate(expression) {
          const { result, exceptionDetails } = await channel.send('Runtime.evaluate', { expression: asJson(expression), awaitPromise: true, returnByValue: true }, { sessionId });
          if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
          return JSON.parse(result.value);
        },
        close: () => channel.send('Target.closeTarget', { targetId }),
      };
    },
    async close() {
      if (child.exitCode === null) await channel.send('Browser.close').catch(() => {}); // it may close before it answers
      await end(child);
    },
  };
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer().on('error', fail).listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

export async function startFirefox(profile) {
  // Firefox gives each add-on a random address; chosen here, so its pages can be opened.
  const uuid = randomUUID();
  const prefs = {
    'extensions.webextensions.uuids': JSON.stringify({ [FIREFOX_ID]: uuid }),
    'browser.shell.checkDefaultBrowser': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'app.update.disabledForTesting': true,
  };
  writeFileSync(join(profile, 'user.js'), Object.entries(prefs).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`).join(''));
  const port = await freePort();
  // Without --wait-for-browser, Windows' firefox.exe starts another process and ends, and that one couldn't be closed.
  const child = spawn(browserPath('firefox'), ['--headless', '--no-remote', '--wait-for-browser', '--profile', profile, `--remote-debugging-port=${port}`, 'about:blank'],
    // Lets the test open the add-on's pages from Firefox's own window; only for this process and its empty profile.
    { stdio: 'ignore', env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  let failed = null;
  child.on('error', (error) => { failed = error; });

  let socket;
  for (const giveUp = Date.now() + 60_000; ; await pause(300)) {
    if (failed) throw failed;
    try {
      socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
      await new Promise((done, fail) => {
        socket.onopen = done;
        socket.onerror = () => fail(new Error('not listening yet'));
        // Asked just as Firefox starts listening, it can take the connection and never answer: asked again then.
        setTimeout(() => fail(new Error('no answer')), 5_000);
      });
      break;
    } catch (error) {
      socket?.close();
      if (Date.now() < giveUp) continue;
      await end(child);
      throw new Error(`Firefox didn't open its debugging port within 60 s (${error.message}).`);
    }
  }
  const problems = [];
  const channel = requests((text) => socket.send(text), ({ method, params }) => {
    if (method !== 'log.entryAdded' || params.level !== 'error') return;
    const from = params.stackTrace?.callFrames[0]?.url ?? '';
    if (from === '' || from.startsWith(`moz-extension://${uuid}/`)) problems.push(`${from.split('/').pop() || 'page'}: ${params.text}`);
  });
  socket.onmessage = (event) => channel.receive(event.data);
  socket.onclose = () => channel.stop('Firefox closed');

  const { capabilities } = await channel.send('session.new', { capabilities: {} });
  await channel.send('session.subscribe', { events: ['log.entryAdded'] });
  return {
    version: capabilities.browserVersion,
    problems,
    /** Installs the add-on in [zip] until Firefox closes; one with the same id is updated, its data kept. */
    async install(_folder, zip) {
      const { extension } = await channel.send('webExtension.install', { extensionData: { type: 'archivePath', path: zip } });
      if (extension !== FIREFOX_ID) throw new Error(`the add-on's id is ${extension}, not ${FIREFOX_ID}`);
    },
    async open(page) {
      // BiDi may not navigate to an add-on's page, so Firefox's own window opens the tab, as its toolbar button does.
      const url = `moz-extension://${uuid}/${page}`;
      const tabs = async () => (await channel.send('browsingContext.getTree', { maxDepth: 0 })).contexts;
      const before = new Set((await tabs()).map((tab) => tab.context));
      const [window] = (await channel.send('browsingContext.getTree', { maxDepth: 0, 'moz:scope': 'chrome' })).contexts;
      const opened = await channel.send('script.evaluate', { target: { context: window.context }, awaitPromise: false,
        expression: `void (gBrowser.selectedTab = gBrowser.addTab(${JSON.stringify(url)}, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }))` });
      if (opened.type === 'exception') throw new Error(opened.exceptionDetails.text);
      let context;
      for (const giveUp = Date.now() + 20_000; !context; await pause(100)) {
        context = (await tabs()).find((tab) => !before.has(tab.context) && tab.url.startsWith(`moz-extension://${uuid}/`))?.context;
        if (!context && Date.now() > giveUp) throw new Error(`Firefox didn't open ${page} within 20 s`);
      }
      return {
        async evaluate(expression) {
          const answer = await channel.send('script.evaluate', { expression: asJson(expression), target: { context }, awaitPromise: true });
          if (answer.type === 'exception') throw new Error(answer.exceptionDetails.text);
          return JSON.parse(answer.result.value);
        },
        close: () => channel.send('browsingContext.close', { context }),
      };
    },
    async close() {
      if (child.exitCode === null) await channel.send('browser.close').catch(() => {}); // it may close before it answers
      await end(child);
    },
  };
}
