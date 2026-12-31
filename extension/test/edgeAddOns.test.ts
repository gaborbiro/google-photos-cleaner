import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { tagStoreSubmission } from '../scripts/chromeWebStore.mjs';
import { sentToEdge, submitToEdgeAddOns } from '../scripts/edgeAddOns.mjs';

const PRODUCT = '12345678-90ab-cdef-1234-567890abcdef';
const SUBMISSIONS = `https://api.addons.microsoftedge.microsoft.com/v1/products/${PRODUCT}/submissions`;
type Answer = [number, unknown, string?];
const operation = (status: string, more: Record<string, unknown> = {}) => ({ id: 'op', status, message: null, errorCode: null, errors: null, ...more });

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true }); dir = ''; });
function fixture(responses: Answer[]) {
  dir = mkdtempSync(join(tmpdir(), 'photo-cleaner-edge-'));
  const assetPath = join(dir, 'photo-cleaner-0.4.73.zip');
  writeFileSync(assetPath, Buffer.from('synthetic archive'));
  const fetcher = vi.fn(async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected API call');
    const [status, body, location] = response;
    return new Response(status === 202 ? null : JSON.stringify(body), { status, headers: location ? { Location: location } : {} });
  });
  const wait = vi.fn(async () => {});
  const options = { productId: PRODUCT, clientId: 'synthetic-client', apiKey: 'synthetic-key', version: '0.4.73', assetPath, fetcher, wait };
  return { options, fetcher, wait, calls: () => fetcher.mock.calls as unknown as Array<[string, RequestInit]> };
}

it('uploads the ZIP, waits for it, then publishes the draft and waits for that', async () => {
  const responses: Answer[] = [[202, null, 'upload-op'], [200, operation('InProgress')], [200, operation('Succeeded')],
    [202, null, `${SUBMISSIONS}/operations/publish-op`], [200, operation('Succeeded', { message: 'Successfully created submission with ID 7' })]];
  const { options, calls, wait } = fixture(responses);
  expect(await submitToEdgeAddOns({ ...options, notes: 'Synthetic notes' })).toEqual({ message: 'Successfully created submission with ID 7' });
  expect(calls().map(([url, init]) => [init.method, url])).toEqual([
    ['POST', `${SUBMISSIONS}/draft/package`], ['GET', `${SUBMISSIONS}/draft/package/operations/upload-op`], ['GET', `${SUBMISSIONS}/draft/package/operations/upload-op`],
    ['POST', SUBMISSIONS], ['GET', `${SUBMISSIONS}/operations/publish-op`]]);
  const headers = calls()[0][1].headers as Record<string, string>;
  expect([headers.Authorization, headers['X-ClientID'], headers['Content-Type']]).toEqual(['ApiKey synthetic-key', 'synthetic-client', 'application/zip']);
  expect([calls()[3][1].body, (calls()[3][1].headers as Record<string, string>)['Content-Type']]).toEqual(['Synthetic notes', 'text/plain']);
  expect(wait).toHaveBeenCalledTimes(1);
});

it('only checks when asked to: uploads the ZIP, waits for it and never publishes', async () => {
  const { options, calls } = fixture([[202, null, 'upload-op'], [200, operation('Succeeded')]]);
  expect(await submitToEdgeAddOns({ ...options, checkOnly: true })).toEqual({ message: '' });
  expect(calls().map(([url]) => url)).toEqual([`${SUBMISSIONS}/draft/package`, `${SUBMISSIONS}/draft/package/operations/upload-op`]);
});

it('never publishes when the upload fails, and names the reason', async () => {
  const responses: Answer[] = [[202, null, 'upload-op'], [200, operation('Failed', { message: 'Synthetic bad package', errorCode: 'Synthetic', errors: ['version too low'] })]];
  const { options, fetcher } = fixture(responses);
  await expect(submitToEdgeAddOns(options)).rejects.toThrow('upload failed (Synthetic): Synthetic bad package version too low');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('explains a version still in certification, and an expired key', async () => {
  const responses: Answer[] = [[202, null, 'u'], [200, operation('Succeeded')], [202, null, 'p'], [200, operation('Failed', { errorCode: 'InProgressSubmission' })]];
  const { options } = fixture(responses);
  await expect(submitToEdgeAddOns(options)).rejects.toThrow('Another version is still in certification');
  responses.push([401, {}]);
  await expect(submitToEdgeAddOns(options)).rejects.toThrow('The API key may have expired');
});

it('refuses bad settings, a release that is not three-part, or a ZIP named for another version before calling Edge', async () => {
  const { options, fetcher } = fixture([]);
  await expect(submitToEdgeAddOns({ ...options, apiKey: '' })).rejects.toThrow('API key and version are required');
  await expect(submitToEdgeAddOns({ ...options, productId: 'not-a-guid' })).rejects.toThrow('product ID');
  await expect(submitToEdgeAddOns({ ...options, version: '0.4.73.2' })).rejects.toThrow('version are required');
  await expect(submitToEdgeAddOns({ ...options, version: '0.4.74' })).rejects.toThrow('does not match its version');
  expect(fetcher).not.toHaveBeenCalled();
});

it('gives up on an operation that never finishes, saying what was sent', async () => {
  const responses: Answer[] = [[202, null, 'u'], ...Array.from({ length: 60 }, (): Answer => [200, operation('InProgress')])];
  const { options } = fixture(responses);
  await expect(submitToEdgeAddOns(options)).rejects.toThrow('still in progress after 10 minutes. Nothing was sent for certification.');
});

it('finds an earlier submission by its edge-v tag, and tags a new one', async () => {
  const COMMIT = 'c'.repeat(40);
  const responses: Array<[number, unknown]> = [[404, {}], [200, { object: { sha: COMMIT } }],
    [200, { object: { type: 'commit', sha: COMMIT } }], [404, {}], [201, {}]];
  const fetcher = vi.fn(async () => { const [status, body] = responses.shift()!; return new Response(JSON.stringify(body), { status }); });
  expect(await sentToEdge({ repository: 'owner/repo', version: '0.4.73', token: 't', fetcher })).toBe(false);
  expect(await sentToEdge({ repository: 'owner/repo', version: '0.4.73', token: 't', fetcher })).toBe(true);
  expect(await tagStoreSubmission({ repository: 'owner/repo', version: '0.4.73', token: 't', prefix: 'edge', fetcher })).toEqual({ tag: 'edge-v0.4.73', commit: COMMIT, created: true });
  const urls = (fetcher.mock.calls as unknown as Array<[string]>).map(([url]) => url);
  expect(urls[0]).toBe('https://api.github.com/repos/owner/repo/git/ref/tags/edge-v0.4.73');
  await expect(tagStoreSubmission({ repository: 'owner/repo', version: '0.4.73', token: 't', prefix: 'other' as 'edge', fetcher })).rejects.toThrow('Unknown store tag prefix');
});
