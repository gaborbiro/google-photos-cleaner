// What the release dashboard (releases.html) says, worked out from GitHub's public answers. Tested in
// extension/test/releaseDashboard.test.ts. How it all fits together: docs/release-dashboard.md.

export const REPOSITORY = 'gaborbiro/google-photos-cleaner';
const API = `https://api.github.com/repos/${REPOSITORY}`;

export const STORES = [
  { id: 'chrome', name: 'Chrome', tag: 'store', job: 'submit-chrome', dashboard: 'https://chrome.google.com/webstore/devconsole' },
  { id: 'edge', name: 'Edge', tag: 'edge', job: 'submit-edge', dashboard: 'https://partner.microsoft.com/dashboard/microsoftedge/overview' },
  { id: 'firefox', name: 'Firefox', tag: 'firefox', job: 'submit-firefox', dashboard: 'https://addons.mozilla.org/developers/addons' },
];

const BAD = ['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required'];
const HOUR = 3_600_000;

/** Below 0 when [a] is the older version. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** The newest version among tags like refs/tags/edge-v0.6.22, or null. */
export function lastSent(refs, prefix) {
  const start = `refs/tags/${prefix}-v`;
  return refs.filter((ref) => ref.startsWith(start)).map((ref) => ref.slice(start.length)).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compareVersions).at(-1) ?? null;
}

const badStep = (job) => job.steps?.find((step) => BAD.includes(step.conclusion))?.name;
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

function age(from, now) {
  const hours = Math.floor((now - new Date(from)) / HOUR);
  if (hours < 1) return 'less than an hour';
  if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return `${Math.floor(hours / 24)} days`;
}

/** One store. `state`: sending, failed, notSent, rejected, staged, live, review or unknown. */
function storeView(store, { release, refs, run, jobs, status }, now, date) {
  const record = status?.stores?.[store.id];
  const sent = lastSent(refs, store.tag);
  const job = jobs.find((j) => j.name === store.job);
  const behind = release && (!sent || compareVersions(sent, release) < 0);
  const running = run && run.status !== 'completed';
  const review = record?.review?.version === sent ? record?.review?.state : null;
  const live = record?.live ?? null;
  const reached = live && sent && compareVersions(live, sent) >= 0;
  const problems = record?.problems ?? [];

  let state;
  if (job && job.status !== 'completed' && running) state = 'sending';
  // Only while its tag is missing: a job can fail after the store took the version (the tag was refused, say), and adding
  // the tag by hand settles it.
  else if (behind && job && BAD.includes(job.conclusion)) state = 'failed';
  else if (behind) state = running ? 'sending' : 'notSent';
  else if (reached) state = 'live';
  else if (review === 'rejected' || review === 'cancelled') state = 'rejected';
  else if (review === 'staged') state = 'staged';
  else if (sent && record) state = 'review';
  else state = 'unknown';

  const version = ['sending', 'failed', 'notSent'].includes(state) ? release : sent;
  const sentAt = job?.conclusion === 'success' && !behind ? job.completed_at : null;
  const sentText = `${sent}${sentAt ? `, ${date(sentAt)}` : ''}`;
  const steps = {
    sending: [['Sending', version ?? 'Now', 'now'], ['Review', 'Not yet', ''], ['Live', 'Not yet', '']],
    failed: [['Sending failed', version ?? 'See the run', 'bad'], ['Review', 'Not yet', ''], ['Live', 'Not yet', '']],
    notSent: [['Not sent', version, 'bad'], ['Review', 'Not yet', ''], ['Live', 'Not yet', '']],
    rejected: [['Sent', sentText, 'done'], [review === 'cancelled' ? 'Cancelled' : 'Rejected', 'See the store', 'bad'], ['Live', 'Not yet', '']],
    staged: [['Sent', sentText, 'done'], ['Approved', 'Waiting for you', 'done'], ['Live', 'Publish it', 'now']],
    live: [['Sent', sentText, 'done'], ['Approved', record?.liveSince ? date(record.liveSince) : 'Yes', 'done'], ['Live', live, 'done']],
    review: [['Sent', sentText, 'done'], ['In review', sentAt ? `For ${age(sentAt, now)}` : 'Waiting', 'now'], ['Live', 'Not yet', '']],
    unknown: [['Sent', sent ? sentText : 'Not known', sent ? 'done' : ''], ['Review', 'Not known', ''], ['Live', 'Not known', '']],
  }[state].map(([name, text, look]) => ({ name, text, look }));

  const notes = [];
  if (state === 'failed') notes.push(`${badStep(job) ? `It stopped at “${badStep(job)}”.` : 'The job did not finish.'} Its log says what to do.`);
  if (state === 'notSent') notes.push('The last release run did not send it here.');
  if (state === 'review' && store.id === 'edge') {
    notes.push(sentAt && now - new Date(sentAt) > 11 * 24 * HOUR
      ? 'This is longer than Microsoft’s 7 business days. Look in Partner Center.'
      : 'Edge doesn’t tell us about a rejection: Microsoft emails you.');
  }
  // Once the version is live, a review that can't be read no longer matters.
  if (problems.includes('live version') || (problems.length && state !== 'live')) notes.push(`The last check couldn’t read the ${list(problems)}, so this may be out of date.`);

  const links = [{ text: 'Developer dashboard', url: store.dashboard }];
  if (['failed', 'sending', 'notSent'].includes(state) && (job ?? run)) links.unshift({ text: 'Open the run', url: (job ?? run).html_url });
  return { name: store.name, live: live ?? 'Unknown', state, version, steps, notes, links };
}

/** The headline: what went wrong first, then what is under way, then what is waiting. */
function headline(stores, { release, run, jobs }) {
  const named = (...states) => stores.filter((s) => states.includes(s.state));
  const failed = named('failed');
  if (run && run.status !== 'completed') return { title: failed.length ? `Releasing now, but ${list(failed.map((s) => s.name))} failed` : 'Releasing now', bad: failed.length > 0 };
  const early = jobs.find((job) => BAD.includes(job.conclusion) && !STORES.some((s) => s.job === job.name));
  const atStore = jobs.some((job) => BAD.includes(job.conclusion) && STORES.some((s) => s.job === job.name));
  if (early || (run && BAD.includes(run.conclusion) && !atStore)) {
    return { title: 'The last release failed before it reached the stores', bad: true, detail: early ? `It stopped in “${early.name}”${badStep(early) ? `, at “${badStep(early)}”` : ''}.` : undefined, url: (early ?? run).html_url };
  }
  if (failed.length) return { title: `Sending ${release ?? 'the release'} to ${list(failed.map((s) => s.name))} failed`, bad: true };
  const rejected = named('rejected');
  if (rejected.length) return { title: `${list(rejected.map((s) => s.name))} did not accept ${rejected[0].version}`, bad: true };
  const missed = named('notSent');
  if (missed.length) return { title: `${release} was not sent to ${list(missed.map((s) => s.name))}`, bad: true };
  const staged = named('staged');
  if (staged.length) return { title: `${staged[0].version} is approved: publish it in ${list(staged.map((s) => s.name))}`, bad: false };
  const waiting = named('review');
  if (waiting.length) return { title: `${list(waiting.map((s) => s.name))} ${waiting.length === 1 ? 'is' : 'are'} still reviewing ${waiting[0].version}`, bad: false };
  const unknown = named('unknown');
  if (unknown.length) return { title: `Nothing is known yet about ${list(unknown.map((s) => s.name))}`, bad: false };
  return { title: `${release} is live in every store`, bad: false };
}

/** Everything the page draws. [facts] is what readFacts gives; [date] writes a time for the reader. */
export function dashboard(facts, now, date) {
  const stores = STORES.map((store) => storeView(store, facts, now, date));
  const { checkedAt, ahead, marked, release } = facts;
  const stale = !checkedAt || now - new Date(checkedAt) > 4 * HOUR;
  const next = [];
  if (ahead > 0) {
    next.push(`${ahead} ${ahead === 1 ? 'commit' : 'commits'} on master since ${release}.`);
    next.push(marked ? 'Master’s latest commit passed the test account check, so it can be released.' : 'Master’s latest commit hasn’t passed the test account check, so the release would refuse it.');
  }
  return {
    ...headline(stores, facts), stores, next,
    checked: checkedAt ? `Releases read just now. Stores last checked ${age(checkedAt, now)} ago${stale ? ': the hourly check seems to have stopped' : ''}.` : 'Releases read just now. The stores haven’t been checked yet.',
    stale,
  };
}

/** Reads GitHub without signing in: 7 requests, of the 60 an hour it allows from one place. */
export async function readFacts(fetcher = fetch) {
  const get = async (path, missing) => {
    const response = await fetcher(`${API}/${path}`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (response.status === 404 && missing !== undefined) return missing;
    if (response.status === 403 || response.status === 429) {
      const reset = Number(response.headers.get('X-RateLimit-Reset'));
      throw Object.assign(new Error('GitHub answers 60 requests an hour, and this page has used them.'), { retryAt: reset ? new Date(reset * 1000) : null });
    }
    if (!response.ok) throw new Error(`GitHub could not be read (HTTP ${response.status}).`);
    return response.json();
  };
  const [latest, refs, runs, checks, file, mark] = await Promise.all([
    get('releases/latest'),
    get('git/matching-refs/tags/'),
    get('actions/workflows/submit-to-chrome-web-store.yml/runs?per_page=1'),
    get('actions/workflows/check-stores.yml/runs?per_page=1&status=success', { workflow_runs: [] }),
    get('contents/status.json?ref=store-status', null),
    get('commits/master/status'),
  ]);
  const run = runs.workflow_runs[0] ?? null;
  const [jobs, compared] = await Promise.all([
    run ? get(`actions/runs/${run.id}/jobs?per_page=100`) : { jobs: [] },
    get(`compare/${latest.tag_name}...master?per_page=1`),
  ]);
  return {
    release: latest.tag_name.replace(/^v/, ''), refs: refs.map((r) => r.ref), run, jobs: jobs.jobs,
    status: file ? JSON.parse(atob(file.content.replace(/\s/g, ''))) : null,
    checkedAt: checks.workflow_runs[0]?.updated_at ?? null,
    ahead: compared.ahead_by, marked: mark.statuses.some((s) => s.context === 'Photo Cleaner test account' && s.state === 'success'),
  };
}
