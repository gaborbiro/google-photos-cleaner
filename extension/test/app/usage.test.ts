import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  anyScanFinished, checkedUsage, durationBucket, freezeBucket, previewsAtOnceBucket, previewSpeedBucket, setupStateOf, usageView,
  FREEZE_DURATIONS, FREEZE_SCRIPTS, FREEZE_SEEN_BY, FREEZE_SURFACES, PREVIEW_SPEEDS, PREVIEW_SURFACES, PREVIEWS_AT_ONCE,
  type FreezeDuration, type PreviewSpeed, type PreviewsAtOnce,
} from '../../src/app/shared/usage';
import { IndexedDbUsageStore } from '../../src/app/shared/usageStore';
import { KEEP_MS, MAX_KEPT, MAX_SENDS_PER_MINUTE, SEND_TIMEOUT_MS, UsageSender } from '../../src/app/shared/usageSender';
import { eraseAllData } from '../../src/app/shared/erase';
import type { Job } from '../../src/app/shared/job';

const config = { measurementId: 'G-TEST123', apiSecret: 'test_secret_only', debug: false };
const event = { name: 'scan_started', params: {} };
function environment(enabled = true) {
  let now = 1_800_000_000_000;
  const factory = new IDBFactory();
  const store = new IndexedDbUsageStore(factory);
  const fetcher = vi.fn().mockResolvedValue({});
  const sender = new UsageSender(store, enabled ? config : null, fetcher, () => now);
  return { factory, store, sender, fetcher, tick: (ms = 1) => { now += ms; }, send: async (receipt?: string) => {
    const state = await store.get();
    await sender.record({ event, receipt, atMs: now, epoch: state.epoch });
  }, now: () => now };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('optional usage collection', () => {
  it('calls native browser fetch with its global receiver so requests reach the network', async () => {
    let requests = 0;
    // Chrome's native fetch rejects a call whose receiver is an ordinary class instance.
    // Node fetch and the other fake transports accept it, masking the missing browser requests.
    vi.stubGlobal('fetch', function (this: unknown) {
      if (this !== globalThis) return Promise.reject(new TypeError('Illegal invocation'));
      requests++;
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    const store = new IndexedDbUsageStore(new IDBFactory());
    const sender = new UsageSender(store, config);
    const state = await sender.consent('yes');
    await sender.record({ event, epoch: state.epoch, atMs: Date.now() });
    expect(requests).toBe(1);
  });

  it('has no identity and sends nothing before consent or after refusal; no-op builds stay silent even with consent', async () => {
    const env = environment();
    expect(await env.store.get()).toMatchObject({ answer: 'unknown', clientId: null });
    await env.send();
    await env.sender.consent('no');
    await env.send();
    expect(env.fetcher).not.toHaveBeenCalled();
    expect(await env.store.get()).toMatchObject({ answer: 'no', clientId: null });
    const off = environment(false);
    await off.sender.consent('yes');
    await off.send();
    expect(off.fetcher).not.toHaveBeenCalled();
  });

  it('sends only approved fields, suppresses repeated milestones across worker restarts, and keeps session continuity', async () => {
    const env = environment();
    const state = await env.sender.consent('yes');
    await env.send('local-account:run:started');
    const restarted = new UsageSender(new IndexedDbUsageStore(env.factory), config, env.fetcher, env.now);
    await restarted.record({ event, epoch: state.epoch, atMs: env.now(), receipt: 'local-account:run:started' });
    expect(env.fetcher).toHaveBeenCalledTimes(1);
    const body = JSON.parse(env.fetcher.mock.calls[0][1].body);
    expect(body.client_id).toBe(state.clientId);
    expect(body.events).toEqual([{ name: 'scan_started', params: { schema_version: '1', extension_version: '0.0.0-test', setup_state: 'unknown', session_id: expect.any(Number) } }]);
    expect(JSON.stringify(body)).not.toContain('local-account');
    expect(env.fetcher.mock.calls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    env.tick(30 * 60_000);
    await env.send('second');
    expect((await env.store.get()).sessionId).toBeGreaterThan(body.events[0].params.session_id);
  });

  it('rejects arbitrary strings, extra keys, stale epochs and pre-consent timestamps without leaking them', async () => {
    const env = environment();
    const first = await env.sender.consent('yes');
    const bad = [{ name: 'search_submitted', params: { search_kind: 'passport number' } },
      { name: 'scan_started', params: { account: 'private@example.com' } },
      { ...event, url: 'https://private.example' }, { name: '__proto__', params: {} }];
    for (const item of bad) await env.sender.record({ event: item, epoch: first.epoch, atMs: env.now() });
    await env.sender.record({ event, epoch: first.epoch, atMs: env.now() - 1 });
    env.tick();
    await env.sender.consent('no');
    env.tick();
    const next = await env.sender.consent('yes');
    expect(next.clientId).not.toBe(first.clientId);
    await env.sender.record({ event, epoch: first.epoch, atMs: env.now() });
    expect(env.fetcher).not.toHaveBeenCalled();
    await env.send();
    expect(env.fetcher).toHaveBeenCalledOnce();
  });

  it('withdrawal aborts in-flight requests and refuses events queued before the change', async () => {
    const env = environment();
    env.fetcher.mockImplementation(() => new Promise(() => {}));
    const state = await env.sender.consent('yes');
    await env.send();
    const signal = env.fetcher.mock.calls[0][1].signal as AbortSignal;
    const queued = env.sender.record({ event, epoch: state.epoch, atMs: env.now() });
    await env.sender.consent('no');
    await queued;
    expect(signal.aborted).toBe(true);
    expect(env.fetcher).toHaveBeenCalledOnce();
    env.sender.stop();
  });

  it('erase forgets consent and identity and the same store reconnects; stopped producers cannot recreate a sender identity', async () => {
    const env = environment();
    const state = await env.sender.consent('yes');
    env.sender.stop();
    await eraseAllData(env.factory, { keys: async () => [], delete: async () => true } as unknown as CacheStorage);
    expect(await env.store.get()).toMatchObject({ answer: 'unknown', clientId: null });
    await env.sender.record({ event, epoch: state.epoch, atMs: env.now() });
    expect(env.fetcher).not.toHaveBeenCalled();
  });

  it('drops failures without retry or errors, warns with a fixed text only, and preserves producer order', async () => {
    const env = environment();
    const error = vi.spyOn(console, 'error');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    env.fetcher.mockRejectedValue(new Error('private network diagnostic https://www.google-analytics.com/mp/collect?api_secret=test_secret_only'));
    const state = await env.sender.consent('yes');
    await Promise.all(['scan_started', 'scan_finished'].map((name) => env.sender.record({
      event: { name, params: name === 'scan_finished' ? { duration_bucket: '1m_5m' } : {} }, epoch: state.epoch, atMs: env.now(),
    })));
    expect(env.fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).events[0].name)).toEqual(['scan_started', 'scan_finished']);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2)); // one per lost request, no retry
    expect(env.fetcher).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith('Photo Cleaner: usage events not sent, the request failed; dropped', 'Error');
    // Neither the secret in the request's address, nor the error's message, nor what was being sent.
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|private|scan_/);
    expect(error).not.toHaveBeenCalled();
  });

  it('a request that could not even be made is warned about, and the sender carries on', async () => {
    const env = environment();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    env.fetcher.mockImplementationOnce(() => { throw new TypeError('Illegal invocation'); });
    await env.sender.consent('yes');
    await env.send();
    expect(warn).toHaveBeenCalledExactlyOnceWith('Photo Cleaner: usage events not sent, the request could not be made; dropped', 'TypeError');
    await env.send();
    expect(env.fetcher).toHaveBeenCalledTimes(2);
  });

  it('a request Google Analytics does not answer is given up after SEND_TIMEOUT_MS and said; switching off aborts quietly', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const env = environment();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      env.fetcher.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }));
      await env.sender.consent('yes');
      await env.send();
      const signal = env.fetcher.mock.calls[0][1].signal as AbortSignal;
      await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      expect(warn).toHaveBeenCalledExactlyOnceWith('Photo Cleaner: usage events not sent, Google Analytics did not answer in time; dropped', 'AbortError');
      // Switching off aborts the request in flight on purpose: nothing went wrong, nothing is said.
      await env.send();
      await env.sender.consent('no');
      await vi.advanceTimersByTimeAsync(0);
      expect(warn).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('an event that cannot be saved is lost with a warning, never thrown into the product', async () => {
    const env = environment();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const state = await env.sender.consent('yes');
    vi.spyOn(env.store, 'change').mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(env.sender.record({ event, epoch: state.epoch, atMs: env.now() })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith('Photo Cleaner: a usage event could not be saved or sent', expect.any(Error));
    expect(env.fetcher).not.toHaveBeenCalled();
    await env.send(); // the next one goes through
    expect(env.fetcher).toHaveBeenCalledOnce();
  });

  it('before an answer keeps events on this computer, sending nothing; a yes sends them dated when they happened', async () => {
    const env = environment();
    const start = env.now();
    await env.send('local-account:run:started');
    env.tick(40 * 60_000); // a new session
    await env.sender.record({ event: { name: 'scan_finished', params: { duration_bucket: '1m_5m' } }, epoch: '', atMs: env.now() });
    await env.sender.record({ event: { name: 'surface_engagement', params: { surface: 'popup' } }, epoch: '', atMs: env.now(), engagementMs: 15_000 });
    expect(env.fetcher).not.toHaveBeenCalled();
    expect(await env.store.get()).toMatchObject({ answer: 'unknown', clientId: null });
    expect((await env.store.get()).kept.map((k) => k.event.name)).toEqual(['scan_started', 'scan_finished']); // engagement ticks aren't kept

    env.tick(60_000);
    const state = await env.sender.consent('yes');
    expect(env.fetcher).toHaveBeenCalledOnce();
    const body = JSON.parse(env.fetcher.mock.calls[0][1].body);
    expect(body.client_id).toBe(state.clientId);
    expect(body.events.map((e: { name: string }) => e.name)).toEqual(['scan_started', 'scan_finished']);
    expect(body.timestamp_micros).toBe(start * 1000); // request fallback: the first kept event
    expect(body.events.map((e: { params: { timestamp_micros: number } }) => e.params.timestamp_micros))
      .toEqual([start * 1000, (start + 40 * 60_000) * 1000]);
    expect(body.events.every((e: Record<string, unknown>) => !('timestamp_micros' in e))).toBe(true);
    const [first, second] = body.events.map((e: { params: { session_id: number } }) => e.params.session_id);
    expect(second).toBeGreaterThan(first);
    expect(JSON.stringify(body)).not.toContain('local-account');
    expect((await env.store.get()).kept).toEqual([]);

    // The kept milestone counts as reported: not sent again.
    await env.sender.record({ event, epoch: state.epoch, atMs: env.now(), receipt: 'local-account:run:started' });
    expect(env.fetcher).toHaveBeenCalledOnce();
    // Later events continue the last kept session when they come within half an hour.
    await env.send();
    expect(JSON.parse(env.fetcher.mock.calls[1][1].body).events[0].params.session_id).toBe(second);
  });

  it('a no drops the kept events unsent; nothing older than Google accepts and no more than the cap is kept', async () => {
    const env = environment();
    await env.send();
    await env.sender.consent('no');
    expect((await env.store.get()).kept).toEqual([]);
    await env.sender.consent('yes');
    expect(env.fetcher).not.toHaveBeenCalled();

    const fresh = environment();
    await fresh.send();
    fresh.tick(KEEP_MS);
    for (let i = 0; i < MAX_KEPT + 10; i++) await fresh.send();
    const kept = (await fresh.store.get()).kept;
    expect(kept).toHaveLength(MAX_KEPT);
    expect(kept.every((k) => k.atMs === fresh.now())).toBe(true); // the old one went
    await fresh.sender.consent('yes');
    expect(fresh.fetcher).toHaveBeenCalledTimes(MAX_KEPT / 25); // in batches of 25
    expect(JSON.parse(fresh.fetcher.mock.calls[0][1].body).events).toHaveLength(25);
  });

  it('a yes sends each kept event at its own time, never the time of sending; one older than Google accepts is dropped then, not moved', async () => {
    const env = environment();
    const first = env.now();
    await env.send(); // will be too old by the answer
    env.tick(60 * 60_000);
    const second = env.now();
    await env.sender.record({ event: { name: 'scan_finished', params: { duration_bucket: '1m_5m' } }, epoch: '', atMs: second });
    // The answer comes later, with nothing recorded meanwhile: the first event is now exactly as old as
    // Google accepts, which it would move to "72 hours ago" (a wrong time), so it isn't sent at all.
    env.tick(KEEP_MS - 60 * 60_000);
    const answeredAt = env.now();
    expect(answeredAt - first).toBe(KEEP_MS);
    await env.sender.consent('yes');
    expect(env.fetcher).toHaveBeenCalledOnce();
    const body = JSON.parse(env.fetcher.mock.calls[0][1].body);
    expect(body.events.map((e: { name: string }) => e.name)).toEqual(['scan_finished']);
    expect(body.events[0].params.timestamp_micros).toBe(second * 1000); // when it happened...
    expect(body.timestamp_micros).toBe(second * 1000);
    expect(JSON.stringify(body)).not.toContain(String(answeredAt * 1000)); // ...not when it was sent
    expect((await env.store.get()).kept).toEqual([]);
    // Events after the answer go at once and carry no time of their own: Google dates them on arrival.
    await env.send();
    const live = JSON.parse(env.fetcher.mock.calls[1][1].body);
    expect(live.timestamp_micros).toBeUndefined();
    expect(live.events[0].params.timestamp_micros).toBeUndefined();
  });

  it('a no drops every kept event, unsent, and a later yes doesn\'t bring them back', async () => {
    const env = environment();
    await env.send();
    env.tick(60_000);
    await env.sender.record({ event: { name: 'scan_finished', params: { duration_bucket: '1m_5m' } }, epoch: '', atMs: env.now() });
    expect((await env.store.get()).kept).toHaveLength(2);
    await env.sender.consent('no');
    expect((await env.store.get()).kept).toEqual([]);
    expect(env.fetcher).not.toHaveBeenCalled();
    const state = await env.sender.consent('yes');
    expect(env.fetcher).not.toHaveBeenCalled();
    await env.sender.record({ event, epoch: state.epoch, atMs: env.now() });
    expect(JSON.parse(env.fetcher.mock.calls[0][1].body).events).toHaveLength(1); // only the new one
  });

  it('builds without reporting keep nothing; erasing removes the kept events', async () => {
    const off = environment(false);
    await off.send();
    expect((await off.store.get()).kept).toEqual([]);
    const env = environment();
    await env.send();
    env.sender.stop();
    await eraseAllData(env.factory, { keys: async () => [], delete: async () => true } as unknown as CacheStorage);
    expect((await env.store.get()).kept).toEqual([]);
  });

  it('caps local floods without treating the cap as authentication', async () => {
    const env = environment();
    await env.sender.consent('yes');
    for (let i = 0; i < MAX_SENDS_PER_MINUTE + 5; i++) await env.send();
    expect(env.fetcher).toHaveBeenCalledTimes(MAX_SENDS_PER_MINUTE);
    env.tick(60_000);
    await env.send();
    expect(env.fetcher).toHaveBeenCalledTimes(MAX_SENDS_PER_MINUTE + 1);
  });
});

describe('privacy vocabulary and view', () => {
  it('validates enums and bucket boundaries rather than accepting arbitrary properties', () => {
    expect(checkedUsage({ name: 'surface_open_result', params: { source_surface: 'popup', target_surface: 'panel', result: 'failed' } })).not.toBeNull();
    expect(checkedUsage({ name: 'surface_ready', params: { surface: 'photos.google.com/account' } })).toBeNull();
    expect([0, 9999, 10000, 60000, 300000, 1800000, 7200000, 28800000, -1, NaN].map(durationBucket)).toEqual([
      'under_10s', 'under_10s', '10s_1m', '1m_5m', '5m_30m', '30m_2h', '2h_8h', '8h_plus', 'unknown', 'unknown',
    ]);
    expect(usageView('unknown', false)).toMatchObject({ ask: true, enabled: false });
    expect(usageView('yes', true)).toMatchObject({ ask: false, enabled: true });
    expect(checkedUsage({ name: 'surface_view', params: { surface: 'settings' } })).not.toBeNull();
  });

  it("a change or refusal of Google's is reported in fixed codes and one whole number, never words (2026-12-10)", () => {
    const problem = { feature: 'scan', stage: 'scan_album_list', problem_kind: 'changed', request: 'Z5xsfc', status_code: 0 };
    expect(checkedUsage({ name: 'google_problem', params: problem })).toEqual({ name: 'google_problem', params: problem });
    expect(checkedUsage({ name: 'google_problem', params: { ...problem, feature: 'account', stage: 'account_check', problem_kind: 'unclear_sign_in', request: 'none' } })).not.toBeNull();
    expect(checkedUsage({ name: 'google_problem', params: { ...problem, stage: 'trash_send', request: 'trash_write', status_code: 400 } })).not.toBeNull();
    expect(checkedUsage({ name: 'google_problem', params: { ...problem, status_code: 999 } })).not.toBeNull();
    // Anything else is refused: words where a code goes, a request id from no list, a number out of range or not whole, a missing or extra field.
    for (const params of [
      { ...problem, stage: 'scan: album list' },
      { ...problem, problem_kind: 'PROTOCOL' },
      { ...problem, request: 'abcdef' },
      { ...problem, status_code: '400' },
      { ...problem, status_code: 1000 },
      { ...problem, status_code: -1 },
      { ...problem, status_code: 3.5 },
      { ...problem, status_code: NaN },
      { ...problem, message: 'Album row 3 has no key' },
      { feature: 'scan', stage: 'scan_album_list', problem_kind: 'changed', request: 'Z5xsfc' },
    ]) expect(checkedUsage({ name: 'google_problem', params })).toBeNull();
    // A number is only accepted where the schema says so.
    expect(checkedUsage({ name: 'surface_view', params: { surface: 7 } })).toBeNull();
  });

  it('no graphics card is reported with the system family as a fixed code, never a card name or a version', () => {
    const params = { feature: 'analysis', reason: 'no_graphics_card', os: 'linux' };
    expect(checkedUsage({ name: 'graphics_unavailable', params })).toEqual({ name: 'graphics_unavailable', params });
    expect(checkedUsage({ name: 'graphics_unavailable', params: { feature: 'search', reason: 'no_webgpu', os: 'unknown' } })).not.toBeNull();
    for (const bad of [
      { ...params, os: 'Linux x86_64' },
      { ...params, os: 'fedora 44' },
      { ...params, reason: 'model' },
      { ...params, feature: 'scan' },
      { ...params, gpu: 'nvidia / turing' },
      { feature: 'analysis', reason: 'no_webgpu' },
    ]) expect(checkedUsage({ name: 'graphics_unavailable', params: bad })).toBeNull();
    expect(checkedUsage({ name: 'feature_failed', params: { feature: 'analysis', reason: 'no_webgpu' } })).not.toBeNull();
    expect(checkedUsage({ name: 'job_paused', params: { feature: 'analysis', reason: 'no_graphics_card', actor: 'automatic' } })).not.toBeNull();
  });

  it('asks once a scan has finished; Settings offers it at any time; the popup and panel keep the checkbox, the Scan tab does not', () => {
    for (const place of ['surface', 'question'] as const) {
      expect(usageView('unknown', true, place, false).shown).toBe(false);
      expect(usageView('unknown', true, place, true).shown).toBe(true);
    }
    expect(usageView('unknown', true, 'setting', false).shown).toBe(true);
    expect(usageView('no', true, 'surface', true).shown).toBe(true);
    expect(usageView('no', true, 'question', true).shown).toBe(false);
    expect(usageView('yes', true, 'question', true).shown).toBe(false);
    expect(usageView('no', true, 'setting', false).shown).toBe(true);
    const scan = { kind: 'library-scan', status: 'finished' } as Job;
    expect(anyScanFinished([])).toBe(false);
    expect(anyScanFinished([{ ...scan, status: 'running' } as Job, { ...scan, kind: 'analysis' } as Job])).toBe(false);
    expect(anyScanFinished([scan])).toBe(true);
  });

  it('a category review says only buckets and our own ids; a category not in the list, or a user\'s word, is refused', () => {
    const reviewed = {
      category: 'receipts', verdict: 'clutter', size_bucket: '100_999', set_aside: '2_9', set_aside_place: 'least_sure', trashed: 'some', least_sure_question: 'show_them',
    };
    expect(checkedUsage({ name: 'category_reviewed', params: reviewed })).not.toBeNull();
    expect(checkedUsage({ name: 'category_reviewed', params: { ...reviewed, category: 'hard-to-say', verdict: 'neutral' } })).not.toBeNull();
    expect(checkedUsage({ name: 'category_reviewed', params: { ...reviewed, category: 'my holiday' } })).toBeNull();
    expect(checkedUsage({ name: 'category_reviewed', params: { ...reviewed, category: 'photos' } })).toBeNull(); // Not a screenshot never shows
    expect(checkedUsage({ name: 'category_reviewed', params: { ...reviewed, set_aside: '3' } })).toBeNull();
    // The Clutter tab is "clutter" in usage, as users see it; the code's own name for it is never sent (since 0.6.17.4).
    expect(checkedUsage({ name: 'trash_approved', params: { source: 'clutter' } })).not.toBeNull();
    expect(checkedUsage({ name: 'surface_view', params: { surface: 'clutter' } })).not.toBeNull();
    expect(checkedUsage({ name: 'clutter_ready', params: { state: 'usable' } })).not.toBeNull();
    expect(checkedUsage({ name: 'clutter_ready', params: { state: 'many' } })).toBeNull();
    expect(checkedUsage({ name: 'feature_failed', params: { feature: 'clutter', reason: 'other' } })).not.toBeNull();
    expect(checkedUsage({ name: 'feature_failed', params: { feature: 'clutter', reason: 'unknown' } })).toBeNull(); // 'other' since 0.6.17.5
    expect(checkedUsage({ name: 'trash_approved', params: { source: 'categories' } })).toBeNull();
    expect(checkedUsage({ name: 'surface_view', params: { surface: 'categories' } })).toBeNull();
    expect(checkedUsage({ name: 'feature_failed', params: { feature: 'categories', reason: 'unknown' } })).toBeNull();
    expect(checkedUsage({ name: 'categories_ready', params: { state: 'usable' } })).toBeNull();
    // Duplicates says why it is blocked, always in our own words, and always says it (none when it isn't).
    expect(checkedUsage({ name: 'duplicates_ready', params: { state: 'blocked', blocked_reason: 'unfinished_scan' } })).not.toBeNull();
    expect(checkedUsage({ name: 'duplicates_ready', params: { state: 'usable', blocked_reason: 'none' } })).not.toBeNull();
    expect(checkedUsage({ name: 'duplicates_ready', params: { state: 'blocked', blocked_reason: 'SCAN_STALE' } })).toBeNull();
    expect(checkedUsage({ name: 'duplicates_ready', params: { state: 'blocked', blocked_reason: 'signed_out' } })).toBeNull();
    expect(checkedUsage({ name: 'duplicates_ready', params: { state: 'usable' } })).toBeNull();
  });

  it('says where and how long pages froze, and how fast previews came, only in fixed codes (since 0.6.17.8)', () => {
    const froze = { surface: 'search', duration_bucket: 'closed_frozen', seen_by: 'service_worker', script: 'unknown' };
    expect(checkedUsage({ name: 'page_froze', params: froze })).toEqual({ name: 'page_froze', params: froze });
    expect(checkedUsage({ name: 'page_froze', params: { ...froze, surface: 'engine', seen_by: 'page', script: 'ours', duration_bucket: '1s_5s' } })).not.toBeNull();
    const speed = { surface: 'clutter', typical_bucket: 'under_250ms', slow_bucket: '10s_plus', at_once_bucket: '21_plus', failed: 'some' };
    expect(checkedUsage({ name: 'preview_speed', params: speed })).toEqual({ name: 'preview_speed', params: speed });
    for (const params of [
      { ...froze, script: 'renderGrid at review.js:12345' },
      { ...froze, surface: 'review.html?account=someone@example.com' },
      { ...froze, duration_bucket: 12_000 },
      { ...froze, library_size: '10k_50k' }, // not sent: library-derived sizes wait for the privacy review
      { ...froze, extra: 'x' },
    ]) expect(checkedUsage({ name: 'page_froze', params })).toBeNull();
    for (const params of [
      { ...speed, surface: 'settings' },
      { ...speed, typical_bucket: '420ms' },
      { ...speed, at_once_bucket: 12 },
      { ...speed, library_size: '10k_50k' },
    ]) expect(checkedUsage({ name: 'preview_speed', params })).toBeNull();
  });

  it('reaches every freeze and preview bucket, and no other', () => {
    // An example for each value: a value added without a way to reach it, or one no longer reached, fails here.
    const freezes: Record<FreezeDuration, [number, boolean]> = { '1s_5s': [1_000, false], '5s_30s': [29_999, false], '30s_plus': [30_000, false], closed_frozen: [8_000, true] };
    expect(Object.keys(freezes).sort()).toEqual([...FREEZE_DURATIONS].sort());
    for (const [bucket, [ms, closed]] of Object.entries(freezes)) expect(freezeBucket(ms, closed)).toBe(bucket);
    expect(freezeBucket(4_999)).toBe('1s_5s');
    const speeds: Record<PreviewSpeed, number> = { under_250ms: 0, '250ms_1s': 250, '1s_3s': 2_999, '3s_10s': 3_000, '10s_plus': 60_000 };
    expect(Object.keys(speeds).sort()).toEqual([...PREVIEW_SPEEDS].sort());
    for (const [bucket, ms] of Object.entries(speeds)) expect(previewSpeedBucket(ms)).toBe(bucket);
    const atOnce: Record<PreviewsAtOnce, number> = { 1: 1, '2_6': 6, '7_20': 7, '21_plus': 40 };
    expect(Object.keys(atOnce).sort()).toEqual([...PREVIEWS_AT_ONCE].sort());
    for (const [bucket, count] of Object.entries(atOnce)) expect(previewsAtOnceBucket(count)).toBe(bucket);
  });

  it('documents every freeze and preview event and value (docs/usage-events.md), so GA explorations can be read', () => {
    const docs = readFileSync(resolve(import.meta.dirname, '../../../docs/usage-events.md'), 'utf8');
    for (const value of ['page_froze', 'preview_speed', 'seen_by', 'script', 'typical_bucket', 'slow_bucket', 'at_once_bucket',
      ...FREEZE_SURFACES, ...FREEZE_DURATIONS, ...FREEZE_SEEN_BY, ...FREEZE_SCRIPTS, ...PREVIEW_SURFACES, ...PREVIEW_SPEEDS, ...PREVIEWS_AT_ONCE]) {
      expect(docs, value).toContain(`\`${value}\``);
    }
  });

  it('counts a setup as new when reporting began before it, so a later yes still tells new from existing', () => {
    expect(setupStateOf([], null)).toBe('new');
    expect(setupStateOf([100, 50], 40)).toBe('new');
    expect(setupStateOf([100, 50], 60)).toBe('existing');
    expect(setupStateOf([100], null)).toBe('existing');
  });
});
