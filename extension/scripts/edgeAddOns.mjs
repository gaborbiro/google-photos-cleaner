// Submit to Chrome Web Store's Edge job: sends a release's ZIP to Microsoft Edge Add-ons (docs/edge-add-ons.md,
// "Submitting from GitHub"). Edge Add-ons API v1.1, which signs in with an API key and a client ID from Partner Center
// → Publish API: upload the package to the draft submission, wait for it, publish the draft (sends it for
// certification), wait for that. Microsoft publishes it after certification; the API has no way to hold it.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { tagStoreSubmission } from './chromeWebStore.mjs';

const API = 'https://api.addons.microsoftedge.microsoft.com/v1';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why Edge refused, in the words the developer needs. Error codes from the API reference's publish-status answers. */
function refusal(stage, operation) {
  const known = {
    InProgressSubmission: 'Another version is still in certification. Wait for it to finish (Partner Center shows it), then run the Edge job again.',
    NoModulesUpdated: 'Edge says nothing changed since the last submission (this version may have been sent already).',
    UnpublishInProgress: 'The extension is being unpublished in Partner Center.',
    CreateNotAllowed: 'The product ID is not an existing extension of this account.',
  };
  const details = [operation.message, ...(operation.errors ?? []).map((e) => (typeof e === 'string' ? e : e?.message))].filter(Boolean).join(' ').slice(0, 500);
  return new Error(`Edge Add-ons ${stage} failed${operation.errorCode ? ` (${operation.errorCode})` : ''}: ${known[operation.errorCode] ?? (details || 'no reason given')}`);
}

/** Upload → wait → publish → wait. Throws, saying what was and wasn't sent, at the first refusal. */
export async function submitToEdgeAddOns({ productId, clientId, apiKey, version, assetPath, notes = '',
  fetcher = fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (!GUID.test(productId ?? '') || !clientId || !apiKey || !/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('Edge product ID, client ID, API key and version are required.');
  if (basename(assetPath) !== `photo-cleaner-${version}.zip`) throw new Error('Release ZIP name does not match its version.');
  const bytes = readFileSync(assetPath);
  if (!bytes.length) throw new Error('Release ZIP is empty.');
  const product = `${API}/products/${productId}/submissions`;

  const request = async (method, url, body, contentType, nothingSent) => {
    const response = await fetcher.call(globalThis, url, { method, headers: { Authorization: `ApiKey ${apiKey}`, 'X-ClientID': clientId, ...(body ? { 'Content-Type': contentType } : {}) },
      ...(body ? { body } : {}), signal: AbortSignal.timeout(120_000) });
    if (!response.ok) {
      const hint = response.status === 401 ? ' The API key may have expired: create a new one in Partner Center → Publish API and update the EDGE_API_KEY secret.' : '';
      throw new Error(`Edge Add-ons ${method} failed (HTTP ${response.status}).${hint} ${nothingSent}`);
    }
    return response;
  };
  // The answer to an upload or publish carries the operation's ID in Location (an ID, or a URL ending in it).
  const operationOf = (response, stage) => {
    const id = (response.headers.get('Location') ?? '').split('/').filter(Boolean).at(-1);
    if (!id) throw new Error(`Edge Add-ons ${stage} gave no operation ID.`);
    return id;
  };
  const settle = async (url, stage, nothingSent) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const operation = await (await request('GET', url, undefined, undefined, nothingSent)).json().catch(() => ({}));
      if (operation.status === 'Succeeded') return operation;
      if (operation.status && operation.status !== 'InProgress') throw refusal(stage, operation);
      await wait(10_000);
    }
    throw new Error(`Edge Add-ons ${stage} was still in progress after 10 minutes. ${nothingSent}`);
  };

  const notSent = 'Nothing was sent for certification.';
  const upload = await request('POST', `${product}/draft/package`, bytes, 'application/zip', notSent);
  await settle(`${product}/draft/package/operations/${operationOf(upload, 'upload')}`, 'upload', notSent);

  const maybeSent = 'Check Partner Center before running it again.';
  const publish = await request('POST', product, notes || `Photo Cleaner ${version}.`, 'text/plain', maybeSent);
  const published = await settle(`${product}/operations/${operationOf(publish, 'publish')}`, 'publish', maybeSent);
  return { message: published.message ?? '' };
}

/** Whether edge-v<version> exists: that version went to Edge already, so a rerun sends nothing. */
export async function sentToEdge({ repository, version, token, fetcher = fetch }) {
  const response = await fetcher.call(globalThis, `https://api.github.com/repos/${repository}/git/ref/tags/edge-v${version}`, {
    method: 'GET', headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(60_000) });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`GitHub GET failed (HTTP ${response.status}) while looking for tag edge-v${version}.`);
  return true;
}

if (import.meta.main) {
  try {
    const version = process.env.RELEASE_VERSION;
    const repository = process.env.GITHUB_REPOSITORY;
    const token = process.env.GITHUB_TOKEN;
    if (await sentToEdge({ repository, version, token })) {
      console.log(`Version ${version} was already sent to Edge Add-ons (tag edge-v${version}); nothing to do.`);
    } else {
      const result = await submitToEdgeAddOns({ productId: process.env.EDGE_PRODUCT_ID, clientId: process.env.EDGE_CLIENT_ID, apiKey: process.env.EDGE_API_KEY,
        version, assetPath: process.env.RELEASE_ASSET_PATH, notes: process.env.EDGE_NOTES });
      console.log(`Sent version ${version} to Edge Add-ons for certification. ${result.message}`);
      try {
        const tagged = await tagStoreSubmission({ repository, version, token, prefix: 'edge' });
        console.log(`${tagged.created ? 'Tagged' : 'Already tagged'} ${tagged.commit.slice(0, 7)} as ${tagged.tag}.`);
      } catch (error) { throw new Error(`The submission went through, but tagging it failed: ${error.message} Add tag edge-v${version} on the release's commit by hand, so a rerun doesn't send it again.`); }
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
