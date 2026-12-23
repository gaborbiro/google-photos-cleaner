import 'fake-indexeddb/auto';
import { NO_SITE_ACCESS, NO_SITE_ACCESS_TEXT } from '../../src/app/shared/siteAccess';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endJob, ENGINE_CLOSED_TEXT, ENGINE_FAILED_TEXT, jobId, NO_PROGRESS, pauseJob, reportProgress, startScanJob } from '../../src/app/shared/job';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import type { AppRequest } from '../../src/app/shared/messages';
import { IndexedDbProblemLog } from '../../src/app/shared/problemLog';
import { IndexedDbJobStore } from '../../src/app/shared/store';
import { CHANGES_CHANNEL } from '../../src/app/shared/constants';
import { mk, dk, fakeTakenAtMs } from './fakes';

function event<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>();
  return {
    listeners,
    addListener: vi.fn((listener: (...args: Args) => void) => { listeners.add(listener); }),
    removeListener: vi.fn((listener: (...args: Args) => void) => { listeners.delete(listener); }),
    emit: (...args: Args) => { for (const listener of [...listeners]) listener(...args); },
  };
}

const tab = { id: 42, windowId: 7, url: 'https://photos.google.com/', status: 'complete' } as chrome.tabs.Tab;
let receive: (message: AppRequest, sender: chrome.runtime.MessageSender, reply: (answer: unknown) => void) => boolean;
let updated: ReturnType<typeof event<[number, chrome.tabs.OnUpdatedInfo, chrome.tabs.Tab]>>;
let removed: ReturnType<typeof event<[number, chrome.tabs.OnRemovedInfo]>>;
let contextClicked: ReturnType<typeof event<[chrome.contextMenus.OnClickData, chrome.tabs.Tab?]>>;
let tabs: {
  query: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
};
let executeScript: ReturnType<typeof vi.fn>;
/** Chrome's permissions: whether Photo Cleaner may use photos.google.com (Site access), and its events. */
let permissions: {
  allowed: boolean;
  contains: ReturnType<typeof vi.fn>;
  onAdded: ReturnType<typeof event<[chrome.permissions.Permissions]>>;
  onRemoved: ReturnType<typeof event<[chrome.permissions.Permissions]>>;
};
/** Whether Chrome keeps the computer awake for Photo Cleaner: the level asked for, or null. */
let power: { level: string | null; requestKeepAwake: (level: string) => void; releaseKeepAwake: () => void };
let focusWindow: ReturnType<typeof vi.fn>;
let runtimeSend: ReturnType<typeof vi.fn>;
let contextCreate: ReturnType<typeof vi.fn>;
let installed: () => void;
let startup: () => void;
let connected: (port: chrome.runtime.Port) => void;
let platformInfo: ReturnType<typeof vi.fn>;
/** The background page (offscreen document): open until closed. */
let offscreen: { open: boolean; hasDocument: ReturnType<typeof vi.fn>; closeDocument: ReturnType<typeof vi.fn>; createDocument: ReturnType<typeof vi.fn>; Reason: { WORKERS: string } };

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  updated = event();
  removed = event();
  contextClicked = event();
  tabs = {
    query: vi.fn().mockResolvedValue([tab]),
    create: vi.fn().mockResolvedValue(tab),
    update: vi.fn().mockResolvedValue(tab),
    get: vi.fn().mockResolvedValue(tab),
    sendMessage: vi.fn().mockResolvedValue(true),
    // A sleeping tab reloads, then says so.
    reload: vi.fn(async (tabId: number) => { updated.emit(tabId, { status: 'complete' }, { ...tab, id: tabId }); }),
  };
  executeScript = vi.fn().mockResolvedValue([]);
  permissions = {
    allowed: true,
    contains: vi.fn(async () => permissions.allowed),
    onAdded: event(),
    onRemoved: event(),
  };
  power = {
    level: null,
    requestKeepAwake: (level) => { power.level = level; },
    releaseKeepAwake: () => { power.level = null; },
  };
  focusWindow = vi.fn().mockResolvedValue(undefined);
  runtimeSend = vi.fn().mockResolvedValue(undefined);
  contextCreate = vi.fn();
  platformInfo = vi.fn().mockResolvedValue({ os: 'win' });
  offscreen = {
    open: true,
    hasDocument: vi.fn(async () => offscreen.open),
    closeDocument: vi.fn(async () => { offscreen.open = false; }),
    createDocument: vi.fn(async () => { offscreen.open = true; }),
    Reason: { WORKERS: 'WORKERS' },
  };
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'photo-cleaner',
      getURL: (path: string) => `chrome-extension://photo-cleaner/${path}`,
      getManifest: () => ({ version: '9.8.7' }),
      sendMessage: runtimeSend,
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
      onConnect: { addListener: (listener: typeof connected) => { connected = listener; } },
      getPlatformInfo: platformInfo,
      onStartup: { addListener: (listener: () => void) => { startup = listener; } },
      onInstalled: { addListener: (listener: () => void) => { installed = listener; } },
    },
    tabs: { ...tabs, onUpdated: updated, onRemoved: removed },
    windows: { update: focusWindow },
    scripting: { executeScript },
    permissions,
    power,
    contextMenus: { create: contextCreate, onClicked: contextClicked },
    offscreen,
  });
  await import('../../src/app/background/main');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function send(message: AppRequest) {
  return new Promise<unknown>((resolve) => {
    expect(receive(message, { id: 'photo-cleaner' }, resolve)).toBe(true);
  });
}

describe('keeping the computer awake while working (2026-12-23)', () => {
  it('asks Chrome to, leaving the screen free to turn off, until the background page says otherwise', async () => {
    expect(await send({ kind: 'app-keep-awake', on: true })).toBe(true);
    expect(power.level).toBe('system');
    expect(await send({ kind: 'app-keep-awake', on: false })).toBe(true);
    expect(power.level).toBeNull();
  });

  it('lets it sleep once the background page closes with nothing left to do, or for erasing', async () => {
    await send({ kind: 'app-keep-awake', on: true });
    await send({ kind: 'app-engine-idle' });
    expect(power.level).toBeNull();
    await send({ kind: 'app-keep-awake', on: true });
    await send({ kind: 'app-erase-ai' });
    expect(power.level).toBeNull();
  });

  it('a restarted background page has to ask again', async () => {
    await send({ kind: 'app-keep-awake', on: true });
    await send({ kind: 'app-restart-engine' });
    expect(offscreen.open).toBe(true);
    expect(power.level).toBeNull();
  });

  it('a starting service worker lets it sleep if the background page is gone (it crashed), and only then', async () => {
    power.level = 'system';
    vi.resetModules();
    await import('../../src/app/background/main');
    await vi.waitFor(() => expect(offscreen.hasDocument).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(power.level).toBe('system');
    offscreen.open = false;
    vi.resetModules();
    await import('../../src/app/background/main');
    await vi.waitFor(() => expect(power.level).toBeNull());
  });
});

describe('opening Google Photos', () => {
  const popup = { id: 'photo-cleaner', url: 'chrome-extension://photo-cleaner/popup.html' };
  const review = { id: 'photo-cleaner', url: 'chrome-extension://photo-cleaner/review.html?account=acc1#scan' };
  const opened = { id: 51, windowId: 7, url: 'https://photos.google.com/', status: 'complete' } as chrome.tabs.Tab;
  const openPhotos = (sender: chrome.runtime.MessageSender) => new Promise<unknown>((resolve) => {
    expect(receive({ kind: 'app-open-photos' }, sender, resolve)).toBe(true);
  });
  /** No Photos tab is open: a new one, tab 51, loads and ends up as [loaded], answering the account check with [status]. */
  function nothingOpen(loaded: chrome.tabs.Tab, status: unknown) {
    tabs.query.mockResolvedValue([]);
    tabs.create.mockResolvedValue({ ...opened, url: '', pendingUrl: 'https://photos.google.com/', status: 'loading' });
    tabs.get.mockResolvedValue(loaded);
    tabs.sendMessage.mockResolvedValue(status);
  }
  const hasLoaded = () => updated.emit(51, { status: 'complete' }, opened);

  it.each([['popup', popup], ['review tab', review]])('from the %s, brings the open tab forward, in its window', async (_, sender) => {
    tabs.query.mockResolvedValue([{ ...tab, id: 84, windowId: 9 }]);
    expect(await openPhotos(sender)).toBe(true);
    expect(tabs.create).not.toHaveBeenCalled();
    expect(tabs.update).toHaveBeenCalledExactlyOnceWith(84, { active: true });
    expect(focusWindow).toHaveBeenCalledExactlyOnceWith(9, { focused: true });
  });

  it('from the review tab, a new tab opens in front', async () => {
    nothingOpen(opened, null);
    expect(await openPhotos(review)).toBe(true);
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: 'https://photos.google.com/', active: true });
  });

  it('from the popup, a new tab opens behind it and stays there once signed in, so the popup stays and offers the scan', async () => {
    nothingOpen(opened, { ok: true, data: { accountFingerprint: 'acc1' } });
    let answer: unknown;
    void openPhotos(popup).then((a) => { answer = a; });
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: 'https://photos.google.com/', active: false }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answer).toBeUndefined(); // still loading
    hasLoaded();
    await vi.waitFor(() => expect(answer).toBe(true));
    expect(tabs.update).not.toHaveBeenCalled();
    expect(focusWindow).not.toHaveBeenCalled();
  });

  it('from the popup, a new tab that Google sends on to its sign-in page comes forward, as nobody would see it otherwise', async () => {
    // No address: Chrome gives none for other sites without the "tabs" permission.
    nothingOpen({ ...opened, url: undefined }, null);
    const answer = openPhotos(popup);
    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    hasLoaded();
    expect(await answer).toBe(true);
    expect(tabs.sendMessage).not.toHaveBeenCalled();
    expect(tabs.update).toHaveBeenCalledExactlyOnceWith(51, { active: true });
  });

  it('from the popup, a new tab that is signed out comes forward once it has been asked a few times', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    nothingOpen(opened, { ok: false, error: { kind: 'SESSION', message: 'signed out' } });
    const answer = openPhotos(popup);
    await vi.advanceTimersByTimeAsync(1_000);
    hasLoaded();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(tabs.update).not.toHaveBeenCalled(); // Google's page may not be able to say straight away
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await answer).toBe(true);
    expect(tabs.update).toHaveBeenCalledExactlyOnceWith(51, { active: true });
  });
});

describe('opening the review tab', () => {
  const page = 'chrome-extension://photo-cleaner/review.html';

  it('opens a new tab on the tab asked for', async () => {
    tabs.query.mockResolvedValue([]);
    expect(await send({ kind: 'app-open-review', account: 'acc 1', tab: 'duplicates' })).toBe(true);
    expect(tabs.query).toHaveBeenCalledWith({ url: `${page}*` });
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: `${page}?account=acc%201#duplicates` });
    expect(tabs.update).not.toHaveBeenCalled();
  });

  it('brings an open review tab of the same account forward, changing only what follows # (so Chrome does not reload it)', async () => {
    const open = { id: 9, windowId: 3, url: `${page}?account=acc1`, status: 'complete' } as chrome.tabs.Tab;
    tabs.query.mockResolvedValue([open]);
    expect(await send({ kind: 'app-open-review', account: 'acc1', tab: 'duplicates' })).toBe(true);
    expect(tabs.create).not.toHaveBeenCalled();
    expect(tabs.update).toHaveBeenCalledExactlyOnceWith(9, { active: true, url: `${open.url}#duplicates` });
    expect(focusWindow).toHaveBeenCalledWith(3, { focused: true });
  });

  it('keeps "scanning" in the address of an open review tab of the same account, so Chrome does not reload it', async () => {
    const open = { id: 9, windowId: 3, url: `${page}?account=acc1&scanning`, status: 'complete' } as chrome.tabs.Tab;
    tabs.query.mockResolvedValue([open]);
    expect(await send({ kind: 'app-open-review', account: 'acc1', tab: 'duplicates' })).toBe(true);
    expect(tabs.update).toHaveBeenCalledExactlyOnceWith(9, { active: true, url: `${page}?account=acc1&scanning#duplicates` });
    tabs.update.mockClear();
    expect(await send({ kind: 'app-open-review', account: 'acc1', tab: null })).toBe(true);
    expect(tabs.update).toHaveBeenCalledExactlyOnceWith(9, { active: true }); // only brought forward
  });

  it('opens another account in a scanning review tab at that account\'s own address', async () => {
    const open = { id: 9, windowId: 3, url: `${page}?account=acc1&scanning#scan`, status: 'complete' } as chrome.tabs.Tab;
    tabs.query.mockResolvedValue([open]);
    expect(await send({ kind: 'app-open-review', account: 'acc2', tab: null })).toBe(true);
    expect(tabs.update).toHaveBeenCalledExactlyOnceWith(9, { active: true, url: `${page}?account=acc2` });
  });
});

describe('after an install or update', () => {
  it('every open Photos tab that is awake gets the page script; one asleep gets it as it wakes', async () => {
    tabs.query.mockResolvedValue([{ ...tab, id: 1 }, { ...tab, id: 2, discarded: true }]);
    installed();
    await vi.waitFor(() => expect(executeScript.mock.calls.map(([{ target }]) => target.tabId)).toEqual([1, 1]));
  });
});

describe('Stats for nerds', () => {
  it('adds one native image-menu item only on the review page and tells that page when it is chosen', async () => {
    installed();
    expect(contextCreate).toHaveBeenCalledExactlyOnceWith({
      id: 'photo-cleaner-stats-for-nerds',
      title: 'Stats for nerds',
      contexts: ['image'],
      documentUrlPatterns: ['chrome-extension://photo-cleaner/review.html*'],
    });
    contextClicked.emit({ menuItemId: 'photo-cleaner-stats-for-nerds', editable: false, mediaType: 'image' }, tab);
    await vi.waitFor(() => expect(runtimeSend).toHaveBeenCalledExactlyOnceWith({ kind: 'app-show-embedding-stats', tabId: 42 }));
  });

  it('ignores other context-menu items', async () => {
    contextClicked.emit({ menuItemId: 'something-else', editable: false }, tab);
    // Its own item, chosen after: once that reaches the review tab, the other one has long been turned away.
    contextClicked.emit({ menuItemId: 'photo-cleaner-stats-for-nerds', editable: false, mediaType: 'image' }, tab);
    await vi.waitFor(() => expect(runtimeSend).toHaveBeenCalled());
    expect(runtimeSend).toHaveBeenCalledExactlyOnceWith({ kind: 'app-show-embedding-stats', tabId: 42 });
  });
});
describe('which account is signed in', () => {
  const photos = (id: number, more: Partial<chrome.tabs.Tab> = {}) => ({ ...tab, id, ...more }) as chrome.tabs.Tab;
  const signedIn = (fingerprint: string) => ({ ok: true, data: { accountFingerprint: fingerprint, accountEmail: `${fingerprint}@example.com` } });
  const signedOut = { ok: false, error: { kind: 'SESSION', message: 'signed out' } };
  const never = () => new Promise(() => {});
  /** Each tab's answer to the account check, by its id. */
  function tabsAnswer(answers: Record<number, () => unknown>) {
    tabs.sendMessage.mockImplementation(async (tabId: number) => answers[tabId]());
  }
  /** Asks as the popup and review tab do. */
  function ask() {
    return send({ kind: 'app-account' });
  }
  const notResponding = { account: null, problem: 'The Google Photos tab is not responding; reload it.', photosTabOpen: true };

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('says when no Google Photos tab is open', async () => {
    tabs.query.mockResolvedValue([]);
    expect(await ask()).toEqual({ account: null, problem: 'No Google Photos tab is open.', photosTabOpen: false });
  });

  describe("Photo Cleaner's own check for new photos as it opens (2026-12-10)", () => {
    const HOUR = 3_600_000;
    /** A finished scan of [account] whose albums were read in full [hoursAgo] hours ago. */
    async function finishedScan(account: string, hoursAgo: number) {
      const readAtMs = Date.now() - hoursAgo * HOUR;
      const scan = reportProgress(startScanJob(account, readAtMs), { ...NO_PROGRESS, albumsReadAtMs: readAtMs }, readAtMs);
      await new IndexedDbJobStore().update(jobId('library-scan', account), () => endJob(scan, 'completed', null, readAtMs + 60_000));
    }
    const scanOf = (account: string) => new IndexedDbJobStore().get(jobId('library-scan', account));

    it('starts for the account signed in to Google Photos once its albums were read in full 18 hours ago, and runs it', async () => {
      await finishedScan('acc1', 17);
      await finishedScan('acc2', 19);
      offscreen.open = false;
      tabsAnswer({ 42: () => signedIn('acc1') });
      await ask();
      expect(await scanOf('acc1')).toMatchObject({ status: 'finished' });
      expect(offscreen.createDocument).not.toHaveBeenCalled();
      tabsAnswer({ 42: () => signedIn('acc2') });
      await ask();
      expect(await scanOf('acc2')).toMatchObject({ status: 'running', automatic: true });
      expect(offscreen.createDocument).toHaveBeenCalledOnce();
      // Asked again a few seconds later (every open page does): it is already running.
      await ask();
      expect(offscreen.createDocument).toHaveBeenCalledOnce();
    });

    it('starts nothing without a Google Photos tab signed in to the account', async () => {
      await finishedScan('acc1', 30);
      tabs.query.mockResolvedValue([]);
      await ask();
      tabs.query.mockResolvedValue([tab]);
      tabsAnswer({ 42: () => signedOut });
      await ask();
      expect(await scanOf('acc1')).toMatchObject({ status: 'finished' });
    });
  });

  it('gives a tab that does not answer 5 seconds, then says it is not responding', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    tabsAnswer({ 42: never });
    let answer: unknown;
    void ask().then((a) => { answer = a; });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toEqual(notResponding);
  });

  it('asks the other Photos tabs when the first is asleep or does not answer', async () => {
    tabs.query.mockResolvedValue([photos(1, { discarded: true }), photos(2), photos(3)]);
    tabsAnswer({ 2: () => Promise.reject(new Error('No listener')), 3: () => signedIn('acc3') });
    executeScript.mockImplementation(async ({ target }: { target: { tabId: number } }) => {
      if (target.tabId === 2) throw new Error('Cannot access the tab');
      return [];
    });
    expect(await ask()).toEqual({ account: { fingerprint: 'acc3', email: 'acc3@example.com' }, problem: null, photosTabOpen: true });
    expect(tabs.sendMessage.mock.calls.map(([tabId]) => tabId)).not.toContain(1); // a sleeping tab is not woken for this
  });

  it('asks every tab at once, so a frozen first tab costs the time limit once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    tabs.query.mockResolvedValue([photos(1), photos(2)]);
    tabsAnswer({ 1: never, 2: () => signedIn('acc2') });
    let answer: unknown;
    void ask().then((a) => { answer = a; });
    await vi.waitFor(() => expect(tabs.sendMessage).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers(); // the saved jobs, read once an account is known, need real timers
    await vi.waitFor(() => expect(answer).toMatchObject({ account: { fingerprint: 'acc2' } }));
  });

  it('without an account, gives the reason of a tab that answered before that of one asleep or not responding', async () => {
    tabs.query.mockResolvedValue([photos(1, { discarded: true }), photos(2)]);
    tabsAnswer({ 2: () => signedOut });
    expect(await ask()).toEqual({ account: null, problem: 'Google Photos is signed out in this tab.', photosTabOpen: true });
  });

  it("tells a sign-out from Google's change: a page plainly signed in without its session values is Google's change, logged; one that can't say is both (2026-12-10)", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    tabs.query.mockResolvedValue([photos(2)]);
    // A real sign-out (the page shows it, or a request was sent to sign-in): said as one, and nothing logged.
    tabsAnswer({ 2: () => signedOut });
    expect(await ask()).toMatchObject({ problem: 'Google Photos is signed out in this tab.' });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('account check'), expect.anything());
    // Plainly signed in, the values gone: Google changed its page.
    tabsAnswer({ 2: () => ({ ok: false, error: { kind: 'PROTOCOL', message: 'Google Photos is signed in, but its page no longer has the session values Photo Cleaner reads (missing: SNlM0e)' } }) });
    expect(await ask()).toMatchObject({ account: null, problem: expect.stringContaining('Google may have changed something') });
    expect(warn).toHaveBeenCalledWith('Photo Cleaner: unexpected answer from Google Photos (account check)', expect.objectContaining({ kind: 'PROTOCOL' }));
    // The signs can't settle it.
    warn.mockClear();
    tabsAnswer({ 2: () => ({ ok: false, error: { kind: 'SESSION', maybeGoogleChange: true, message: 'Google Photos session values not found' } }) });
    expect(await ask()).toMatchObject({
      account: null,
      problem: 'Google Photos looks signed out, or Google changed something. If it is signed out, sign in again at photos.google.com; if not, check for a Photo Cleaner update.',
    });
    expect(warn).toHaveBeenCalledWith('Photo Cleaner: unexpected answer from Google Photos (account check)', expect.objectContaining({ kind: 'SESSION' }));
  });

  it('logs a tab stuck on one problem once, not on each of a page’s checks every 5 seconds, until its answer changes (2026-12-21)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logged = () => warn.mock.calls.filter(([text]) => text === 'Photo Cleaner: unexpected answer from Google Photos (account check)').length;
    const unclear = () => ({ ok: false, error: { kind: 'SESSION', maybeGoogleChange: true, message: 'Google Photos session values not found' } });
    tabs.query.mockResolvedValue([photos(2)]);
    tabsAnswer({ 2: unclear });
    for (let i = 0; i < 3; i++) expect(await ask()).toMatchObject({ account: null, problem: expect.stringContaining('Google changed something') });
    expect(logged()).toBe(1);
    // Another problem in the same tab is logged.
    tabsAnswer({ 2: () => ({ ok: false, error: { kind: 'PROTOCOL', message: 'Google Photos is signed in, but its page no longer has the session values Photo Cleaner reads (missing: SNlM0e)' } }) });
    await ask();
    await ask();
    expect(logged()).toBe(2);
    // Signed in again, then the same problem again: logged, as it came back.
    tabsAnswer({ 2: () => signedIn('acc2') });
    expect(await ask()).toMatchObject({ account: { fingerprint: 'acc2' } });
    tabsAnswer({ 2: unclear });
    await ask();
    expect(logged()).toBe(3);
    // Another tab with the same problem has its own.
    tabs.query.mockResolvedValue([photos(3)]);
    tabsAnswer({ 3: unclear });
    await ask();
    expect(logged()).toBe(4);
  });

  it('without any answer, gives the first tab’s reason', async () => {
    tabs.query.mockResolvedValue([photos(1, { discarded: true }), photos(2, { discarded: true })]);
    expect(await ask()).toEqual({ account: null, problem: 'The Google Photos tab is asleep; click on it to wake it.', photosTabOpen: true });
    expect(tabs.sendMessage).not.toHaveBeenCalled();
  });

});

describe('running a request in a Google Photos tab', () => {
  const signedIn = { ok: true, data: { accountFingerprint: 'acc1' } };
  const cutOff = { ok: false, error: { kind: 'TRANSIENT', message: 'Page script did not answer in time' } };
  const done = { ok: true, data: { done: true } };
  const trash = { kind: 'app-run-op', account: 'acc1', op: 'moveToTrash', params: { account: 'acc1', dedupKeys: ['d1'] } } as const;
  const read = { kind: 'app-run-op', account: 'acc1', op: 'listLibraryPage', params: {} } as const;
  /** The tab's answers: `status` says acc1; the others are taken in turn from [answers] (a function throws). */
  function tabAnswers(...answers: unknown[]) {
    tabs.sendMessage.mockImplementation(async (_: number, command: { op: string }) => {
      if (command.op === 'status') return signedIn;
      const next = answers.shift();
      return typeof next === 'function' ? next() : next;
    });
  }
  const sent = (op: string) => tabs.sendMessage.mock.calls.filter(([, command]) => command.op === op).length;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('a read cut off by a tab that fell asleep is sent again once the tab is awake', async () => {
    tabAnswers(cutOff, done);
    tabs.get.mockResolvedValue({ ...tab, discarded: true });
    expect(await send(read)).toEqual(done);
    expect(tabs.reload).toHaveBeenCalledExactlyOnceWith(42);
    expect(sent('listLibraryPage')).toBe(2);
  });

  it('a trash request is never sent again after a tab fell asleep: it may have reached Google already', async () => {
    tabAnswers(cutOff, done);
    tabs.get.mockResolvedValue({ ...tab, discarded: true });
    expect(await send(trash)).toEqual(cutOff);
    expect(sent('moveToTrash')).toBe(1);
    expect(tabs.reload).not.toHaveBeenCalled();
  });

  it('nor a restore', async () => {
    tabAnswers(cutOff, done);
    tabs.get.mockResolvedValue({ ...tab, discarded: true });
    expect(await send({ ...trash, op: 'restoreFromTrash' })).toEqual(cutOff);
    expect(sent('restoreFromTrash')).toBe(1);
  });

  it('a trash request cut off inside the browser is not sent again, and answers a passing failure', async () => {
    tabAnswers(() => { throw new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received'); }, done);
    expect(await send(trash)).toEqual({ ok: false, error: { kind: 'TRANSIENT', message: 'The Google Photos tab stopped answering' } });
    expect(sent('moveToTrash')).toBe(1);
    expect(executeScript).not.toHaveBeenCalled();
  });

  it('a trash request that never arrived (nothing listened in the tab yet) is sent once the page script is in', async () => {
    tabAnswers(() => { throw new Error('Could not establish connection. Receiving end does not exist.'); }, done);
    expect(await send(trash)).toEqual(done);
    expect(executeScript).toHaveBeenCalledTimes(2); // page script and relay
    expect(sent('moveToTrash')).toBe(2);
  });

  it('a read that failed for any reason is sent again once the page script is in', async () => {
    tabAnswers(() => { throw new Error('The message port closed before a response was received.'); }, done);
    expect(await send(read)).toEqual(done);
    expect(sent('listLibraryPage')).toBe(2);
  });

  describe('a tab the browser froze (Edge’s sleeping tabs: the relay’s own time limit does not run either, 2026-12-10)', () => {
    const never = () => new Promise(() => {});
    const notResponding = { ok: false, error: { kind: 'NO_PHOTOS_TAB', message: 'The Google Photos tab did not answer, even after it was reloaded' } };
    /** Lets every answer already given arrive, without moving the clock (vi.waitFor would move it). */
    const settle = () => vi.advanceTimersByTimeAsync(0);
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });

    it('a read with no answer in 2 minutes reloads the tab and is sent again', async () => {
      tabAnswers(never, done);
      let answer: unknown;
      void send(read).then((a) => { answer = a; });
      await settle();
      expect(sent('listLibraryPage')).toBe(1);
      await vi.advanceTimersByTimeAsync(119_999);
      expect(tabs.reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toEqual(done);
      expect(tabs.reload).toHaveBeenCalledExactlyOnceWith(42);
      expect(sent('listLibraryPage')).toBe(2);
    });

    it('a read still without an answer after the reload says the tab is not responding, instead of waiting forever', async () => {
      tabAnswers(never, never);
      let answer: unknown;
      void send(read).then((a) => { answer = a; });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(sent('listLibraryPage')).toBe(2);
      expect(answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(answer).toEqual(notResponding);
      expect(tabs.reload).toHaveBeenCalledOnce();
    });

    it('the account check before a request reloads a tab silent for 30 seconds', async () => {
      let statusAsked = 0;
      tabs.sendMessage.mockImplementation(async (_: number, command: { op: string }) => {
        if (command.op === 'status') return ++statusAsked === 1 ? never() : signedIn;
        return done;
      });
      let answer: unknown;
      void send(read).then((a) => { answer = a; });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(tabs.reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toEqual(done);
      expect(tabs.reload).toHaveBeenCalledExactlyOnceWith(42);
    });

    it('a tab silent in the account check even after the reload is not responding, not closed', async () => {
      tabs.sendMessage.mockImplementation(never);
      let answer: unknown;
      void send(read).then((a) => { answer = a; });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(tabs.sendMessage).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(answer).toEqual(notResponding);
      expect(sent('listLibraryPage')).toBe(0);
    });

    it('reads that find the tab frozen a few seconds apart reload it once, and are each sent again', async () => {
      // Every read before the reload gets no answer; every one after it is answered.
      let reloaded = false;
      tabs.reload.mockImplementation(async (tabId: number) => {
        reloaded = true;
        updated.emit(tabId, { status: 'complete' }, { ...tab, id: tabId });
      });
      tabs.sendMessage.mockImplementation(async (_: number, command: { op: string }) => {
        if (command.op === 'status') return signedIn;
        return reloaded ? done : never();
      });
      const preview = { ...read, op: 'fetchPreview', params: { thumbUrl: 'u', sizePx: 100 } } as const;
      const answers = [send(read)];
      await vi.advanceTimersByTimeAsync(3_000);
      answers.push(send(preview));
      await vi.advanceTimersByTimeAsync(3_000);
      answers.push(send(preview));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await Promise.all(answers)).toEqual([done, done, done]);
      expect(tabs.reload).toHaveBeenCalledOnce();
      expect(sent('listLibraryPage')).toBe(2);
      expect(sent('fetchPreview')).toBe(4);
    });

    it('a trash request gets no time limit and no reload: the tab may still send it once it thaws', async () => {
      tabAnswers(never);
      void send(trash);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(tabs.reload).not.toHaveBeenCalled();
      expect(sent('moveToTrash')).toBe(1);
    });
  });

  it('a tab whose answer is not a result says so, as an answer that does not fit', async () => {
    tabAnswers('not a result');
    expect(await send(read)).toMatchObject({ ok: false, error: { kind: 'PROTOCOL' } });
  });

  it('a tab that says it is signed in without saying to which account is not used', async () => {
    tabs.sendMessage.mockResolvedValue({ ok: true, data: {} });
    expect(await send(read)).toMatchObject({ ok: false, error: { kind: 'PROTOCOL' } });
    expect(sent('listLibraryPage')).toBe(0);
  });

  describe('keeping the Google Photos tab awake while working (Memory Saver, 2026-12-13)', () => {
    const keptAwake = () => tabs.update.mock.calls.filter(([, change]) => change.autoDiscardable === false).map(([tabId]) => tabId);
    const letSleep = () => tabs.update.mock.calls.filter(([, change]) => change.autoDiscardable === true).map(([tabId]) => tabId);

    it('the tab a request runs in may not be put to sleep, asked of Chrome once, before the request is sent', async () => {
      tabs.sendMessage.mockImplementation(async (_: number, command: { op: string }) => {
        if (command.op === 'status') return signedIn;
        expect(keptAwake()).toEqual([42]);
        return done;
      });
      expect(await send(read)).toEqual(done);
      expect(await send(trash)).toEqual(done);
      expect(keptAwake()).toEqual([42]);
    });

    it('once the background page has nothing left to do, every Photos tab kept awake may sleep again, and no other', async () => {
      tabAnswers(done);
      await send(read);
      tabs.query.mockResolvedValue([{ ...tab, autoDiscardable: false }, { ...tab, id: 43, autoDiscardable: true }]);

      expect(await send({ kind: 'app-engine-idle' })).toBe(true);

      expect(offscreen.closeDocument).toHaveBeenCalledOnce();
      expect(letSleep()).toEqual([42]);
      // The next work keeps it awake again.
      tabAnswers(done);
      await send(read);
      expect(keptAwake()).toEqual([42, 42]);
    });

    it('a tab kept awake before the service worker restarted is let go too', async () => {
      // Nothing was asked in this service worker's life; Chrome still says the tab is kept awake.
      tabs.query.mockResolvedValue([{ ...tab, autoDiscardable: false }]);
      expect(await send({ kind: 'app-engine-idle' })).toBe(true);
      expect(letSleep()).toEqual([42]);
    });

    it('stays awake while trash work is left', async () => {
      const review = new IndexedDbReviewStore(indexedDB);
      await review.recordDecision('account-a', 'group-a', 'APPROVED', [{ mediaKey: mk('lib-1'), dedupKey: dk('dedup-1'), takenAtMs: fakeTakenAtMs(1) }], [mk('lib-1')], Date.now());
      tabs.query.mockResolvedValue([{ ...tab, autoDiscardable: false }]);
      expect(await send({ kind: 'app-engine-idle' })).toBe(true);
      expect(letSleep()).toEqual([]);
    });

    it('is let go when the AI data is erased, which stops the scan under way', async () => {
      tabs.query.mockResolvedValue([{ ...tab, autoDiscardable: false }]);
      expect(await send({ kind: 'app-erase-ai' })).toEqual({ ok: true });
      expect(letSleep()).toEqual([42]);
    });

    it('if Chrome refuses, the request is still sent, and Chrome is asked again next time', async () => {
      tabs.update.mockRejectedValueOnce(new Error('No tab with id: 42'));
      tabAnswers(done, done);
      expect(await send(read)).toEqual(done);
      expect(console.warn).toHaveBeenCalledWith('Photo Cleaner: could not keep the Google Photos tab awake', expect.any(Error));
      expect(await send(read)).toEqual(done);
      expect(keptAwake()).toEqual([42, 42]);
    });
  });
});

describe('access to photos.google.com taken away (Site access off, or "On click")', () => {
  const read = { kind: 'app-run-op', account: 'acc1', op: 'listLibraryPage', params: {} } as const;
  const trash = { kind: 'app-run-op', account: 'acc1', op: 'moveToTrash', params: { account: 'acc1', dedupKeys: ['d1'] } } as const;

  beforeEach(() => {
    permissions.allowed = false;
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('the popup is told so, and offered to allow it, not that no Google Photos tab is open', async () => {
    // Without the access Chrome hides which tabs are Google Photos: the query finds none.
    tabs.query.mockResolvedValue([]);
    const answer = { account: null, problem: NO_SITE_ACCESS_TEXT, photosTabOpen: null, noSiteAccess: true };
    expect(await send({ kind: 'app-account' })).toEqual(answer);
    expect(tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('a read or a trash request is not sent, and answers that it waits for the access', async () => {
    expect(await send(read)).toEqual({ ok: false, error: NO_SITE_ACCESS });
    expect(await send(trash)).toEqual({ ok: false, error: NO_SITE_ACCESS });
    expect(tabs.sendMessage).not.toHaveBeenCalled();
    expect(executeScript).not.toHaveBeenCalled();
  });

  it('once allowed again, every open Photos tab that is awake gets the page script, which says it is ready, so waiting work carries on', async () => {
    tabs.query.mockResolvedValue([{ ...tab, id: 1 }, { ...tab, id: 2, discarded: true }]);
    permissions.allowed = true;
    permissions.onAdded.emit({ origins: ['https://photos.google.com/*'] });
    await vi.waitFor(() => expect(executeScript.mock.calls.map(([{ target }]) => target.tabId)).toEqual([1, 1]));
  });

  it('other permissions changing set nothing up', async () => {
    permissions.onAdded.emit({ origins: ['https://example.com/*'] });
    permissions.onAdded.emit({ permissions: ['idle'] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tabs.query).not.toHaveBeenCalled();
  });
});

describe('requests the service worker does not understand', () => {
  it('are not answered, and are logged', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reply = vi.fn();
    for (const message of [
      { kind: 'app-run-op', account: 'acc1', op: 'deleteEverything', params: {} },
      { kind: 'app-run-op', account: 'acc1', op: 'moveToTrash' },
      { kind: 'app-show-panel', tabId: 42 }, // removed with Chrome's side panel
      { kind: 'app-open-review', account: null, tab: 'nowhere' },
      { kind: 'app-no-such-request' },
    ]) {
      expect(receive(message as unknown as AppRequest, { id: 'photo-cleaner' }, reply)).toBe(false);
    }
    expect(reply).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(5);
  });

  it('messages that are not for the service worker are left alone, unlogged', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(receive({ kind: 'app-show-embedding-stats', tabId: 3 } as unknown as AppRequest, { id: 'photo-cleaner' }, vi.fn())).toBe(false);
    expect(receive({ kind: 'usage-probe' } as unknown as AppRequest, { id: 'photo-cleaner' }, vi.fn())).toBe(false);
    expect(error).not.toHaveBeenCalled();
  });
});

describe('the background page failing', () => {
  const running = (account: string) => startScanJob(account, Date.now());

  it('one that could not start: the error is kept (scrubbed), its jobs pause saying why, and it is closed so Resume starts a new one', async () => {
    const jobs = new IndexedDbJobStore();
    await jobs.update(jobId('library-scan', 'never-started'), () => running('never-started'));
    await jobs.update(jobId('library-scan', 'already-paused'), () => pauseJob(running('already-paused'), Date.now()));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stack = 'TypeError: chrome.runtime.getManifest is not a function\n    at keepProblemsHere (chrome-extension://abcdefghijklmnopabcdefghijklmnop/engine.js:2:30)';
    expect(await send({ kind: 'app-engine-error', started: false, message: 'TypeError: chrome.runtime.getManifest is not a function', stack })).toBe(true);
    expect(await jobs.get(jobId('library-scan', 'never-started'))).toMatchObject({ status: 'paused', resumeWhenPhotosOpen: false, progress: { notice: ENGINE_FAILED_TEXT } });
    expect(await jobs.get(jobId('library-scan', 'already-paused'))).toMatchObject({ status: 'paused', progress: { notice: null } });
    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
    const [kept] = await new IndexedDbProblemLog().recent(Date.now());
    expect(kept).toMatchObject({
      where: 'background page: could not start', kind: 'UNEXPECTED', version: '0.0.0-test',
      message: 'TypeError: chrome.runtime.getManifest is not a function', stack: 'at keepProblemsHere (engine.js:2:30)',
    });
    expect(error).toHaveBeenCalled();
  });

  it('an error after it started is only kept: its jobs go on', async () => {
    const jobs = new IndexedDbJobStore();
    await jobs.update(jobId('library-scan', 'still-going'), () => running('still-going'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await send({ kind: 'app-engine-error', started: true, message: 'Error: something minor', stack: null })).toBe(true);
    expect(await jobs.get(jobId('library-scan', 'still-going'))).toMatchObject({ status: 'running' });
    expect(offscreen.closeDocument).not.toHaveBeenCalled();
    expect((await new IndexedDbProblemLog().recent(Date.now()))[0]).toMatchObject({ where: 'background page: error', message: 'Error: something minor', stack: null });
  });

  it('Restart closes a page that stopped responding and starts a new one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await send({ kind: 'app-restart-engine' })).toBe(true);
    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
    expect(offscreen.createDocument).toHaveBeenCalledOnce();
    expect(offscreen.open).toBe(true);
  });
});

describe('in Firefox: the background page in a pinned tab, no keeping the computer awake', () => {
  const engineUrl = 'chrome-extension://photo-cleaner/engine.html';
  /** The open tabs other than the Photos tab: the engine's, once opened. */
  let engineTabs: chrome.tabs.Tab[];

  beforeEach(async () => {
    // The service worker again, as built for Firefox: its own tabs API, and neither offscreen documents nor chrome.power.
    vi.resetModules();
    vi.doMock('../../src/app/shared/version', async (actual) => ({ ...(await actual<object>()), BROWSER: 'firefox' }));
    engineTabs = [];
    tabs.query.mockImplementation(async ({ url }: chrome.tabs.QueryInfo) => (url === `${engineUrl}*` ? engineTabs : [tab]));
    tabs.create.mockImplementation(async (properties: chrome.tabs.CreateProperties) => {
      const created = { id: 90 + engineTabs.length, windowId: 7, url: properties.url, pinned: properties.pinned, active: false } as chrome.tabs.Tab;
      engineTabs.push(created);
      return created;
    });
    const remove = vi.fn(async (ids: number | number[]) => {
      const gone = [ids].flat();
      engineTabs = engineTabs.filter((t) => !gone.includes(t.id!));
      for (const id of gone) removed.emit(id, { windowId: 7, isWindowClosing: false });
    });
    const firefox = { ...(globalThis as unknown as { chrome: Record<string, unknown> }).chrome };
    delete firefox.offscreen;
    delete firefox.power;
    vi.stubGlobal('chrome', { ...firefox, tabs: { ...tabs, remove, onUpdated: updated, onRemoved: removed } });
    await import('../../src/app/background/main');
  });

  afterEach(() => {
    vi.doUnmock('../../src/app/shared/version');
  });

  it('opens the background page as a pinned tab behind the others, once, and closes it when the work is done', async () => {
    expect(await send({ kind: 'app-wake-engine' })).toBe(true);
    expect(await send({ kind: 'app-wake-engine' })).toBe(true);
    expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: engineUrl, active: false, pinned: true });
    expect(engineTabs).toHaveLength(1);
    expect(await send({ kind: 'app-engine-idle' })).toBe(true);
    expect(engineTabs).toEqual([]);
  });

  it('replaces a tab Firefox unloaded, which runs nothing', async () => {
    engineTabs = [{ id: 80, windowId: 7, url: engineUrl, discarded: true } as chrome.tabs.Tab];
    expect(await send({ kind: 'app-wake-engine' })).toBe(true);
    expect(engineTabs.map((t) => [t.id, t.discarded])).toEqual([[90, undefined]]);
  });

  it('after a restart or a new load, replaces an engine tab Firefox restored, which may be an empty page running nothing', async () => {
    const jobs = new IndexedDbJobStore();
    await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', Date.now()));
    for (const event of [startup, installed]) {
      // Loaded, as far as Firefox says: restored while the add-on wasn't, its page never started.
      engineTabs = [{ id: 80, windowId: 7, url: engineUrl, status: 'complete' } as chrome.tabs.Tab];
      tabs.create.mockClear();

      event();

      await vi.waitFor(() => expect(tabs.create).toHaveBeenCalledExactlyOnceWith({ url: engineUrl, active: false, pinned: true }));
      expect(engineTabs.map((t) => t.id)).not.toContain(80);
      expect(engineTabs).toHaveLength(1);
      // Closed by Photo Cleaner, not by the user: the scan goes on.
      expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'running' });
    }
  });

  it('after a restart with nothing to carry on, closes a restored engine tab and opens none', async () => {
    engineTabs = [{ id: 80, windowId: 7, url: engineUrl } as chrome.tabs.Tab];

    startup();

    await vi.waitFor(() => expect(engineTabs).toEqual([]));
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it('closing the tab by hand pauses the running scan, saying so; the tab closing itself pauses nothing', async () => {
    const jobs = new IndexedDbJobStore();
    await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', Date.now()));
    expect(await send({ kind: 'app-wake-engine' })).toBe(true);
    // Restart closes the tab itself, and opens a new one: the scan goes on.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await send({ kind: 'app-restart-engine' })).toBe(true);
    expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'running' });
    // The user closes it.
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const [open] = engineTabs;
    engineTabs = [];
    removed.emit(open!.id!, { windowId: 7, isWindowClosing: false });
    await vi.waitFor(async () => expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'paused', progress: { notice: ENGINE_CLOSED_TEXT } }));
    // Another tab closing is not the engine's.
    await jobs.update(jobId('library-scan', 'account-b'), () => startScanJob('account-b', Date.now()));
    removed.emit(42, { windowId: 7, isWindowClosing: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await jobs.get(jobId('library-scan', 'account-b'))).toMatchObject({ status: 'running' });
  });

  it('leaves the computer to sleep as it is set to: Firefox can\'t keep it awake, and nothing fails for it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await send({ kind: 'app-wake-engine' })).toBe(true);
    expect(await send({ kind: 'app-keep-awake', on: true })).toBe(true);
    expect(await send({ kind: 'app-keep-awake', on: false })).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(await send({ kind: 'app-restart-engine' })).toBe(true);
    expect(engineTabs).toHaveLength(1);
    expect(await send({ kind: 'app-engine-idle' })).toBe(true);
    expect(engineTabs).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});

describe('erasing the AI data, keeping the choices', () => {
  it('stops the scan under way first, keeps the background page closed while erasing, then tells every open page', async () => {
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', Date.now()));
    const heard: string[] = [];
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    channel.onmessage = (message: MessageEvent<{ kind: string }>) => { heard.push(message.data.kind); };
    // A page asks for the background page while it is being closed for the erase: it stays closed.
    let createdWhileErasing: number | null = null;
    offscreen.closeDocument.mockImplementation(async () => {
      offscreen.open = false;
      expect(await send({ kind: 'app-wake-engine' })).toBe(true);
      createdWhileErasing = offscreen.createDocument.mock.calls.length;
    });
    vi.spyOn(console, 'info').mockImplementation(() => {});

    expect(await send({ kind: 'app-erase-ai' })).toEqual({ ok: true });

    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
    expect(createdWhileErasing).toBe(0);
    // The scan's job went with its data: no page shows a scan whose photos are gone, and nothing is left to resume.
    expect(await jobs.all()).toEqual([]);
    await vi.waitFor(() => expect(heard).toContain('ai-erased'));
    expect(heard).not.toContain('erased');
    // No trash work: the background page stays closed.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(offscreen.createDocument).not.toHaveBeenCalled();
    channel.close();
  });

  it('a failed erase is answered as a failure, and the background page can be started again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    offscreen.closeDocument.mockRejectedValueOnce(new Error('Chrome could not close it'));
    expect(await send({ kind: 'app-erase-ai' })).toMatchObject({ error: expect.any(String) });
    offscreen.open = false;
    expect(await send({ kind: 'app-wake-engine' })).toBe(true);
    expect(offscreen.createDocument).toHaveBeenCalledOnce();
  });
});

describe('background trash work', () => {
  it('keeps the engine open while the queue has work, then lets it close', async () => {
    const review = new IndexedDbReviewStore(indexedDB);
    await review.recordDecision('account-a', 'group-a', 'APPROVED', [{ mediaKey: mk('lib-1'), dedupKey: dk('dedup-1'), takenAtMs: fakeTakenAtMs(1) }], [mk('lib-1')], Date.now());

    expect(await send({ kind: 'app-engine-idle' })).toBe(true);
    expect(offscreen.closeDocument).not.toHaveBeenCalled();

    const [queued] = await review.jobs('account-a', ['QUEUED']);
    await review.transition(queued!.id, 'QUEUED', 'CANCELLED', null, Date.now());
    expect(await send({ kind: 'app-engine-idle' })).toBe(true);
    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
  });

  it('reopens the engine after a browser restart when trash work was saved', async () => {
    const review = new IndexedDbReviewStore(indexedDB);
    await review.recordDecision('account-a', 'group-a', 'APPROVED', [{ mediaKey: mk('lib-1'), dedupKey: dk('dedup-1'), takenAtMs: fakeTakenAtMs(1) }], [mk('lib-1')], Date.now());
    offscreen.open = false;

    startup();

    await vi.waitFor(() => expect(offscreen.createDocument).toHaveBeenCalledOnce());
    expect(offscreen.open).toBe(true);
  });

  it('erasing the AI data keeps the trash work, and the engine carries it on afterwards', async () => {
    const review = new IndexedDbReviewStore(indexedDB);
    await review.recordDecision('account-a', 'group-a', 'APPROVED', [{ mediaKey: mk('lib-1'), dedupKey: dk('dedup-1'), takenAtMs: fakeTakenAtMs(1) }], [mk('lib-1')], Date.now());

    expect(await send({ kind: 'app-erase-ai' })).toEqual({ ok: true });

    expect(await review.jobs('account-a', ['QUEUED'])).toHaveLength(1);
    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(offscreen.createDocument).toHaveBeenCalledOnce());
    expect(offscreen.open).toBe(true);
  });

  it('says so when the saved work cannot be started again after a browser restart', async () => {
    const review = new IndexedDbReviewStore(indexedDB);
    await review.recordDecision('account-a', 'group-a', 'APPROVED', [{ mediaKey: mk('lib-1'), dedupKey: dk('dedup-1'), takenAtMs: fakeTakenAtMs(1) }], [mk('lib-1')], Date.now());
    offscreen.open = false;
    offscreen.createDocument.mockRejectedValue(new Error('Only a single offscreen document may be created'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    startup();

    await vi.waitFor(() => expect(error).toHaveBeenCalledWith('Photo Cleaner: could not start the saved work again', expect.any(Error)));
  });
});


describe('pages that freeze', () => {
  /** A page's port to the service worker, as Chrome hands it over: [url] is the page's address. */
  function pagePort(url: string) {
    const messages = event<[unknown]>();
    const disconnects = event<[]>();
    const port = {
      name: 'photo-cleaner-heartbeat',
      sender: { id: 'photo-cleaner', url },
      onMessage: messages,
      onDisconnect: disconnects,
      disconnect: vi.fn(),
      postMessage: vi.fn(),
    } as unknown as chrome.runtime.Port;
    connected(port);
    return { port, beat: (surface: string, visible = true) => messages.emit({ kind: 'beat', surface, visible }), close: () => disconnects.emit() };
  }

  const freezes = () => new IndexedDbProblemLog(indexedDB).recentFreezes(Date.now());

  it('a visible page that stops beating, then goes away (Exit page), is kept as closed frozen, the service worker kept running meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const page = pagePort('chrome-extension://photo-cleaner/review.html?account=a#search');
    page.beat('search');
    await vi.advanceTimersByTimeAsync(3_000);
    page.beat('search');
    // Frozen: no beat for 25 s.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(platformInfo).toHaveBeenCalled();
    page.close();

    await vi.waitFor(async () => expect(await freezes()).toMatchObject([{ surface: 'search', seenBy: 'service worker', ending: 'closed frozen', measuredBy: 'heartbeat', durationMs: 25_000, frames: 0, scripts: [] }]));
  });

  it('a page that beats again is kept with how long it froze; one that only paused for a few seconds, or hid, is not', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const page = pagePort('chrome-extension://photo-cleaner/popup.html');
    page.beat('popup');
    await vi.advanceTimersByTimeAsync(4_000);
    page.beat('popup');
    page.beat('popup', false);
    await vi.advanceTimersByTimeAsync(60_000);
    page.beat('popup');
    await vi.advanceTimersByTimeAsync(12_000);
    page.beat('popup');

    await vi.waitFor(async () => expect(await freezes()).toMatchObject([{ surface: 'popup', ending: 'recovered', durationMs: 12_000 }]));
  });

  it('only listens to its own pages', async () => {
    const page = pagePort('chrome-extension://photo-cleaner/engine.html');
    expect(page.port.disconnect).toHaveBeenCalledOnce();
    const stranger = pagePort('https://photos.google.com/');
    expect(stranger.port.disconnect).toHaveBeenCalledOnce();
  });
});
