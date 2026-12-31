import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { sentToStore, tagStoreSubmission } from '../scripts/chromeWebStore.mjs';
import { signIn, submitToFirefoxAddOns } from '../scripts/firefoxAddOns.mjs';

const API = 'https://addons.mozilla.org/api/v5/addons';
const ADD_ON = `${API}/addon/photo-cleaner%40photocleaner.org`;
const CHECK = `${API}/upload/synthetic-uuid/?full_check=true&addon=5`;
const NOTES = 'Synthetic notes with a test account';
type Answer = [number, unknown];

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true }); dir = ''; });
function fixture(responses: Answer[]) {
  dir = mkdtempSync(join(tmpdir(), 'photo-cleaner-firefox-'));
  const assetPath = join(dir, 'photo-cleaner-firefox-0.4.73.zip');
  const sourcePath = join(dir, 'photo-cleaner-firefox-0.4.73-source.zip');
  writeFileSync(assetPath, 'synthetic add-on');
  writeFileSync(sourcePath, 'synthetic sources');
  const fetcher = vi.fn(async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected API call');
    return new Response(JSON.stringify(response[1]), { status: response[0] });
  });
  const wait = vi.fn(async () => {});
  const options = { apiKey: 'user:1:2', apiSecret: 'synthetic-secret', version: '0.4.73', assetPath, sourcePath, fetcher, wait };
  const calls = () => fetcher.mock.calls as unknown as Array<[string, RequestInit]>;
  return { options, fetcher, wait, calls, sent: () => calls().map(([url, init]) => [init.method, url]) };
}
const listed: Answer = [200, { id: 5 }];
const noSuchVersion: Answer = [404, {}];
const versions: Answer = [200, { results: [{ id: 10, approval_notes: 'Older notes' }, { id: 11, approval_notes: NOTES }] }];

it('uploads the add-on, waits for Mozilla\'s checks, then sends it with its sources and the last version\'s notes', async () => {
  const { options, calls, sent, wait } = fixture([listed, noSuchVersion, versions, [201, { uuid: 'synthetic-uuid' }],
    [200, { processed: false }], [200, { processed: true, valid: true }], [201, { id: 12 }], [200, {}]]);
  expect(await submitToFirefoxAddOns({ ...options, releaseNotes: 'What changed' })).toEqual({ outcome: 'sent', warnings: [] });
  expect(sent()).toEqual([['GET', `${ADD_ON}/`], ['GET', `${ADD_ON}/versions/v0.4.73/`], ['GET', `${ADD_ON}/versions/?filter=all_without_unlisted`],
    ['POST', `${API}/upload/`], ['GET', CHECK], ['GET', CHECK], ['POST', `${ADD_ON}/versions/`], ['PATCH', `${ADD_ON}/versions/12/`]]);
  const upload = calls()[3]![1].body as FormData;
  expect(upload.get('channel')).toBe('listed');
  expect(await (upload.get('upload') as File).text()).toBe('synthetic add-on');
  const version = calls()[6]![1].body as FormData;
  expect(version.get('upload')).toBe('synthetic-uuid');
  expect((version.get('source') as File).name).toBe('photo-cleaner-firefox-0.4.73-source.zip');
  expect(await (version.get('source') as File).text()).toBe('synthetic sources');
  expect(JSON.parse(calls()[7]![1].body as string)).toEqual({ approval_notes: NOTES, release_notes: { 'en-US': 'What changed' } });
  // Multipart requests get their type, with its boundary, from fetch itself.
  expect(calls().map(([, init]) => (init.headers as Record<string, string>)['Content-Type'])).toEqual([...Array(7).fill(undefined), 'application/json']);
  expect(wait).toHaveBeenCalledOnce();
});

it('asks for the upload\'s checks by the add-on\'s number: there Mozilla finds no add-on by its GUID', async () => {
  const { options } = fixture([]);
  // As addons.mozilla.org answers: paths take the GUID, the check's `addon` only a number or a slug (else 404).
  const mozilla = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.pathname.includes('/upload/') && init?.method === 'GET') {
      return url.searchParams.get('addon') === '5' ? answer(200, { processed: true, valid: true }) : answer(404, { detail: 'Not found.' });
    }
    if (url.pathname.endsWith('/upload/')) return answer(201, { uuid: 'synthetic-uuid' });
    if (url.pathname.endsWith('/versions/v0.4.73/')) return answer(404, {});
    if (url.pathname.endsWith('/versions/')) return init?.method === 'POST' ? answer(201, { id: 12 }) : answer(...versions);
    return answer(200, { id: 5 });
  });
  expect(await submitToFirefoxAddOns({ ...options, fetcher: mozilla })).toEqual({ outcome: 'sent', warnings: [] });
});

it('only checks when asked to: Mozilla checks the add-on, and no version is made or changed', async () => {
  const { options, sent } = fixture([listed, noSuchVersion, versions, [201, { uuid: 'synthetic-uuid' }], [200, { processed: true, valid: true }]]);
  expect(await submitToFirefoxAddOns({ ...options, checkOnly: true })).toEqual({ outcome: 'checked', warnings: [] });
  expect(sent().filter(([method]) => method !== 'GET')).toEqual([['POST', `${API}/upload/`]]);
  const there = fixture([listed, [200, { id: 11, source: null }]]);
  expect(await submitToFirefoxAddOns({ ...there.options, checkOnly: true })).toEqual({ outcome: 'already', warnings: [] });
  expect(there.sent()).toHaveLength(2);
});

it('says which request failed', async () => {
  const { options } = fixture([listed, noSuchVersion, versions, [201, { uuid: 'synthetic-uuid' }], [404, { detail: 'Not found.' }]]);
  await expect(submitToFirefoxAddOns(options)).rejects.toThrow('Firefox Add-ons GET /upload/synthetic-uuid/ failed (HTTP 404).');
});

it('signs in with a short-lived token of its own for each request, never sending the secret', async () => {
  const [head, claims, signature] = signIn('user:1:2', 'synthetic-secret', 1_000_000).split('.');
  expect(JSON.parse(Buffer.from(head!, 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' });
  expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({ iss: 'user:1:2', jti: expect.any(String), iat: 1000, exp: 1240 });
  expect(signature).toBe(createHmac('sha256', 'synthetic-secret').update(`${head}.${claims}`).digest('base64url'));
  const { options, calls } = fixture([listed, [200, { id: 11, source: 'https://synthetic' }]]);
  await submitToFirefoxAddOns(options);
  const tokens = calls().map(([, init]) => (init.headers as Record<string, string>).Authorization);
  expect(new Set(tokens).size).toBe(2);
  for (const token of tokens) { expect(token).toMatch(/^JWT /); expect(token).not.toContain('synthetic-secret'); }
});

it('sends nothing while there is no listing: the first version goes by hand', async () => {
  const { options, fetcher } = fixture([[404, {}]]);
  expect(await submitToFirefoxAddOns(options)).toEqual({ outcome: 'unlisted', warnings: [] });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('sends a version Mozilla already has no second time, only its sources if they are missing', async () => {
  const { options, sent } = fixture([listed, [200, { id: 11, source: 'https://synthetic' }], listed, [200, { id: 11, source: null }], [200, {}]]);
  expect(await submitToFirefoxAddOns(options)).toMatchObject({ outcome: 'already' });
  expect(sent()).toHaveLength(2);
  expect(await submitToFirefoxAddOns(options)).toMatchObject({ outcome: 'already' });
  expect(sent().slice(4)).toEqual([['PATCH', `${ADD_ON}/versions/11/`]]);
});

it('makes no version when Mozilla\'s checks refuse the add-on or never finish, and says why', async () => {
  const refused = { processed: true, valid: false, validation: { messages: [{ type: 'warning', message: 'only a warning' }, { type: 'error', message: 'Synthetic error' }] } };
  const { options, sent } = fixture([listed, noSuchVersion, versions, [201, { uuid: 'synthetic-uuid' }], [200, refused]]);
  await expect(submitToFirefoxAddOns(options)).rejects.toThrow('refused the add-on: Synthetic error Nothing was sent for review.');
  expect(sent().filter(([method]) => method === 'POST')).toEqual([['POST', `${API}/upload/`]]);
  const stuck = fixture([listed, noSuchVersion, versions, [201, { uuid: 'synthetic-uuid' }], ...Array.from({ length: 120 }, (): Answer => [200, { processed: false }])]);
  await expect(submitToFirefoxAddOns(stuck.options)).rejects.toThrow('still running after 10 minutes');
});

it('counts as sent when only the notes fail, without repeating them', async () => {
  const start: Answer[] = [listed, noSuchVersion];
  const rest: Answer[] = [[201, { uuid: 'synthetic-uuid' }], [200, { processed: true, valid: true }], [201, { id: 12 }]];
  const failed = await submitToFirefoxAddOns(fixture([...start, versions, ...rest, [400, { approval_notes: NOTES }]]).options);
  expect(failed.outcome).toBe('sent');
  expect(failed.warnings).toEqual([expect.stringContaining('HTTP 400')]);
  expect(failed.warnings.join()).not.toContain(NOTES);
  const none = await submitToFirefoxAddOns(fixture([...start, [200, { results: [] }], ...rest]).options);
  expect(none).toEqual({ outcome: 'sent', warnings: [expect.stringContaining('no notes for the reviewers')] });
});

it('explains refused credentials', async () => {
  await expect(submitToFirefoxAddOns(fixture([[401, {}]]).options)).rejects.toThrow('Check FIREFOX_API_KEY and FIREFOX_API_SECRET');
});

it('refuses missing settings, a local version, or ZIPs of another version before calling Mozilla', async () => {
  const { options, fetcher } = fixture([]);
  await expect(submitToFirefoxAddOns({ ...options, apiSecret: '' })).rejects.toThrow('are required');
  await expect(submitToFirefoxAddOns({ ...options, version: '0.4.73.2' })).rejects.toThrow('are required');
  await expect(submitToFirefoxAddOns({ ...options, version: '0.4.74' })).rejects.toThrow('does not match its version');
  await expect(submitToFirefoxAddOns({ ...options, sourcePath: options.assetPath })).rejects.toThrow('does not match its version');
  expect(fetcher).not.toHaveBeenCalled();
});

it('finds and makes its own tag, firefox-v<version>', async () => {
  const COMMIT = 'c'.repeat(40);
  const responses: Answer[] = [[404, {}], [200, { object: { type: 'commit', sha: COMMIT } }], [404, {}], [201, {}]];
  const fetcher = vi.fn(async () => { const [status, body] = responses.shift()!; return new Response(JSON.stringify(body), { status }); });
  const release = { repository: 'owner/repo', version: '0.4.73', token: 't', prefix: 'firefox' as const, fetcher };
  expect(await sentToStore(release)).toBe(false);
  expect(await tagStoreSubmission(release)).toEqual({ tag: 'firefox-v0.4.73', commit: COMMIT, created: true });
  expect((fetcher.mock.calls as unknown as Array<[string]>)[0]![0]).toBe('https://api.github.com/repos/owner/repo/git/ref/tags/firefox-v0.4.73');
});
