// The developer's release dashboard (site/releases.mjs): a release that went wrong must never look fine.
import { describe, expect, it, vi } from 'vitest';
import { dashboard, lastSent, readFacts, STORES, type Facts, type Job } from '../../site/releases.mjs';

const NOW = new Date('2027-01-05T12:00:00Z');
const at = (iso: string) => iso.slice(0, 10);
const job = (name: string, conclusion: string | null = 'success', more: Partial<Job> = {}): Job =>
  ({ name, status: conclusion ? 'completed' : 'in_progress', conclusion, completed_at: '2027-01-04T12:00:00Z', html_url: `https://github.com/run/${name}`, steps: [], ...more });
const record = (live: string, review: { version: string; state: string } | null = null, problems: string[] = []) => ({ live, liveSince: null, review, problems });
const tags = (chrome: string, edge = chrome, firefox = chrome) => [`refs/tags/store-v${chrome}`, `refs/tags/edge-v${edge}`, `refs/tags/firefox-v${firefox}`, 'refs/tags/v0.6.23'];
const done = [job('prepare'), job('build / check'), job('submit-chrome'), job('submit-edge'), job('submit-firefox')];

/** 0.6.23 went to every store and is live in each. */
function facts(change: Partial<Facts> = {}): Facts {
  return { release: '0.6.23', refs: tags('0.6.23'), run: { id: 1, status: 'completed', conclusion: 'success', html_url: 'https://github.com/run' }, jobs: done,
    status: { stores: { chrome: record('0.6.23'), edge: record('0.6.23'), firefox: record('0.6.23') } }, checkedAt: '2027-01-05T11:17:00Z', ahead: 0, marked: false, ...change };
}
const failedRun = { id: 1, status: 'completed', conclusion: 'failure', html_url: 'https://github.com/run' };
const view = (change: Partial<Facts> = {}) => dashboard(facts(change), NOW, at);
const states = (change: Partial<Facts>) => view(change).stores.map((s) => s.state);

it('reads the last version sent from the tags, by number and not by spelling', () => {
  expect(lastSent(['refs/tags/edge-v0.6.9', 'refs/tags/edge-v0.6.10', 'refs/tags/store-v0.7.0', 'refs/tags/edge-vnext'], 'edge')).toBe('0.6.10');
  expect(lastSent([], 'edge')).toBeNull();
});

it('names the jobs and tags the release workflow really uses', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync(new URL('../../.github/workflows/submit-to-chrome-web-store.yml', import.meta.url), 'utf8');
  for (const store of STORES) expect(workflow).toMatch(new RegExp(`^  ${store.job}:`, 'm'));
});

describe('what it says', () => {
  it('is live everywhere', () => {
    expect(view()).toMatchObject({ title: '0.6.23 is live in every store', bad: false, stale: false });
  });

  it('is waiting for a store, and for how long', () => {
    const now = view({ status: { stores: { chrome: record('0.6.23'), edge: record('0.6.22'), firefox: record('0.6.23') } } });
    expect(now.title).toBe('Edge is still reviewing 0.6.23');
    expect(now.stores[1]!.steps.map((s) => s.text)).toEqual(['0.6.23, 2027-01-04', 'For 24 hours', 'Not yet']);
    expect(now.stores[1]!.notes).toEqual(['Edge doesn’t tell us about a rejection: Microsoft emails you.']);
  });

  it('says when Edge takes longer than Microsoft allows itself', () => {
    const jobs = [job('submit-edge', 'success', { completed_at: '2026-12-20T12:00:00Z' })];
    expect(view({ jobs, status: { stores: { edge: record('0.6.22') } } }).stores[1]!.notes[0]).toContain('longer than Microsoft’s 7 business days');
  });

  it('tells a rejection of this version from one of an earlier version', () => {
    const chrome = (version: string) => ({ status: { stores: { chrome: record('0.6.22', { version, state: 'rejected' }), edge: record('0.6.23'), firefox: record('0.6.23') } } });
    expect(view(chrome('0.6.23'))).toMatchObject({ title: 'Chrome did not accept 0.6.23', bad: true });
    expect(states(chrome('0.6.22'))[0]).toBe('review');
  });

  it('says when an approved version waits for the developer', () => {
    expect(view({ status: { stores: { chrome: record('0.6.22', { version: '0.6.23', state: 'staged' }), edge: record('0.6.23'), firefox: record('0.6.23') } } }).title)
      .toBe('0.6.23 is approved: publish it in Chrome');
  });
});

describe('a release that failed', () => {
  it('at one store: names the store, the step and the run', () => {
    const jobs = [...done.slice(0, 3), job('submit-edge', 'failure', { steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Upload, send for certification and tag', conclusion: 'failure' }] }), done[4]!];
    const now = view({ run: failedRun, jobs, refs: tags('0.6.23', '0.6.22') });
    expect(now).toMatchObject({ title: 'Sending 0.6.23 to Edge failed', bad: true });
    expect(now.stores.map((s) => s.state)).toEqual(['live', 'failed', 'live']);
    expect(now.stores[1]!.notes[0]).toBe('It stopped at “Upload, send for certification and tag”. Its log says what to do.');
    expect(now.stores[1]!.links[0]!.url).toBe('https://github.com/run/submit-edge');
  });

  it('only after the store took it: the red job is over once the tag is there, and Edge still counts', () => {
    const jobs = [job('prepare'), job('check-chrome'), job('check-firefox'), job('submit-chrome'), job('submit-edge', 'skipped'), job('submit-firefox', 'failure')];
    const status = { stores: { chrome: record('0.6.22'), edge: record('0.6.20'), firefox: record('0.6.22') } };
    const now = view({ run: failedRun, jobs, refs: tags('0.6.23', '0.6.22', '0.6.23'), status });
    expect(now).toMatchObject({ title: '0.6.23 was not sent to Edge', bad: true });
    expect(now.stores.map((s) => s.state)).toEqual(['review', 'notSent', 'review']);
    // Until the tag is there, it failed.
    expect(states({ run: failedRun, jobs, refs: tags('0.6.23', '0.6.22', '0.6.22'), status })[2]).toBe('failed');
  });

  it('before any store, though every store still shows the last version live', () => {
    const jobs = [job('prepare'), job('build / check', 'failure', { steps: [{ name: 'Start-up test in Chrome, Edge and Firefox', conclusion: 'failure' }] }), ...['submit-chrome', 'submit-edge', 'submit-firefox'].map((n) => job(n, 'skipped'))];
    expect(view({ run: failedRun, jobs })).toMatchObject({ title: 'The last release failed before it reached the stores', bad: true,
      detail: 'It stopped in “build / check”, at “Start-up test in Chrome, Edge and Firefox”.', url: 'https://github.com/run/build / check' });
  });

  it('at one store\'s check, so no store was sent anything', () => {
    const jobs = [job('prepare'), job('build / check'), job('check-chrome'), job('check-edge'), job('check-firefox', 'failure', { steps: [{ name: 'Upload to Firefox Add-ons', conclusion: 'failure' }] }),
      ...['submit-chrome', 'submit-edge', 'submit-firefox'].map((n) => job(n, 'skipped'))];
    const now = view({ run: failedRun, jobs, refs: tags('0.6.22') });
    expect(now).toMatchObject({ title: 'The last release failed before it reached the stores', bad: true,
      detail: 'It stopped in “check-firefox”, at “Upload to Firefox Add-ons”.', url: 'https://github.com/run/check-firefox' });
    expect(now.stores.map((s) => s.state)).toEqual(['notSent', 'notSent', 'notSent']);
  });

  it('without a job to blame (the run never started, or was cancelled)', () => {
    expect(view({ run: { ...failedRun, conclusion: 'startup_failure' }, jobs: [] })).toMatchObject({ title: 'The last release failed before it reached the stores', bad: true, url: 'https://github.com/run' });
  });

  it('left a store out though the run ended well', () => {
    expect(view({ refs: tags('0.6.23', '0.6.23', '0.6.22') })).toMatchObject({ title: '0.6.23 was not sent to Firefox', bad: true });
  });
});

it('shows a release under way, and a failure in it already', () => {
  const run = { ...failedRun, status: 'in_progress', conclusion: null };
  const refs = tags('0.6.22');
  expect(view({ run, refs, jobs: [job('prepare'), job('submit-chrome', null)] })).toMatchObject({ title: 'Releasing now', bad: false });
  expect(states({ run, refs, jobs: [job('prepare'), job('submit-chrome', null)] })).toEqual(['sending', 'sending', 'sending']);
  expect(view({ run, refs, jobs: [job('submit-chrome', 'failure'), job('submit-edge', null)] })).toMatchObject({ title: 'Releasing now, but Chrome failed', bad: true });
});

describe('what it does not know', () => {
  it('is never shown as fine', () => {
    expect(view({ status: null, checkedAt: null })).toMatchObject({ title: 'Nothing is known yet about Chrome, Edge and Firefox', stale: true });
  });

  it('is said when the hourly check stopped or could not read a store', () => {
    expect(view({ checkedAt: '2027-01-05T02:00:00Z' }).checked).toContain('the hourly check seems to have stopped');
    const chrome = record('0.6.22', null, ['live version', 'review']);
    expect(view({ status: { stores: { chrome } } }).stores[0]!.notes).toEqual(['The last check couldn’t read the live version and review, so this may be out of date.']);
  });
});

it("says whether master can be released, or nothing when there is nothing new", () => {
  expect(view().next).toEqual([]);
  expect(view({ ahead: 1, marked: true }).next).toEqual(['1 commit on master since 0.6.23.', 'Master’s latest commit passed the test account check, so it can be released.']);
  expect(view({ ahead: 40 }).next[1]).toContain('the release would refuse it');
});

describe('reading GitHub', () => {
  const answers: Record<string, unknown> = {
    'releases/latest': { tag_name: 'v0.6.23' }, 'git/matching-refs/tags/': [{ ref: 'refs/tags/store-v0.6.23' }],
    'actions/workflows/submit-to-chrome-web-store.yml/runs?per_page=1': { workflow_runs: [{ id: 7, status: 'completed', conclusion: 'success', html_url: 'u' }] },
    'actions/runs/7/jobs?per_page=100': { jobs: done }, 'commits/master/status': { statuses: [{ context: 'Photo Cleaner test account', state: 'success' }] },
    'compare/v0.6.23...master?per_page=1': { ahead_by: 2 },
  };
  const github = (more: Record<string, unknown> = {}) => vi.fn(async (url: string | URL | Request) => {
    const path = String(url).split('google-photos-cleaner/')[1]!;
    const answer = { ...answers, ...more }[path];
    return answer ? new Response(JSON.stringify(answer)) : new Response('{}', { status: 404 });
  });

  it('works before the first store check, without signing in', async () => {
    const fetcher = github();
    expect(await readFacts(fetcher)).toMatchObject({ release: '0.6.23', status: null, checkedAt: null, ahead: 2, marked: true });
    for (const [, init] of fetcher.mock.calls as unknown as [string, RequestInit][]) expect(init.headers).toEqual({ Accept: 'application/vnd.github+json' });
  });

  it('reads what the check saved', async () => {
    const saved = { stores: { edge: record('0.6.23') } };
    const fetcher = github({ 'contents/status.json?ref=store-status': { content: `${btoa(JSON.stringify(saved))}\n` } });
    expect((await readFacts(fetcher)).status).toEqual(saved);
  });

  it("fails rather than guess, and says when GitHub's limit ends", async () => {
    await expect(readFacts(vi.fn(async () => new Response('{}', { status: 500 })))).rejects.toThrow('HTTP 500');
    await expect(readFacts(vi.fn(async () => new Response('{}', { status: 403, headers: { 'X-RateLimit-Reset': '1800000000' } })))).rejects.toMatchObject({ retryAt: new Date(1_800_000_000_000) });
  });
});
