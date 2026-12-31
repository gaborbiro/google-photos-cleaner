// Submit to Chrome Web Store's Firefox job: sends a release's add-on ZIP, with its source ZIP, to Firefox Add-ons
// (docs/firefox-add-ons.md, "Submitting from GitHub"). addons.mozilla.org's API v5: upload the add-on, wait for
// Mozilla's checks, make a version of it with the sources, and copy the last version's notes for the reviewers (they
// hold the test account, so they are never logged). Mozilla signs and publishes it; the API has no way to hold it.
// The very first version is submitted by hand, as the listing is written then: until there is one, nothing is sent.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { sentToStore, tagStoreSubmission } from './chromeWebStore.mjs';
import { FIREFOX_ID } from './firefoxManifest.mjs';

const API = 'https://addons.mozilla.org/api/v5/addons';

/** The one-time sign-in for a request: a JSON Web Token signed with the API secret, good for a few minutes. */
export function signIn(apiKey, apiSecret, nowMs = Date.now()) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat = Math.floor(nowMs / 1000);
  const unsigned = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ iss: apiKey, jti: randomUUID(), iat, exp: iat + 240 })}`;
  return `${unsigned}.${createHmac('sha256', apiSecret).update(unsigned).digest('base64url')}`;
}

function zipFile(path, name) {
  if (basename(path ?? '') !== name) throw new Error(`Release ZIP name does not match its version: expected ${name}.`);
  const bytes = readFileSync(path);
  if (!bytes.length) throw new Error(`${name} is empty.`);
  return new File([bytes], name, { type: 'application/zip' });
}

/**
 * Sends [version]. `sent`: a new version went to Mozilla. `already`: Mozilla has it (a rerun, or sent by hand).
 * `unlisted`: there is no listing yet, so nothing was sent. `checked`: with [checkOnly], the add-on passed Mozilla's checks
 * and nothing was sent. [warnings]: what didn't work but didn't stop it.
 */
export async function submitToFirefoxAddOns({ apiKey, apiSecret, version, assetPath, sourcePath, releaseNotes = '', checkOnly = false,
  fetcher = fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (!apiKey || !apiSecret || !/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('Firefox API key, API secret and version are required.');
  const addOnZip = zipFile(assetPath, `photo-cleaner-firefox-${version}.zip`);
  const sourceZip = zipFile(sourcePath, `photo-cleaner-firefox-${version}-source.zip`);
  const addOn = `${API}/addon/${encodeURIComponent(FIREFOX_ID)}`;
  const warnings = [];

  /** The answer, or null for a 404 when [missing] is allowed. [body]: a FormData, or an object sent as JSON. */
  const request = async (method, url, { body, missing = false, state }) => {
    const form = body instanceof FormData;
    const response = await fetcher.call(globalThis, url, { method,
      headers: { Authorization: `JWT ${signIn(apiKey, apiSecret)}`, ...(body && !form ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(180_000) });
    if (missing && response.status === 404) return null;
    if (!response.ok) {
      const hint = response.status === 401 ? ' Check FIREFOX_API_KEY and FIREFOX_API_SECRET against the Developer Hub → Manage API Keys.' : '';
      const reason = response.status === 401 ? '' : ` ${(await response.text().catch(() => '')).slice(0, 500)}`;
      throw new Error(`Firefox Add-ons ${method} ${url.slice(API.length).split('?')[0]} failed (HTTP ${response.status}).${hint}${reason} ${state}`);
    }
    return response.json();
  };

  const notSent = 'Nothing was sent for review.';
  const listing = await request('GET', `${addOn}/`, { missing: true, state: notSent });
  if (!listing) return { outcome: 'unlisted', warnings };

  const sources = () => { const form = new FormData(); form.set('source', sourceZip); return form; };
  const existing = await request('GET', `${addOn}/versions/v${version}/`, { missing: true, state: notSent });
  if (existing) {
    // Sent by hand without its sources: Mozilla needs them with every version.
    if (!existing.source && !checkOnly) await request('PATCH', `${addOn}/versions/${existing.id}/`, { body: sources(), state: `Version ${version} is at Mozilla, but without its sources.` });
    return { outcome: 'already', warnings };
  }

  const earlier = await request('GET', `${addOn}/versions/?filter=all_without_unlisted`, { state: notSent });
  const last = (earlier.results ?? []).toSorted((a, b) => b.id - a.id)[0];

  const upload = new FormData();
  upload.set('upload', addOnZip);
  upload.set('channel', 'listed');
  const { uuid } = await request('POST', `${API}/upload/`, { body: upload, state: notSent });
  if (!uuid) throw new Error(`Firefox Add-ons gave the upload no ID. ${notSent}`);
  // Here Mozilla looks the add-on up by its number or slug only: the GUID, fine in the paths, gets a 404.
  let checked = null;
  for (let attempt = 0; attempt < 120 && !checked; attempt++) {
    const answer = await request('GET', `${API}/upload/${uuid}/?full_check=true&addon=${listing.id}`, { state: notSent });
    if (answer.processed) checked = answer;
    else await wait(5_000);
  }
  if (!checked) throw new Error(`Mozilla's checks were still running after 10 minutes. ${notSent}`);
  if (!checked.valid) {
    const errors = (checked.validation?.messages ?? []).filter((m) => m.type === 'error').map((m) => m.message).join(' ').slice(0, 800);
    throw new Error(`Mozilla's checks refused the add-on: ${errors || 'no reason given'} ${notSent}`);
  }

  if (checkOnly) return { outcome: 'checked', warnings };

  const body = sources();
  body.set('upload', uuid);
  const created = await request('POST', `${addOn}/versions/`, { body, state: 'Check the Developer Hub before running it again.' });

  // Sent. The notes can't go with the files in one request; without them the version is still in.
  try {
    const notes = last?.approval_notes;
    if (!notes) warnings.push('The last version has no notes for the reviewers to copy. Add them to this one in the Developer Hub (docs/firefox-add-ons.md, "Notes for reviewers").');
    const edit = { ...(notes ? { approval_notes: notes } : {}), ...(releaseNotes ? { release_notes: { 'en-US': releaseNotes } } : {}) };
    if (Object.keys(edit).length > 0) await request('PATCH', `${addOn}/versions/${created.id}/`, { body: edit, state: '' });
  } catch (error) {
    // Only the status: Mozilla's answer could repeat the notes.
    const status = /HTTP \d+/.exec(error.message)?.[0] ?? 'no answer';
    warnings.push(`The version was sent, but its notes for the reviewers were not (${status}). Add them in the Developer Hub.`);
  }
  return { outcome: 'sent', warnings };
}

if (import.meta.main) {
  try {
    const version = process.env.RELEASE_VERSION;
    const repository = process.env.GITHUB_REPOSITORY;
    const token = process.env.GITHUB_TOKEN;
    const checkOnly = process.env.CHECK_ONLY === 'true';
    if (await sentToStore({ repository, version, token, prefix: 'firefox' })) {
      console.log(`Version ${version} was already sent to Firefox Add-ons (tag firefox-v${version}); nothing to do.`);
    } else {
      const { outcome, warnings } = await submitToFirefoxAddOns({ checkOnly, apiKey: process.env.FIREFOX_API_KEY, apiSecret: process.env.FIREFOX_API_SECRET, version,
        assetPath: process.env.RELEASE_ASSET_PATH, sourcePath: process.env.RELEASE_SOURCE_PATH, releaseNotes: process.env.FIREFOX_RELEASE_NOTES });
      for (const warning of warnings) console.log(`::warning title=Firefox Add-ons::${warning}`);
      if (outcome === 'unlisted') {
        console.log(`::warning title=Not sent to Firefox::Photo Cleaner has no listing on Firefox Add-ons yet. Submit the first version by hand with the two photo-cleaner-firefox ZIPs of release v${version} (docs/firefox-add-ons.md, "First submission").`);
      } else if (checkOnly) {
        console.log(outcome === 'already' ? `Firefox Add-ons already has version ${version}.` : `Version ${version} passed Mozilla's checks. Not sent for review yet.`);
      } else {
        console.log(outcome === 'already' ? `Firefox Add-ons already has version ${version}.` : `Sent version ${version} to Firefox Add-ons.`);
        try {
          const tagged = await tagStoreSubmission({ repository, version, token, prefix: 'firefox' });
          console.log(`${tagged.created ? 'Tagged' : 'Already tagged'} ${tagged.commit.slice(0, 7)} as ${tagged.tag}.`);
        } catch (error) { throw new Error(`The submission went through, but tagging it failed: ${error.message} Run the Firefox job again: it only adds the tag.`); }
      }
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
