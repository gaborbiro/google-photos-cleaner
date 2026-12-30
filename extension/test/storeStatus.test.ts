// The hourly look at the stores (scripts/storeStatus.mjs): it only reads, and keeps what it knew when a store can't be read.
import { expect, it, vi } from 'vitest';
import { checkStores, statusBranch, type StatusRecord } from '../scripts/storeStatus.mjs';

const NOW = new Date('2027-01-05T12:00:00Z');
const credentials = { chromeToken: 'synthetic-token', publisherId: 'publisher', extensionId: 'item', firefoxKey: 'user:1:2', firefoxSecret: 'synthetic-secret' };

/** The stores, all serving 0.6.22 with 0.6.23 in review. [change]: another answer for addresses containing the key. */
function stores(change: Record<string, () => Response> = {}) {
  const answers: [string, () => Response][] = [...Object.entries(change),
    ['clients2.google.com', () => new Response('<gupdate><app><updatecheck codebase="x" version="0.6.22"/></app></gupdate>')],
    ['microsoftedge', () => Response.json({ version: '0.6.22' })],
    [':fetchStatus', () => Response.json({ submittedItemRevisionStatus: { state: 'PENDING_REVIEW', distributionChannels: [{ crxVersion: '0.6.23' }] } })],
    ['/versions/', () => Response.json({ results: [{ id: 1, version: '0.6.22', file: { status: 'public' } }, { id: 2, version: '0.6.23', file: { status: 'disabled' } }] })],
    ['addons.mozilla.org', () => Response.json({ current_version: { version: '0.6.22' } })]];
  return vi.fn(async (url: string | URL | Request, _init?: RequestInit) => answers.find(([part]) => String(url).includes(part))![1]());
}
const known: StatusRecord = { stores: {
  chrome: { live: '0.6.21', liveSince: null, review: { version: '0.6.22', state: 'pending' }, problems: [] },
  edge: { live: '0.6.22', liveSince: '2027-01-01T00:00:00.000Z', review: null, problems: [] },
  firefox: { live: '0.6.22', liveSince: null, review: null, problems: [] } } };

it('reads what each store serves and what became of the last version, changing nothing', async () => {
  const fetcher = stores();
  const { stores: read } = await checkStores({ previous: known, credentials, now: NOW, fetcher });
  expect(read.chrome).toEqual({ live: '0.6.22', liveSince: NOW.toISOString(), review: { version: '0.6.23', state: 'pending' }, problems: [] });
  expect(read.edge).toEqual(known.stores.edge);
  expect(read.firefox.review).toEqual({ version: '0.6.23', state: 'rejected' });
  for (const [, init] of fetcher.mock.calls) expect(init?.method ?? 'GET').toBe('GET');
});

it('keeps what it knew of a store it cannot read, and says so without repeating the answer', async () => {
  const log = vi.fn();
  const fetcher = stores({ 'clients2.google.com': () => new Response('<updatecheck status="noupdate"/>'), ':fetchStatus': () => new Response('secret details', { status: 401 }) });
  const { stores: read } = await checkStores({ previous: known, credentials, now: NOW, fetcher, log });
  expect(read.chrome).toEqual({ ...known.stores.chrome, problems: ['live version', 'review'] });
  expect(read.edge.problems).toEqual([]);
  expect(log.mock.calls.flat()).toEqual(['chrome: the live version could not be read (no version in the answer).', 'chrome: the review could not be read (HTTP 401).']);
});

it('still reads the live versions when it is not signed in', async () => {
  const { stores: read } = await checkStores({ now: NOW, fetcher: stores(), log: () => {} });
  expect([read.chrome, read.edge, read.firefox].map((s) => [s.live, s.liveSince, s.problems])).toEqual([['0.6.22', null, ['review']], ['0.6.22', null, []], ['0.6.22', null, ['review']]]);
});

it('saves to its own branch only, making it the first time', async () => {
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => (init?.method === 'PATCH' ? new Response('{}', { status: 422 }) : Response.json({ sha: String(url).split('/').at(-1) })));
  await statusBranch({ repository: 'owner/repo', token: 'synthetic', fetcher }).write(known);
  expect(fetcher.mock.calls.map(([url, init]) => `${init?.method} ${String(url).split('/repo/')[1]}`)).toEqual(['POST git/trees', 'POST git/commits', 'PATCH git/refs/heads/store-status', 'POST git/refs']);
  expect(JSON.parse(String(fetcher.mock.calls[3]![1]!.body))).toEqual({ ref: 'refs/heads/store-status', sha: 'commits' });
});

it('starts from nothing when there is no saved record, but not when GitHub fails', async () => {
  const branch = (status: number) => statusBranch({ repository: 'owner/repo', token: 'synthetic', fetcher: vi.fn(async () => new Response('{}', { status })) });
  expect(await branch(404).read()).toBeNull();
  await expect(branch(500).read()).rejects.toThrow('HTTP 500');
});
