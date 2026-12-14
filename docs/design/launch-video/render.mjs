// Renders the launch video (video.html) to docs/design/launch-video/out/launch-video.mp4: headless Microsoft Edge draws
// each frame (seek(t) in the page), and ffmpeg encodes them. Nothing moves by itself in the page, so every run gives
// the same video.
//
//   node docs/design/launch-video/render.mjs                 the whole video
//   node docs/design/launch-video/render.mjs --stills 2,15.5 single frames, as out/still-<seconds>.png
//
// Needs Microsoft Edge and ffmpeg (winget install Gyan.FFmpeg; or set FFMPEG to its path). The page is served from the
// repository's root by a small web server of this script's own, on this computer only.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = join(here, 'out');
const WIDTH = 1920, HEIGHT = 1080;

const args = process.argv.slice(2);
const stillsArg = args.indexOf('--stills');
const stills = stillsArg >= 0 ? args[stillsArg + 1].split(',').map(Number) : null;
if (stills && stills.some((t) => !Number.isFinite(t))) throw new Error(`--stills needs seconds, such as 2,15.5: ${args[stillsArg + 1]}`);

function findFfmpeg() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const packages = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Packages');
  if (existsSync(packages)) {
    for (const pkg of readdirSync(packages).filter((name) => name.startsWith('Gyan.FFmpeg'))) {
      for (const build of readdirSync(join(packages, pkg))) {
        const exe = join(packages, pkg, build, 'bin', 'ffmpeg.exe');
        if (existsSync(exe)) return exe;
      }
    }
  }
  return 'ffmpeg';
}

function findEdge() {
  const candidates = [join(process.env['ProgramFiles(x86)'] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), join(process.env.ProgramFiles ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')];
  const edge = candidates.find((path) => existsSync(path));
  if (!edge) throw new Error(`Microsoft Edge not found (looked in ${candidates.join(', ')})`);
  return edge;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };

/** Serves the repository's files to this computer only, so the page can embed the website and read its frames. */
function serve() {
  const server = createServer((req, res) => {
    let url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    // The website's icons are copied in only when it is published (.github/workflows/publish-website.yml).
    const icon = url.match(/^\/site\/(icon-\d+\.png)$/);
    if (icon) url = `/docs/design/branding-v1/${icon[1]}`;
    const path = normalize(join(root, url));
    if (!path.startsWith(root + sep) || !existsSync(path)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream' }).end(readFileSync(path));
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

/** A DevTools protocol connection to the browser; send(method, params, session) answers with the result. */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error(`Could not connect to Edge at ${url}`)); });
  let next = 0;
  const waiting = new Map(), listeners = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id !== undefined) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) w.fail(new Error(`${w.method}: ${msg.error.message}`)); else w.ok(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
    const id = ++next;
    waiting.set(id, { ok, fail, method });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const once = (method) => new Promise((ok) => { const l = (msg) => { if (msg.method === method) { listeners.splice(listeners.indexOf(l), 1); ok(msg.params); } }; listeners.push(l); });
  return { send, once, close: () => ws.close() };
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const server = await serve();
  const port = server.address().port;
  const profile = join(tmpdir(), 'pc-launch-video-profile');
  rmSync(profile, { recursive: true, force: true });
  const edge = spawn(findEdge(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run', '--mute-audio', `--window-size=${WIDTH},${HEIGHT}`, 'about:blank'], { stdio: 'ignore' });
  let cdp;
  try {
    // Edge writes the port it chose, and its address, into the profile.
    const portFile = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 200 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
    if (!existsSync(portFile)) throw new Error('Edge did not start its DevTools endpoint');
    const [devPort, devPath] = readFileSync(portFile, 'utf8').trim().split('\n');
    cdp = await connect(`ws://127.0.0.1:${devPort}${devPath}`);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method, params) => cdp.send(method, params, sessionId);
    await page('Page.enable');
    await page('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
    const loaded = cdp.once('Page.loadEventFired');
    await page('Page.navigate', { url: `http://127.0.0.1:${port}/docs/design/launch-video/video.html` });
    await loaded;
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(`In the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return result.value;
    };
    await evaluate('window.ready');
    const capture = async (t) => {
      await evaluate(`seek(${t})`);
      const { data } = await page('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      return Buffer.from(data, 'base64');
    };

    if (stills) {
      for (const t of stills) {
        const file = join(outDir, `still-${t}.png`);
        writeFileSync(file, await capture(t));
        console.log(file);
      }
      return;
    }

    const fps = await evaluate('FPS'), duration = await evaluate('DURATION'), music = await evaluate('MUSIC');
    const total = Math.round(fps * duration);
    const file = join(outDir, 'launch-video.mp4');
    // The music from its start, brought to YouTube's loudness (-14 LUFS) and faded out over the end card.
    const track = join(here, music.file);
    if (!existsSync(track)) throw new Error(`The music is missing: download "${music.file}" from YouTube's Audio Library to ${track}`);
    const audio = ['-i', track, '-map', '0:v', '-map', '1:a', '-af', `atrim=0:${duration},loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=out:st=${duration - music.fadeOut}:d=${music.fadeOut}`, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-shortest'];
    const ffmpeg = spawn(findFfmpeg(), ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-', ...audio,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file], { stdio: ['pipe', 'inherit', 'inherit'] });
    const finished = new Promise((ok, fail) => { ffmpeg.on('error', fail); ffmpeg.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg ended with code ${code}`)))); });
    const started = Date.now();
    for (let i = 0; i < total; i++) {
      const frame = await capture(i / fps);
      if (!ffmpeg.stdin.write(frame)) await new Promise((r) => ffmpeg.stdin.once('drain', r));
      if (i % fps === 0) process.stdout.write(`\r${(i / fps).toFixed(0)} of ${duration} s`);
    }
    ffmpeg.stdin.end();
    await finished;
    console.log(`\r${file} (${total} frames, ${((Date.now() - started) / 1000).toFixed(0)} s to render)`);
  } finally {
    if (cdp) { await cdp.send('Browser.close').catch(() => {}); cdp.close(); }
    edge.kill();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
