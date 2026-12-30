// The hourly look at the three stores for the release dashboard (.github/workflows/check-stores.yml,
// docs/release-dashboard.md): which version each store gives users, and what Chrome and Mozilla say of the version in
// review. Only reads the stores. Saves the answer as status.json on the branch store-status, when it changed.
import { signIn } from './firefoxAddOns.mjs';
import { FIREFOX_ID } from './firefoxManifest.mjs';

const CHROME_ID = 'aifhbfggponjmfgcmphpdpdmckkelbpj';
const EDGE_ID = 'mmjdaclllkngnjddlhegghoodmchmnnp';
const FIREFOX = `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(FIREFOX_ID)}`;
const BRANCH = 'store-status';
const VERSION = /^\d+(\.\d+){1,3}$/;

const CHROME_STATES = { PENDING_REVIEW: 'pending', STAGED: 'staged', REJECTED: 'rejected', CANCELLED: 'cancelled', PUBLISHED: 'published' };
const FIREFOX_STATES = { unreviewed: 'pending', disabled: 'rejected', public: 'published' };

async function read(fetcher, url, headers = {}) {
  const response = await fetcher.call(globalThis, url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

function version(value) {
  if (!VERSION.test(value ?? '')) throw new Error('no version in the answer');
  return value;
}

/** What each store gives users now. Public addresses: no sign-in. */
const LIVE = {
  chrome: async (fetcher) => {
    const xml = await (await read(fetcher, `https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=158.0&acceptformat=crx3&x=id%3D${CHROME_ID}%26uc`)).text();
    return version(/<updatecheck[^>]* version="([\d.]+)"/.exec(xml)?.[1]);
  },
  edge: async (fetcher) => version((await (await read(fetcher, `https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/${EDGE_ID}`)).json()).version),
  firefox: async (fetcher) => version((await (await read(fetcher, `${FIREFOX}/`)).json()).current_version?.version),
};

/** What the store says of the last version sent. Edge has no request for this. */
const REVIEW = {
  chrome: async (fetcher, { chromeToken, publisherId, extensionId }) => {
    if (!chromeToken) throw new Error('not signed in');
    const answer = await (await read(fetcher, `https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${extensionId}:fetchStatus`, { Authorization: `Bearer ${chromeToken}` })).json();
    const submitted = answer.submittedItemRevisionStatus;
    const sent = submitted?.distributionChannels?.[0]?.crxVersion;
    return submitted && sent ? { version: sent, state: CHROME_STATES[submitted.state] ?? 'unknown' } : null;
  },
  firefox: async (fetcher, { firefoxKey, firefoxSecret }) => {
    if (!firefoxKey || !firefoxSecret) throw new Error('not signed in');
    const answer = await (await read(fetcher, `${FIREFOX}/versions/?filter=all_without_unlisted`, { Authorization: `JWT ${signIn(firefoxKey, firefoxSecret)}` })).json();
    const last = (answer.results ?? []).toSorted((a, b) => b.id - a.id)[0];
    return last ? { version: version(last.version), state: FIREFOX_STATES[last.file?.status] ?? 'unknown' } : null;
  },
};

/**
 * The new record, from the [previous] one (or null). What couldn't be read keeps its last known value and is named in
 * `problems`. `liveSince` is when a check first saw the version live; null if it was live at the very first check.
 */
export async function checkStores({ previous = null, credentials = {}, now = new Date(), fetcher = fetch, log = console.warn }) {
  const stores = {};
  await Promise.all(Object.keys(LIVE).map(async (store) => {
    const before = previous?.stores?.[store];
    const problems = [];
    // Only the kind of failure: an answer could hold account details, and these logs are public.
    const attempt = async (what, ask, otherwise) => {
      try { return await ask(); } catch (error) { problems.push(what); log(`${store}: the ${what} could not be read (${error.message}).`); return otherwise; }
    };
    const live = await attempt('live version', () => LIVE[store](fetcher), before?.live ?? null);
    const review = REVIEW[store] ? await attempt('review', () => REVIEW[store](fetcher, credentials), before?.review ?? null) : null;
    const liveSince = live === before?.live ? before.liveSince : before?.live ? now.toISOString() : null;
    stores[store] = { live, liveSince, review, problems };
  }));
  return { stores: { chrome: stores.chrome, edge: stores.edge, firefox: stores.firefox } };
}

/** status.json on its own branch: always one commit with no history, so hourly checks never pile up. */
export function statusBranch({ repository, token, fetcher = fetch }) {
  const request = async (method, path, body, missing = []) => {
    const response = await fetcher.call(globalThis, `https://api.github.com/repos/${repository}/${path}`, { method,
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) });
    if (missing.includes(response.status)) return null;
    if (!response.ok) throw new Error(`GitHub ${method} ${path.split('?')[0]} failed (HTTP ${response.status}).`);
    return response.json();
  };
  return {
    read: async () => {
      const file = await request('GET', `contents/status.json?ref=${BRANCH}`, undefined, [404]);
      return file ? JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')) : null;
    },
    write: async (record) => {
      const tree = await request('POST', 'git/trees', { tree: [{ path: 'status.json', mode: '100644', type: 'blob', content: `${JSON.stringify(record, null, 2)}\n` }] });
      const commit = await request('POST', 'git/commits', { message: 'What the stores say', tree: tree.sha, parents: [] });
      // 422: there is no such branch yet.
      const moved = await request('PATCH', `git/refs/heads/${BRANCH}`, { sha: commit.sha, force: true }, [404, 422]);
      if (!moved) await request('POST', 'git/refs', { ref: `refs/heads/${BRANCH}`, sha: commit.sha });
    },
  };
}

if (import.meta.main) {
  try {
    const branch = statusBranch({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
    const previous = await branch.read();
    const record = await checkStores({ previous, log: (text) => console.log(`::warning title=Store check::${text}`), credentials: {
      chromeToken: process.env.CWS_ACCESS_TOKEN, publisherId: process.env.CWS_PUBLISHER_ID, extensionId: process.env.CWS_EXTENSION_ID,
      firefoxKey: process.env.FIREFOX_API_KEY, firefoxSecret: process.env.FIREFOX_API_SECRET } });
    if (JSON.stringify(record) === JSON.stringify(previous)) console.log('Nothing changed.');
    else { await branch.write(record); console.log('Saved what changed.'); }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
