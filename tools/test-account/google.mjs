// Signing in to the test account and Google's official Photos Library API, for filling the account only. Since
// March 2025 this API can upload, create albums and add to them only what this app made itself, which is all the
// filler needs. Photo Cleaner itself never uses it (it can't read a library or trash anything).
//
// Sign-in: the OAuth client of the "Photo Cleaner test" Cloud project (oauth-client.json, a desktop app), with a
// one-time consent in the test account's own Edge window; the tokens stay in the local folder, never in the
// repository. Nothing here logs tokens, IDs or titles.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

export const SCOPES = [
  'https://www.googleapis.com/auth/photoslibrary.appendonly',
  'https://www.googleapis.com/auth/photoslibrary.edit.appcreateddata',
  'https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata',
];
const API = 'https://photoslibrary.googleapis.com/v1';

/** The OAuth client from the Cloud console's "Download JSON" (a desktop app). */
export function readClient(localDir) {
  const path = join(localDir, 'oauth-client.json');
  if (!existsSync(path)) throw new Error(`No OAuth client at ${path}: download the desktop client's JSON from the Cloud console there.`);
  const installed = JSON.parse(readFileSync(path, 'utf8')).installed;
  if (!installed?.client_id || !installed?.client_secret) throw new Error(`${path} is not a desktop app's client (no "installed" client_id and client_secret).`);
  return { id: installed.client_id, secret: installed.client_secret };
}

/** Opens [url] in the test account's own Edge (its data folder), never in the user's everyday browser. */
function openInTestEdge(url, browserDir) {
  if (!existsSync(browserDir)) throw new Error(`No test browser at ${browserDir}: open it once and sign in to the test account there.`);
  // Edge itself, not through cmd's "start": the address's "&" would split the command there.
  const child = spawn(edgePath(), [`--user-data-dir=${browserDir}`, url], { detached: true, stdio: 'ignore' });
  child.unref();
}

/** Microsoft Edge on this computer (as extension/scripts/tryInBrowser.mjs finds it). */
function edgePath() {
  const found = [
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].find((path) => existsSync(path));
  if (!found) throw new Error('Microsoft Edge was not found; the test account signs in with its own Edge data folder.');
  return found;
}

const base64url = (bytes) => bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The one-time consent: a loopback redirect with PKCE. Resolves with the token answer. */
async function consent(client, browserDir) {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const state = base64url(randomBytes(16));
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const code = await new Promise((resolve, reject) => {
    server.on('request', (req, res) => {
      const url = new URL(req.url, redirect);
      if (url.pathname !== '/') { res.writeHead(404).end(); return; }
      const error = url.searchParams.get('error');
      const ok = !error && url.searchParams.get('state') === state && url.searchParams.get('code');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(ok ? 'Signed in. You can close this tab and go back to the terminal.' : 'Sign-in did not finish. See the terminal.');
      if (ok) resolve(url.searchParams.get('code'));
      else reject(new Error(error ? `Google said: ${error}` : 'The answer did not match this sign-in (state).'));
    });
    const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    for (const [k, v] of Object.entries({ client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' })) auth.searchParams.set(k, v);
    console.log('Opening Google\'s sign-in in the test account\'s Edge. Allow access there; this waits.');
    openInTestEdge(auth.toString(), browserDir);
  }).finally(() => server.close());
  return tokenRequest({ client_id: client.id, client_secret: client.secret, code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code' });
}

async function tokenRequest(form) {
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(form) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google refused the token request (${res.status} ${body.error ?? ''}${body.error_description ? `: ${body.error_description}` : ''}).`);
  return body;
}

/**
 * Access to the API: the saved tokens in [localDir]/token.json, refreshed when out of date, else a new consent.
 * A testing app's refresh token lasts 7 days; after that it asks for consent again.
 */
export function signIn(localDir, browserDir) {
  const client = readClient(localDir);
  const tokenPath = join(localDir, 'token.json');
  let saved = existsSync(tokenPath) ? JSON.parse(readFileSync(tokenPath, 'utf8')) : null;
  const save = (answer) => {
    saved = { refresh_token: answer.refresh_token ?? saved?.refresh_token, access_token: answer.access_token, expires_at_ms: Date.now() + (answer.expires_in - 60) * 1000 };
    writeFileSync(tokenPath, JSON.stringify(saved, null, 2));
  };
  // One sign-in at a time: uploads run side by side, and each would otherwise open a consent page of its own.
  let pending = null;
  return function accessToken() {
    if (saved?.access_token && saved.expires_at_ms > Date.now()) return Promise.resolve(saved.access_token);
    pending ??= renew().finally(() => { pending = null; });
    return pending;
  };
  async function renew() {
    if (saved?.refresh_token) {
      try {
        save(await tokenRequest({ client_id: client.id, client_secret: client.secret, refresh_token: saved.refresh_token, grant_type: 'refresh_token' }));
        return saved.access_token;
      } catch (e) {
        console.log(`The saved sign-in no longer works (${e.message}); asking again.`);
      }
    }
    save(await consent(client, browserDir));
    return saved.access_token;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The API's calls, retried with growing waits on 429 and 5xx (Google's own advice); any other failure stops. */
export function photosApi(accessToken) {
  async function call(method, path, { json, bytes, headers = {} } = {}) {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${API}${path}`, {
        method,
        headers: { authorization: `Bearer ${await accessToken()}`, ...(json ? { 'content-type': 'application/json' } : {}), ...headers },
        body: json ? JSON.stringify(json) : bytes,
      });
      if (res.ok) return res;
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 6) {
        const waitMs = 2000 * 2 ** (attempt - 1);
        console.log(`  Google answered ${res.status}; waiting ${waitMs / 1000} s and trying again (${attempt}/5).`);
        await sleep(waitMs);
        continue;
      }
      throw new Error(`${method} ${path.split('?')[0].replace(/albums\/[^:/]+/, 'albums/…')} failed: ${res.status} ${text.slice(0, 300)}`);
    }
  }
  return {
    /** Uploads a file's bytes; returns the upload token (valid a day). */
    async upload(bytes, mimeType) {
      const res = await call('POST', '/uploads', { bytes, headers: { 'content-type': 'application/octet-stream', 'x-goog-upload-content-type': mimeType, 'x-goog-upload-protocol': 'raw' } });
      return (await res.text()).trim();
    },
    /** Makes media items of up to 50 uploads; returns Google's result for each, in order. */
    async createItems(uploads) {
      if (uploads.length > 50) throw new Error('At most 50 items at a time');
      const res = await call('POST', '/mediaItems:batchCreate', { json: { newMediaItems: uploads.map((u) => ({ description: u.description, simpleMediaItem: { uploadToken: u.token, fileName: u.fileName } })) } });
      return (await res.json()).newMediaItemResults ?? [];
    },
    async createAlbum(title) {
      return (await (await call('POST', '/albums', { json: { album: { title } } })).json()).id;
    },
    /** Adds up to 50 of this app's items to one of its albums. */
    async addToAlbum(albumId, mediaItemIds) {
      if (mediaItemIds.length > 50) throw new Error('At most 50 items at a time');
      await call('POST', `/albums/${encodeURIComponent(albumId)}:batchAddMediaItems`, { json: { mediaItemIds } });
    },
  };
}
