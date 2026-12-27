// A small client for the DevTools protocol of the test account's Edge, started with --remote-debugging-port on
// 127.0.0.1 (Edge only listens there). The check uses it to read Photo Cleaner's pages as a user would see them:
// open a page, run a line of script in it, read what it shows. Nothing here reads cookies or the Google page.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** The extension's ID from its manifest's key, as Chrome and Edge work it out (the key's SHA-256, a–p for 0–f). */
export function extensionId(extensionDir) {
  const key = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8')).key;
  if (!key) throw new Error('The build has no manifest key, so its ID changes with its folder and its data would not carry over.');
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');
}

/** Connects to the browser on [port], waiting up to [waitMs] for it to start listening. */
export async function connect(port, waitMs = 30_000) {
  let version;
  for (const until = Date.now() + waitMs; ; await pause(500)) {
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      break;
    } catch (e) {
      if (Date.now() > until) throw new Error(`The test browser didn't open its debugging port ${port} (${e.message}).`);
    }
  }
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('The debugging connection failed.')); });
  let nextId = 1;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const handler = message.id && waiting.get(message.id);
    if (!handler) return;
    waiting.delete(message.id);
    if (message.error) handler.reject(new Error(`${handler.method}: ${message.error.message}`));
    else handler.resolve(message.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject, method });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  async function attach(targetId) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    return {
      async evaluate(expression) {
        const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (result.exceptionDetails) throw new Error(`In the page: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
        return result.result.value;
      },
      close: () => send('Target.closeTarget', { targetId }),
    };
  }
  return {
    /** The open pages' addresses (to tell whether Google Photos is signed in), without their contents. */
    async pageUrls() {
      return (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').map((t) => t.url);
    },
    /** Opens [url] in a new tab; returns { evaluate(expression), close() } for it. */
    async open(url) {
      const { targetId } = await send('Target.createTarget', { url, background: true });
      return attach(targetId);
    },
    /** Every open page: its target ID, address and type ('page' also covers the extension's hidden pages). */
    async targets() {
      return (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page' || t.type === 'background_page').map((t) => ({ id: t.targetId, url: t.url, type: t.type }));
    },
    /** Takes hold of a page that is already open, by the ID `targets()` gave; same shape as `open`'s. */
    attach,
    /** Closes a page by its target ID, without attaching to it. */
    closeTarget: (targetId) => send('Target.closeTarget', { targetId }),
    close: () => socket.close(),
  };
}
