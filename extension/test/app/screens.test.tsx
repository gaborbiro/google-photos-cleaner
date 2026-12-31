// @vitest-environment jsdom
//
// Each page as Chrome opens it (popup, review tab), drawn into a browser-like document with
// a pretend extension and the app's own stores (in memory, holding a made-up library): it draws,
// it shows the account's data, clicks and keys reach what they should, and nothing goes wrong on
// the way (no error is logged). What each action does is tested in the models' tests; these check
// that the buttons and keys are connected to it.

import { ALLOW_ACCESS_LABEL, NO_SITE_ACCESS_TEXT, NO_SITE_ACCESS_WAITING_TEXT } from '../../src/app/shared/siteAccess';
import { PHONE_TEXT } from '../../src/app/shared/phone';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { NO_ANALYSIS } from '../../src/app/ai/analysis';
import { IndexedDbUsageStore } from '../../src/app/shared/usageStore';
import { UsageSender } from '../../src/app/shared/usageSender';
import { eraseAllData } from '../../src/app/shared/erase';
import { IndexedDbAnalysisStore } from '../../src/app/ai/analysisStore';
import { modelKey } from '../../src/app/ai/model';
import { FACE_MODEL } from '../../src/app/ai/faces';
import { IndexedDbReviewStore } from '../../src/app/duplicates/reviewStore';
import { IndexedDbChoicesStore } from '../../src/app/categories/choices';
import { IndexedDbInventoryStore } from '../../src/app/scan/inventoryStore';
import { endJob, jobId, markAlive, NO_PROGRESS, reportProgress, startAnalysisJob, startScanJob } from '../../src/app/shared/job';
import type { AccountAnswer } from '../../src/app/shared/messages';
import { ALL_PROTECTED, IndexedDbPreferences } from '../../src/app/shared/preferences';
import { IndexedDbProblemLog } from '../../src/app/shared/problemLog';
import { IndexedDbJobStore } from '../../src/app/shared/store';
import type { PageOp } from '../../src/shared/protocol';
import { fakeAlbum, fakeDedupKey, fakeItem, FakeGoogle, FakePhotos, FakeWebsite, NOW, scan, mk, fakeDecisionItem } from './fakes';

/** Every root a page creates, so each test can take its page down again. */
const roots = vi.hoisted(() => [] as Root[]);
vi.mock('react-dom/client', async (original) => {
  const real = await original<typeof import('react-dom/client')>();
  return { ...real, createRoot: (...args: Parameters<typeof real.createRoot>) => { const root = real.createRoot(...args); roots.push(root); return root; } };
});

/**
 * The Categories tab's list: a small one for the two-number photos of [scannedAndAnalysed], each description a
 * direction (photos 0–2 near Receipts, 3 near Food, 4 and 5 near People), with its fingerprints shipped.
 */
/** How often the Categories tab read the shipped fingerprints: once per page, as it starts sorting. */
const shippedReads = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../src/app/categories/shipped', async () => {
  const { kindOf, PLAIN_AXIS_SETTINGS } = await import('../../src/app/search/clutterAxes');
  const at = (degrees: number) => Float32Array.from([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]);
  const parts = [
    ['receipts', 'Receipts', 'subject', 'clutter', 'a receipt', 0],
    ['food', 'Food', 'subject', 'neutral', 'a meal', 60],
    ['people', 'People', 'subject', 'keep', 'a selfie', 120],
    ['shops', 'Shops', 'setting', 'neutral', 'a supermarket aisle', 90],
    ['carparks', 'Car parks', 'setting', 'clutter', 'a car park', 270],
  ] as const;
  return {
    SHIPPED: {
      list: { categories: parts.map(([id, label, axis, verdict, description]) => ({ id, label, kind: kindOf(verdict), axis, verdict, descriptions: [description] })), exceptions: [] },
      settings: PLAIN_AXIS_SETTINGS.raw,
      fingerprints: async () => {
        shippedReads.count++;
        return new Map(parts.map(([, , , , description, degrees]) => [description, at(degrees)]));
      },
    },
  };
});

const SIGNED_IN: AccountAnswer = { account: { fingerprint: 'account-a', email: 'someone@example.com' }, problem: null, photosTabOpen: true };
const NO_TAB: AccountAnswer = { account: null, problem: 'No Google Photos tab is open.', photosTabOpen: false };
const NO_ACCESS: AccountAnswer = { account: null, problem: NO_SITE_ACCESS_TEXT, photosTabOpen: null, noSiteAccess: true };

/** The background's answer to which account is signed in: as it is, or one at a time, when each is asked. */
let account: AccountAnswer | { error: string } | (() => Promise<AccountAnswer>);
/** What the pages asked the background page, in order. */
let sent: { kind: string; [key: string]: unknown }[];
/** The background page's answer to erasing, or a function giving it (it may never come, or reject). */
let eraseAnswer: { ok?: true; error?: string } | (() => Promise<unknown>);
/** The heartbeat ports the pages opened to the service worker, with what each posted. */
let ports: { name: string; posted: unknown[]; disconnected: boolean }[];
/** The background's answer once Google Photos is open. */
let photosOpen: () => Promise<unknown>;
let runtimeListeners: Set<(message: unknown, sender: chrome.runtime.MessageSender) => void>;
/** What the pages asked of Chrome's permissions (access to photos.google.com), and whether the person allows it. */
let accessRequests: unknown[];
let accessAllowed: boolean;
/** The system the browser says it runs on. */
let system: string;
/** Google Photos' trash. */
let google: FakeGoogle;
/** Photo Cleaner's website, for the pause switch (site/status.json): the tabs read it while photos wait for the trash. */
let website: FakeWebsite;
let errors: MockInstance;

/** Chrome's side of the extension: the background page answers who is signed in, previews, and Google Photos' trash. */
function pretendExtension() {
  const usage = new UsageSender(new IndexedDbUsageStore(indexedDB), null);
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'photo-cleaner',
      sendMessage: async (request: { kind: string; op?: PageOp; account?: string; params?: Record<string, unknown>; answer?: 'yes' | 'no' }) => {
        sent.push(request);
        if (request.kind === 'app-usage-consent') {
          await usage.consent(request.answer!);
          return { ok: true };
        }
        if (request.kind === 'app-account') return typeof account === 'function' ? account() : account;
        if (request.kind === 'app-erase-all' || request.kind === 'app-erase-ai') return typeof eraseAnswer === 'function' ? eraseAnswer() : eraseAnswer;
        if (request.kind === 'app-open-photos') return photosOpen();
        if (request.kind === 'app-run-op' && request.op === 'fetchPreview') {
          // Previews come through a Google Photos tab signed in to the account, as the background page fetches them.
          if (typeof account !== 'function' && 'account' in account && account.account === null) return { ok: false, error: { kind: 'NO_PHOTOS_TAB', message: 'no Photos tab' } };
          return { ok: true, data: { contentType: 'image/jpeg', base64: 'AAAA' } };
        }
        if (request.kind === 'app-run-op' && (request.op === 'listTrashPage' || request.op === 'moveToTrash' || request.op === 'restoreFromTrash')) {
          return google.run(request.account!, request.op, request.params ?? {});
        }
        return undefined;
      },
      getURL: (path: string) => `chrome-extension://photo-cleaner/${path}`,
      getManifest: () => ({ version: '1.2.3' }),
      getPlatformInfo: async () => ({ os: system }),
      connect: ({ name }: { name: string }) => {
        const port = { name, posted: [] as unknown[], disconnected: false };
        ports.push(port);
        return { name, onDisconnect: { addListener: () => {} }, postMessage: (message: unknown) => port.posted.push(message), disconnect: () => { port.disconnected = true; } };
      },
      onMessage: {
        addListener: (listener: (message: unknown, sender: chrome.runtime.MessageSender) => void) => { runtimeListeners.add(listener); },
        removeListener: (listener: (message: unknown, sender: chrome.runtime.MessageSender) => void) => { runtimeListeners.delete(listener); },
      },
    },
    tabs: { getCurrent: async () => ({ id: 99 }) },
    permissions: {
      request: async (permissions: unknown) => {
        accessRequests.push(permissions);
        if (accessAllowed) account = SIGNED_IN;
        return accessAllowed;
      },
    },
  });
}

/** What jsdom lacks; sizes and visibility answer at once, as a laid-out page would. */
function pretendLayout() {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1000, height: 600 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    unobserve() {}
    disconnect() {}
  });
  Element.prototype.animate = () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView = () => {};
  // Each tab scrolls in a frame of its own (scrollFrames.tsx); jsdom has no element scrolling.
  Element.prototype.scrollTo = () => {};
  Element.prototype.scrollBy = () => {};
  // Newer Chrome returns a Promise here; an effect that passed it on to React blanked the review tab.
  window.scrollTo = (() => Promise.resolve()) as unknown as typeof window.scrollTo;
}

/** Account A: six photos scanned and analysed, and [notAnalysed] more only scanned. Photos 0–2 are a burst; photo 0 is a favourite. */
async function scannedAndAnalysed(factory: IDBFactory, notAnalysed = 0, firstTakenAtMs: number | null = null, favourite = true) {
  const source = new FakePhotos(Array.from({ length: 6 + notAnalysed }, (_, i) => ({ ...fakeItem(i, { isFavourite: favourite && i === 0 }), ...(firstTakenAtMs === null ? {} : { takenAtMs: firstTakenAtMs - i * 1_000 }) })));
  await scan(source, new IndexedDbInventoryStore(factory));
  const analysis = new IndexedDbAnalysisStore(factory);
  await analysis.saveSettings({ account: 'account-a', detail: 140, modelKey: modelKey(140), measuredPhotosPerSecond: 5, chosenAtMs: NOW });
  for (const [i, degrees] of [0, 2, 4, 60, 120, 180].entries()) {
    const vector = Float32Array.from([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]);
    const quality = { sharpness: 100 + i, brightness: 128, clippedDark: 0, clippedBright: 0, width: 256, height: 256 };
    await analysis.saveEmbedding({ modelKey: modelKey(140), mediaKey: mk(`lib-${i}`), account: 'account-a', vector, quality, createdAtMs: NOW });
    await analysis.saveFaces({ account: 'account-a', model: FACE_MODEL, mediaKey: mk(`lib-${i}`), faces: [] });
  }
  const jobs = new IndexedDbJobStore(factory);
  const scanned = reportProgress(startScanJob('account-a', NOW), { ...NO_PROGRESS, phase: null, libraryEntries: 6 }, NOW);
  await jobs.update(jobId('library-scan', 'account-a'), () => endJob(scanned, 'completed', null, NOW));
  const analysed = reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 6, analysed: 6, detail: 140 }, NOW);
  await jobs.update(jobId('analysis', 'account-a'), () => endJob(analysed, 'completed', null, NOW));
}

/** Opens a page as Chrome would: its HTML's root element, then its script. */
async function open(page: 'popup' | 'review', query = '') {
  window.history.replaceState(null, '', `/${page}.html${query}`);
  document.body.innerHTML = '<div id="root"></div>';
  await import(`../../src/app/${page}/main.tsx`);
  return document.getElementById('root')!;
}

const shows = (root: HTMLElement, ...texts: string[]) => vi.waitFor(() => { for (const t of texts) expect(root.textContent).toContain(t); }, { timeout: 3_000 });
/**
 * The open Clutter page: its bar's counts, exactly; how many photos are selected (the plain outline); and how many are
 * marked for the trash (the red frame), which the Trash button counts.
 */
const pageBarShows = (root: HTMLElement, counts: string, selected: number, marked = 0) => vi.waitFor(() => {
  const page = root.querySelector<HTMLElement>('.categories:not([hidden]) .category-page')!;
  expect(page.querySelector('.category-bar .selection')!.textContent).toBe(counts);
  expect(page.querySelectorAll('.category-tile.selected')).toHaveLength(selected);
  expect(page.querySelectorAll('.category-tile.trash')).toHaveLength(marked);
  expect(page.querySelector('.category-bar button.danger-outline')!.textContent).toBe(`D · Trash marked (${marked})`);
}, { timeout: 3_000 });

/** Clicks the button whose text starts with [label], once it is on screen. */
async function click(root: HTMLElement, label: string) {
  const button = await vi.waitFor(() => {
    const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(label));
    if (!found) throw new Error(`No button "${label}" in: ${root.textContent}`);
    return found;
  }, { timeout: 3_000 });
  button.click();
}

/** A key pressed and let go, as the keyboard sends it (to the page, or to [target] such as a text field). */
function press(key: string, target: EventTarget = window, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
  target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, ...init }));
}

const requests = (kind: string) => sent.filter((r) => r.kind === kind);

/** Open Google Photos was clicked: the background was asked for it, once. */
const photosOpened = () => vi.waitFor(() => expect(requests('app-open-photos')).toEqual([{ kind: 'app-open-photos' }]));

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(window, 'close').mockImplementation(() => {}); // the popup closes itself after opening the review tab
  vi.spyOn(document, 'hasFocus').mockReturnValue(true); // the person is at the browser (the tabs burst in only then)
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubGlobal('indexedDB', new IDBFactory()); // each test its own saved data
  account = SIGNED_IN;
  sent = [];
  ports = [];
  eraseAnswer = { ok: true };
  photosOpen = () => Promise.resolve(true);
  accessRequests = [];
  accessAllowed = true;
  system = 'win';
  runtimeListeners = new Set();
  google = new FakeGoogle();
  website = new FakeWebsite();
  vi.stubGlobal('fetch', website.fetch);
  pretendExtension();
  pretendLayout();
  localStorage.clear();
  shippedReads.count = 0;
  errors = vi.spyOn(console, 'error');
});

afterEach(() => {
  for (const root of roots.splice(0)) root.unmount();
  expect(errors.mock.calls).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the pages draw', () => {
  it('launch tracking: the popup is viewed, and the review tab is ready only once it actually renders', async () => {
    const { bindUsageEmitter } = await import('../../src/app/shared/usageClient');
    const events: import('../../src/app/shared/usage').UsageEvent[] = [];
    bindUsageEmitter((event) => { events.push(event); });
    const popup = await open('popup');
    await click(popup, 'Open in tab');
    await vi.waitFor(() => expect(events).toContainEqual({ name: 'surface_view', params: { surface: 'popup' } }));
    expect(events.some((event) => event.name === 'surface_ready')).toBe(false);
    for (const mounted of roots.splice(0)) mounted.unmount();
    await shows(await open('review', '?account=account-a'), 'Photo Cleaner');
    await vi.waitFor(() => expect(events).toContainEqual({ name: 'surface_ready', params: { surface: 'review' } }));
  });

  it('popup before any scan: two buttons, Scan library and Open in tab, and none of the steps; Scan library starts it and the steps show', async () => {
    const root = await open('popup');
    await shows(root, 'Scan library');
    expect(root.querySelector('.scan-card.first-run .first-run-button')?.textContent).toBe('Scan library');
    expect(root.querySelector('.launch button')?.textContent).toContain('Open in tab');
    expect(root.querySelectorAll('.scan-step')).toHaveLength(0);
    expect(root.textContent).not.toContain('Read your library');
    await click(root, 'Scan library');
    await shows(root, 'Read your library', 'Find duplicates and clutter');
    expect(root.querySelector('.first-run')).toBeNull();
    expect(root.querySelector('.launch button')?.textContent).toContain('Open in tab'); // still pinned below
  });

  it('the Clutter tab says it is the Clutter tab in usage, not the code\'s name for it', async () => {
    const { bindUsageEmitter } = await import('../../src/app/shared/usageClient');
    const events: import('../../src/app/shared/usage').UsageEvent[] = [];
    bindUsageEmitter((event) => { events.push(event); });
    await open('review', '?account=account-a#categories');
    await vi.waitFor(() => expect(events).toContainEqual({ name: 'surface_view', params: { surface: 'clutter' } }));
  });

  for (const page of ['popup', 'review'] as const) {
    it(`${page}: asks for usage consent once a scan has finished, remembers refusal and can be enabled or disabled`, async () => {
      account = NO_TAB;
      await scannedAndAnalysed(indexedDB);
      const root = await open(page);
      await shows(root, 'Help improve Photo Cleaner?', 'Reporting is not configured');
      await click(root, 'No thanks');
      if (page === 'review') {
        // The review tab only asks on Scan; once answered, the setting is in Settings.
        await vi.waitFor(() => expect(root.textContent).not.toContain('Help improve Photo Cleaner?'));
        expect(root.querySelector('.usage-card')).toBeNull();
        await click(root, 'Settings');
      }
      await shows(root, 'Send optional usage statistics');
      expect(root.textContent).not.toContain('Help improve Photo Cleaner?');
      expect((await new IndexedDbUsageStore(indexedDB).get()).answer).toBe('no');
      const toggle = root.querySelector<HTMLInputElement>('.usage-card input')!;
      toggle.click();
      await vi.waitFor(() => expect(toggle.checked).toBe(true));
      expect((await new IndexedDbUsageStore(indexedDB).get()).answer).toBe('yes');
      toggle.click();
      await vi.waitFor(() => expect(toggle.checked).toBe(false));
      expect((await new IndexedDbUsageStore(indexedDB).get()).clientId).toBeNull();
    });
  }

  it('before any scan, only the review tab’s Settings offers the usage choice', async () => {
    const popup = await open('popup');
    await shows(popup, 'Photo Cleaner');
    await vi.waitFor(() => expect(requests('app-account').length).toBeGreaterThan(0));
    expect(popup.querySelector('.usage-card')).toBeNull();
    for (const r of roots.splice(0)) r.unmount();
    vi.resetModules();
    const review = await open('review', '?account=account-a');
    await shows(review, 'Scan library');
    expect(review.querySelector('.usage-card')).toBeNull();
    await click(review, 'Settings');
    await shows(review, 'Help improve Photo Cleaner?');
  });

  it('Settings: a usage answer the background page doesn’t save is said, and Allow can be pressed again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtime = (globalThis as unknown as { chrome: { runtime: { sendMessage: (request: { kind: string }) => Promise<unknown> } } }).chrome.runtime;
    const answer = runtime.sendMessage;
    let refuse = true;
    runtime.sendMessage = async (request) => (request.kind === 'app-usage-consent' && refuse ? { error: 'not saved' } : answer(request));
    const review = await open('review', '?account=account-a');
    await click(review, 'Settings');
    await click(review, 'Allow usage statistics');
    await shows(review, 'The usage choice could not be saved. Try again.');
    expect((await new IndexedDbUsageStore(indexedDB).get()).answer).toBe('unknown');
    refuse = false;
    await click(review, 'Allow usage statistics');
    await shows(review, 'Send optional usage statistics');
    expect(review.textContent).not.toContain('could not be saved');
    expect((await new IndexedDbUsageStore(indexedDB).get()).answer).toBe('yes');
    expect(warn).toHaveBeenCalledWith('Photo Cleaner: the usage choice was not saved', { error: 'not saved' });
  });

  it('popup: allowing usage is saved; reopening remembers it; erase brings back the question after the next scan', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('popup');
    await click(root, 'Allow usage statistics');
    await shows(root, 'Send optional usage statistics');
    expect(root.querySelector<HTMLInputElement>('.usage-card input')!.checked).toBe(true);
    for (const mounted of roots.splice(0)) mounted.unmount();
    vi.resetModules();
    const reopened = await open('popup');
    await shows(reopened, 'Send optional usage statistics');
    expect(reopened.querySelector<HTMLInputElement>('.usage-card input')!.checked).toBe(true);
    for (const mounted of roots.splice(0)) mounted.unmount();
    await eraseAllData(indexedDB, { keys: async () => [] } as unknown as CacheStorage);
    await scannedAndAnalysed(indexedDB);
    vi.resetModules();
    await shows(await open('popup'), 'Help improve Photo Cleaner?');
  });

  it('popup: the account, its Scan and the buttons', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('popup');
    await shows(root, 'Photo Cleaner', 'someone@example.com', 'Review my photos', 'Scan complete');
    // The ways on come last (pinned to the popup's bottom by app.css), the usage question just above them, below the Scan.
    const main = root.querySelector('main.popup')!;
    expect(main.lastElementChild!.className).toBe('launch');
    const order = [...main.children].map((el) => el.className);
    expect(order.indexOf('card scan-card')).toBeLessThan(order.findIndex((name) => name.includes('usage-card')));
    // The scan is up to date: Check for new photos stays quiet.
    const check = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Check for new photos')!;
    expect(check.className).toBe('');
    // Erasing lives in the review tab; the popup stays short.
    expect(root.textContent).not.toContain('Erase Photo Cleaner');
  });

  it('popup without a Google Photos tab says so', async () => {
    account = NO_TAB;
    const root = await open('popup');
    await shows(root, 'Photo Cleaner works inside Google Photos', 'Open Google Photos');
  });

  for (const page of ['popup', 'review'] as const) {
    it(`${page} on a phone says Photo Cleaner needs a computer, offers no buttons and starts nothing`, async () => {
      system = 'android';
      account = NO_TAB;
      const root = await open(page);
      await shows(root, PHONE_TEXT);
      expect(root.querySelectorAll('button')).toHaveLength(0);
      expect(sent).toEqual([]);
      expect(ports).toEqual([]);
    });
  }

  it('popup without access to photos.google.com says so, and Allow access asks for it, then shows the account', async () => {
    account = NO_ACCESS;
    await scannedAndAnalysed(indexedDB);
    const root = await open('popup');
    await shows(root, NO_SITE_ACCESS_TEXT, ALLOW_ACCESS_LABEL);
    // Opening Google Photos would not help: Chrome would not let Photo Cleaner in.
    expect([...root.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Open Google Photos');
    await click(root, ALLOW_ACCESS_LABEL);
    await vi.waitFor(() => expect(accessRequests).toEqual([{ origins: ['https://photos.google.com/*'] }]));
    await shows(root, 'someone@example.com');
    expect(root.textContent).not.toContain(NO_SITE_ACCESS_TEXT);
  });

  it('popup: access refused in the browser’s dialog keeps offering it', async () => {
    account = NO_ACCESS;
    accessAllowed = false;
    const root = await open('popup');
    await click(root, ALLOW_ACCESS_LABEL);
    await vi.waitFor(() => expect(accessRequests).toHaveLength(1));
    await shows(root, NO_SITE_ACCESS_TEXT, ALLOW_ACCESS_LABEL);
  });

  it('review tab: Scan, then Duplicates with the burst, then Search with its photos as examples, then Settings', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a');
    const allProtected = 'Never trashed: favourites, photos in an album and archived photos.';
    await shows(root, 'Photo Cleaner', 'someone@example.com', 'Scan complete');
    // What is left out is said on Duplicates, Clutter and Search, not on the Scan tab (the user, 2026-12-27).
    expect(root.textContent).not.toContain(allProtected);
    expect(root.querySelector('h1')?.textContent).toBe('Photo Cleaner');
    // The Scan tab holds the scan only: the choices, diagnostics, erasing and the version are in Settings.
    expect(root.textContent).not.toContain('Never trash photos that are');
    expect(root.textContent).not.toContain('Checking for new photos');
    expect(root.textContent).not.toContain('Erase Photo Cleaner');
    expect(root.textContent).not.toContain('Something not working?');
    expect(root.querySelector('.version')).toBeNull();

    // One purple line, which slides between the tabs, not a border on each.
    expect(root.querySelectorAll('nav.tabs .tab-indicator')).toHaveLength(1);
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(root.querySelectorAll('.duplicates:not([hidden]) .tiles > *')).toHaveLength(3), { timeout: 3_000 });
    await shows(root, 'D · Trash marked');
    // Duplicates, Clutter and Search show the same padlocks for what is never trashed (one component), in the corner.
    expect(root.querySelector('.duplicates:not([hidden]) .protect-corner .protect-row')?.textContent).toContain('Photo protection:');
    expect([...root.querySelectorAll('.duplicates:not([hidden]) .protect-icon')].map((i) => i.getAttribute('aria-label'))).toEqual(['Favourites: protected', 'Archive: protected', 'Albums: protected']);
    // What a duplicate is waits behind a link under the group count, and opens under it.
    expect(root.textContent).not.toContain('Photos count as duplicates when');
    await click(root, 'How are duplicates found?');
    await shows(root, 'Photos count as duplicates when they are at least');
    await click(root, 'How are duplicates found?');
    expect(root.textContent).not.toContain('Photos count as duplicates when');

    await click(root, 'Search more like these');
    await vi.waitFor(() => expect(root.querySelectorAll('.search-results .search-tile').length).toBeGreaterThan(0), { timeout: 3_000 });
    await shows(root, 'More like:');
    expect(root.querySelector<HTMLInputElement>('.search:not([hidden]) #search-query')!.placeholder).toBe('What would you like to search for?');
    // Search shows what is never trashed as a padlock per kind, shut while the kind is protected, and what that means.
    expect(root.querySelector('.search:not([hidden]) .protect-reveal')?.textContent).toBe('Favourites, archived photos and photos in albums won’t be offered for trashing');
    expect(root.querySelector('.search:not([hidden]) .protect-row')?.textContent).toContain('Photo protection:');
    const locks = () => [...root.querySelectorAll('.search:not([hidden]) .protect-icon')].map((i) => `${i.getAttribute('aria-label')}`);
    expect(locks()).toEqual(['Favourites: protected', 'Archive: protected', 'Albums: protected']);
    // How clicks select is said on each photo, not at the top, as on a Clutter page.
    expect(root.textContent).not.toContain('Click to select');
    expect(root.querySelector<HTMLElement>('.search-results .search-tile-image')!.title).toBe('Click to select, Ctrl/Cmd-click to add or remove a photo, Shift-click to select a range');

    await click(root, 'Settings');
    await vi.waitFor(() => expect(root.querySelector('.settings-tab')?.hasAttribute('hidden')).toBe(false));
    const settings = root.querySelector<HTMLElement>('.settings-tab')!;
    await shows(settings, 'Never trash photos that are', 'Checking for new photos', 'Help improve Photo Cleaner?', 'Something not working?', 'Erase Photo Cleaner');
    const write = settings.querySelector<HTMLAnchorElement>('.feedback-card a[href^="mailto:"]')!;
    expect(write.textContent).toBe('nomadworkz@gmail.com');
    expect(write.getAttribute('href')).toBe('mailto:nomadworkz@gmail.com?subject=Photo%20Cleaner%20feedback%20(v1.2.3)');
    expect(settings.querySelector('.version')?.textContent).toBe('v1.2.3');
    expect(settings.lastElementChild?.classList.contains('version')).toBe(true); // at the foot, below Erase

    await click(root, 'Scan');
    await vi.waitFor(() => expect(root.querySelector('.settings-tab')?.hasAttribute('hidden')).toBe(true));
  });

  it('review tab: Duplicates says how many photos are not analysed yet', async () => {
    await scannedAndAnalysed(indexedDB, 2);
    const root = await open('review', '?account=account-a');
    await click(root, 'Duplicates');
    await shows(root, '2 photos are not analysed yet', 'D · Trash marked');
  });

  it('each page beats to the service worker while shown, the review tab as its open tab, and stops when taken down (freezes)', async () => {
    const popup = await open('popup');
    await shows(popup, 'Photo Cleaner');
    await vi.waitFor(() => expect(ports.map((p) => [p.name, p.posted[0]])).toEqual([['photo-cleaner-heartbeat', { kind: 'beat', surface: 'popup', visible: true }]]));
    for (const mounted of roots.splice(0)) mounted.unmount();
    expect(ports[0]!.disconnected).toBe(true);
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a');
    await shows(root, 'Scan complete');
    await vi.waitFor(() => expect(ports[1]?.posted[0]).toEqual({ kind: 'beat', surface: 'scan', visible: true }));
    await click(root, 'Search');
    // One port for the page, whichever tab shows; the next beat names the tab.
    await vi.waitFor(() => expect(ports[1]!.posted.at(-1)).toEqual({ kind: 'beat', surface: 'search', visible: true }), { timeout: 3_000 });
    expect(ports).toHaveLength(2);
  });

  it('review tab before any scan: the Scan button alone, no other tabs, no steps and no protection line; pressing it starts the scan and the tabs come', async () => {
    const root = await open('review', '?account=account-a');
    await shows(root, 'Scan library');
    const tabs = () => [...root.querySelectorAll('nav.tabs > button.tab')].map((b) => b.textContent?.replace(/\s+/g, ' ').trim());
    expect(tabs()).toEqual(['Scan (needed)', 'Settings']);
    expect(root.querySelector('nav.tabs .tab-control')).toBeNull();
    expect(root.querySelector('.scan-card.first-run .first-run-button')?.textContent).toBe('Scan library');
    expect(root.querySelectorAll('.scan-step')).toHaveLength(0);
    expect(root.textContent).not.toContain('Never trashed');
    await click(root, 'Scan library');
    await shows(root, 'Read your library', 'Find duplicates and clutter');
    // Nothing to look at yet: the work tabs stay away until there is something in them (shared/tabReveal.ts).
    // A running scan has a pause button on its tab in place of "(scanning)".
    expect(tabs()).toEqual(['Scan', 'Settings']);
    expect(root.querySelector('nav.tabs .tab-control')?.getAttribute('aria-label')).toBe('Pause scanning');
    root.querySelector<HTMLElement>('nav.tabs .tab-control')!.click();
    await vi.waitFor(() => expect(root.querySelector('nav.tabs .tab-control')?.getAttribute('aria-label')).toBe('Resume scanning'));
    root.querySelector<HTMLElement>('nav.tabs .tab-control')!.click();
    await vi.waitFor(() => expect(root.querySelector('nav.tabs .tab-control')?.getAttribute('aria-label')).toBe('Pause scanning'));
    await click(root, 'Settings');
    // 1,000 photos analysed: Search bursts in, with sparks, while the page is looked at, even on another tab than Scan (here Settings); Duplicates waits for a group, Clutter for a big category.
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('analysis', 'account-a'), () => reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 5_000, analysed: 1_000, newPhotos: 5_000, newAnalysed: 1_000 }, NOW));
    await vi.waitFor(() => expect(tabs()).toEqual(['Scan', 'Search', 'Settings']), { timeout: 3_000 });
    expect(root.querySelectorAll('nav.tabs button.reveal-burst')).toHaveLength(1);
    expect(root.querySelectorAll('nav.tabs button.reveal-burst .spark').length).toBeGreaterThan(0);
    // Search never wears a pulsing dot (the other tabs do until opened).
    expect(root.querySelectorAll('nav.tabs .new-dot')).toHaveLength(0);
    await click(root, 'Search');
  });

  it('after the data was erased the review tab says so, and offers erasing even with no account signed in', async () => {
    account = NO_TAB;
    const root = await open('review', '?erased=1');
    await shows(root, 'erased', 'No account yet');
    await click(root, 'Settings');
    await shows(root, 'Erase Photo Cleaner', 'Something not working?');
    expect(root.textContent).not.toContain('Never trash photos that are'); // no account, so no choices
    expect(root.textContent).not.toContain('Checking for new photos');
  });

  it('after the AI data was erased the review tab says what was kept and what to do next', async () => {
    const root = await open('review', '?erased=ai');
    await shows(root, 'The AI data has been erased from this computer.', "Your choices and Photo Cleaner's trash history were kept", 'Scan your library again');
    expect(root.textContent).not.toContain("Photo Cleaner's data has been erased");
  });
});

// --- clicks and keys ---

const dupTiles = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.duplicates:not([hidden]) .tiles > figure')];
const labels = (root: HTMLElement) => dupTiles(root).map((t) => t.querySelector('figcaption strong')!.textContent);
const focusedTile = (tiles: HTMLElement[]) => tiles.findIndex((t) => t.classList.contains('focused'));
const searchTiles = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.search:not([hidden]) .search-results .search-tile')];
const selectedCount = (root: HTMLElement) => searchTiles(root).filter((t) => t.classList.contains('selected')).length;
/** Search's results marked for the trash with Space: framed in red. */
const markedCount = (root: HTMLElement) => searchTiles(root).filter((t) => t.classList.contains('trash')).length;
const examples = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll('.search:not([hidden]) .examples')].find((e) => e.textContent?.startsWith(label))?.querySelectorAll('.example').length ?? 0;
const decisions = () => new IndexedDbReviewStore(indexedDB).activeDecisions('account-a');

/** The review tab on Duplicates, showing the burst: the favourite keeper, then photos 1 and 2 proposed. */
async function duplicatesShown(firstTakenAtMs: number | null = null) {
  await scannedAndAnalysed(indexedDB, 0, firstTakenAtMs);
  const root = await open('review', '?account=account-a');
  await click(root, 'Duplicates');
  await vi.waitFor(() => expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'TRASH', 'TRASH']), { timeout: 3_000 });
  return root;
}

async function searchShown() {
  const root = await duplicatesShown();
  await click(root, 'Search more like these');
  await vi.waitFor(() => expect(searchTiles(root).length).toBeGreaterThanOrEqual(3), { timeout: 3_000 });
  return root;
}

describe('clicks and keys reach what they should', () => {
  it('right-click leaves Chrome\'s menu alone and Stats for nerds shows the complete embedding', async () => {
    const root = await duplicatesShown();
    const image = dupTiles(root)[1]!.querySelector('img')!;
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    image.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(false);

    for (const listener of runtimeListeners) listener({ kind: 'app-show-embedding-stats', tabId: 100 }, { id: 'photo-cleaner' });
    expect(root.querySelector('#embedding-vector')).toBeNull();
    for (const listener of runtimeListeners) listener({ kind: 'app-show-embedding-stats', tabId: 99 }, { id: 'photo-cleaner' });
    await shows(root, 'Stats for nerds', 'Full embedding vector', 'Dimensions2');
    expect(root.querySelector<HTMLTextAreaElement>('#embedding-vector')!.value).toBe(JSON.stringify([
      Math.fround(Math.cos(2 * Math.PI / 180)),
      Math.fround(Math.sin(2 * Math.PI / 180)),
    ], null, 2));
    press('Escape');
    await vi.waitFor(() => expect(root.querySelector('#embedding-vector')).toBeNull());
  });

  it('Duplicates: arrows move the focus; Space and plain clicks toggle photos; Enter, arrows and Esc work the viewer', async () => {
    const root = await duplicatesShown();
    await vi.waitFor(() => expect(focusedTile(dupTiles(root))).toBe(0));
    await shows(root, '2 of 3 photos selected for the trash');
    expect([...root.querySelectorAll('.duplicates .buttons > button')].slice(0, 2).map((b) => b.textContent)).toEqual(['D · Trash marked', 'Space · Trash']);
    // Space is a checkbox of the outlined photos: empty on the first, a favourite that is always kept.
    const markBox = () => root.querySelector<HTMLElement>('.duplicates [role="checkbox"]')!;
    expect(markBox().getAttribute('aria-checked')).toBe('false');
    // "No photo of this moment will be kept" has a line of its own under the buttons, there while empty too, so the
    // buttons never move as it comes and goes (the user, 2026-12-07).
    expect(root.querySelector('.duplicates .pinned-bar > .bar-warning')!.textContent).toBe('');
    expect(root.querySelector('.duplicates .bar-row .tone-text-negative')).toBeNull();
    expect(root.querySelector('.duplicates-body.with-warning')).toBeNull();
    await shows(root, 'A · Select all photos');
    // How close each photo is to the keeper, once: in words, then the exact number small and grey (2° and 4° from the keeper).
    expect(dupTiles(root).map((t) => t.querySelector('.similarity')?.textContent ?? null))
      .toEqual([null, 'Practically identical 99.9% similar', 'Practically identical 99.8% similar']);
    expect(dupTiles(root)[1]!.querySelector('.similarity .similarity-percent')!.textContent).toBe('99.9% similar');
    expect(root.querySelector('.duplicates')!.textContent).not.toContain('similar to the keeper');

    press('ArrowRight');
    await vi.waitFor(() => expect(focusedTile(dupTiles(root))).toBe(1));
    expect(markBox().getAttribute('aria-checked')).toBe('true'); // the second, proposed for the trash: ticked
    press(' ');
    await vi.waitFor(() => expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'KEEP (your choice)', 'TRASH']));
    await shows(root, '1 of 3 photos selected for the trash');
    dupTiles(root)[2]!.querySelector<HTMLElement>('.tile-image')!.click();
    await vi.waitFor(() => expect(focusedTile(dupTiles(root))).toBe(2));
    expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'KEEP (your choice)', 'KEEP (your choice)']);
    dupTiles(root)[1]!.querySelector<HTMLElement>('.tile-image')!.click();
    await vi.waitFor(() => expect(focusedTile(dupTiles(root))).toBe(1));
    await vi.waitFor(() => expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'TRASH', 'KEEP (your choice)']));

    press('Enter');
    await shows(root, '2 of 3 · Proposed for the trash', 'Selected for the trash', 'Practically identical to the keeper');
    expect(root.querySelector('.viewer-info .similarity-percent')!.textContent).toBe('99.9% similar');
    press('ArrowRight');
    await shows(root, '3 of 3 · Proposed for the trash');
    await shows(root, 'Kept (not selected)');
    press(' ');
    await shows(root, 'Selected for the trash');
    const turn = () => root.querySelector<HTMLElement>('.viewer-photo img')!.style.transform;
    press('r');
    await vi.waitFor(() => expect(turn()).toBe('rotate(90deg)'));
    await shows(root, 'Turned for viewing only');
    await click(root, '↺ Rotate left');
    await vi.waitFor(() => expect(turn()).toBe('rotate(0deg)'));
    await click(root, 'R · Rotate right');
    await vi.waitFor(() => expect(turn()).toBe('rotate(90deg)'));
    press('Escape');
    await vi.waitFor(() => expect(root.querySelector('.viewer')).toBeNull());
    expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'TRASH', 'TRASH']);
    expect(await decisions()).toEqual([]); // looking and choosing decide nothing
  });

  it('Duplicates: D queues the selection and wakes the background page; Z can cancel it before it is sent', async () => {
    const root = await duplicatesShown();
    press('ArrowRight');
    press('ArrowRight');
    press(' '); // photo 2 kept: only photo 1 goes
    await shows(root, '1 of 3 photos selected for the trash');

    press('d');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(0));
    expect(await decisions()).toMatchObject([{ kind: 'APPROVED', items: [{ mediaKey: 'lib-1' }] }]);
    await vi.waitFor(() => expect(requests('app-wake-engine')).toHaveLength(1));
    expect(google.trash.size).toBe(0); // the review page no longer sends trash requests itself

    press('z');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3));
    expect(await decisions()).toEqual([]);
    expect(await new IndexedDbReviewStore(indexedDB).jobs('account-a', ['CANCELLED'])).toHaveLength(1);
    expect(requests('app-wake-engine')).toHaveLength(2);
  });

  it('Duplicates: finishing a month shows it is clean, with the months and the year; Enter goes on to the next', async () => {
    const root = await duplicatesShown(new Date(2026, 11, 10, 12).getTime());
    const shown = (selector: string) => root.querySelector<HTMLElement>(`.duplicates:not([hidden]) ${selector}`);
    expect(shown('.month-goal')!.textContent).toContain('1 to go');
    // The map of months: behind it no key decides; Esc, a click beside it and a month close it.
    await click(root, 'December 2026');
    await vi.waitFor(() => expect(shown('.month-map .map-month.current')?.getAttribute('aria-label')).toContain('1 group to go'));
    press('k');
    press('d');
    expect(await decisions()).toEqual([]);
    press('Escape');
    await vi.waitFor(() => expect(shown('.month-map')).toBeNull());
    await click(root, 'December 2026');
    shown('.month-map-away')!.click();
    await vi.waitFor(() => expect(shown('.month-map')).toBeNull());
    await click(root, 'December 2026');
    shown('.month-map .map-month.current')!.click();
    await vi.waitFor(() => expect(shown('.month-map')).toBeNull());
    expect(dupTiles(root)).toHaveLength(3);
    press('k');
    await vi.waitFor(() => expect(shown('.milestone')?.textContent).toContain('All your duplicates are reviewed!'));
    await click(root, 'All months');
    await vi.waitFor(() => expect(shown('.month-map .map-month.reviewed')?.textContent).toBe('✓'));
    expect(shown('.month-map button')).toBeNull(); // nothing to go to
    press('Escape');
    await vi.waitFor(() => expect(shown('.month-map')).toBeNull());
    expect(shown('.month-track')).toBeNull();
    press('Enter'); // nothing is left to go on to
    expect(shown('.milestone')).not.toBeNull();
    press('z');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3));
    expect(shown('.milestone')).toBeNull();
  });

  it('Duplicates: the clock lists what was trashed by month; behind it no key decides; Restore asks, then brings the group back', async () => {
    const root = await duplicatesShown(new Date(2026, 11, 10, 12).getTime());
    const shown = (selector: string) => root.querySelector<HTMLElement>(`.duplicates:not([hidden]) ${selector}`);
    expect(shown('.history-button')).toBeNull(); // nothing trashed yet
    press('d');
    const clock = await vi.waitFor(() => { const b = shown('.trash-history .history-button'); expect(b).not.toBeNull(); return b!; });
    clock.click();
    await vi.waitFor(() => expect(shown('.history-line.month')?.textContent).toMatch(/^December2 photos · restore until .*Restore$/));
    press('z');
    press('Escape');
    await vi.waitFor(() => expect(shown('.history-panel')).toBeNull());
    expect(await decisions()).toHaveLength(1); // Z did nothing behind the list
    clock.click();
    await vi.waitFor(() => expect(shown('.history-panel')).not.toBeNull());
    shown('.history-panel [aria-label="Restore: December"]')!.click();
    await shows(root, 'Restore 2 photos from December 2026? Their group comes back to review.');
    await click(shown('.history-panel')!, 'Cancel');
    await click(shown('.history-panel')!, '▾ 2026');
    await vi.waitFor(() => expect(shown('.history-line.month')).toBeNull());
    await click(shown('.history-panel')!, 'Restore year');
    await click(shown('.history-panel')!, 'Restore 2 photos');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3));
    expect(await decisions()).toEqual([]);
    expect(shown('.trash-history')).toBeNull();
  });

  it('Duplicates: with nothing to choose among, there is no month button', async () => {
    const root = await duplicatesShown(); // photos without a date
    await click(root, 'Photos without a date');
    await shows(root, 'No date');
    press('Escape');
    await vi.waitFor(() => expect(root.querySelector('.month-map')).toBeNull());
    press('k');
    await vi.waitFor(() => expect(root.querySelector('.milestone')).not.toBeNull());
    expect(root.querySelector('.month-picker')).toBeNull();
  });

  it('Duplicates: with every photo marked, the warning shows and the photos make room for it', async () => {
    await scannedAndAnalysed(indexedDB, 0, null, false); // no favourite, which would always be kept
    const root = await open('review', '?account=account-a');
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3), { timeout: 3_000 });
    expect(root.querySelector('.duplicates-body.with-warning')).toBeNull();
    press(' '); // the keeper, outlined first, for the trash too
    await vi.waitFor(() => expect(root.querySelector('.duplicates-body.with-warning .bar-warning')?.textContent).toBe('No photo of this moment will be kept.'));
  });

  it('Duplicates: K and the K · Keep these button keep the group, the S · Skip for now button skips, the Z · Undo button undoes; F does nothing', async () => {
    const root = await duplicatesShown();
    press('f'); // was Keep all, until Keep became K in every tab (the user, 2026-12-08)
    press('k');
    await vi.waitFor(async () => expect(await decisions()).toMatchObject([{ kind: 'KEPT' }]));
    await click(root, 'Z · Undo');
    await vi.waitFor(async () => expect(await decisions()).toEqual([]));
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3));
    await click(root, 'K · Keep these');
    await vi.waitFor(async () => expect(await decisions()).toMatchObject([{ kind: 'KEPT' }]));
    await click(root, 'Z · Undo');
    await vi.waitFor(async () => expect(await decisions()).toEqual([]));
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3));
    await click(root, 'S · Skip for now');
    await vi.waitFor(async () => expect(await decisions()).toMatchObject([{ kind: 'DEFERRED' }]));
  });

  it('Duplicates: a photo kept in another tab is labelled, says why when clicked, and Stop keeping lets it be selected for the trash', async () => {
    await scannedAndAnalysed(indexedDB);
    await new IndexedDbChoicesStore(indexedDB).record('account-a', [{ mediaKey: mk('lib-1'), kind: 'keep', atMs: NOW, context: { tab: 'clutter', place: 'receipts', list: 'v1', where: 'review' } }]);
    const root = await open('review', '?account=account-a');
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(labels(root)).toEqual(['KEEP · kept by you', 'TRASH', 'KEEP · protected (favourite)']), { timeout: 3_000 }); // the sharper of the two protected photos is the keeper
    dupTiles(root)[0]!.querySelector<HTMLElement>('.tile-image')!.click();
    await shows(root, 'You kept this photo, so it is never trashed.');
    await click(root, 'Stop keeping');
    // Free to be selected now, not selected for the trash by itself.
    await vi.waitFor(() => expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'KEEP (your choice)', 'TRASH']), { timeout: 3_000 });
    expect(root.textContent).not.toContain('You kept this photo');
    expect((await new IndexedDbChoicesStore(indexedDB).all('account-a')).map((c) => c.kind)).toEqual(['keep', 'unkeep']);
  });

  it('Search: click and Shift-click select; D asks, Esc cancels, Enter queues; typing in the field is left alone', async () => {
    const root = await duplicatesShown();
    await click(root, 'Search more like these');
    await vi.waitFor(() => expect(searchTiles(root).length).toBeGreaterThanOrEqual(3), { timeout: 3_000 });
    expect(examples(root, 'More like:')).toBe(3);
    // Space's checkbox, as in Clutter: not shown while nothing is selected, but it keeps its place.
    const markBox = () => root.querySelector<HTMLElement>('.search:not([hidden]) [role="checkbox"]')!;
    expect(markBox().className).toBe('mark-box away');

    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    searchTiles(root)[2]!.querySelector<HTMLElement>('.search-tile-image')!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(3));
    expect(markBox().getAttribute('aria-checked')).toBe('false');
    press('ArrowRight'); // the arrows move a single selection
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    press('a');
    await vi.waitFor(() => expect(selectedCount(root)).toBe(searchTiles(root).length));
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    searchTiles(root)[2]!.querySelector<HTMLElement>('.search-tile-image')!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(3));
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    window.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(true); // Space never scrolls the page: it marks the selected photos for the trash
    await vi.waitFor(() => expect(markedCount(root)).toBe(3));
    expect(selectedCount(root)).toBe(3);
    await shows(root, 'D · Trash marked (3)');
    expect(markBox().getAttribute('aria-checked')).toBe('true');
    markBox().click(); // as Space: all are marked, so it unmarks them
    await vi.waitFor(() => expect(markedCount(root)).toBe(0));
    expect(markBox().getAttribute('aria-checked')).toBe('false');
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    press(' ');
    await vi.waitFor(() => expect(markedCount(root)).toBe(1));
    searchTiles(root)[2]!.querySelector<HTMLElement>('.search-tile-image')!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(3));
    expect(markBox().getAttribute('aria-checked')).toBe('mixed'); // half ticked: one of the three is marked
    markBox().click(); // as Space: marks the rest
    await vi.waitFor(() => expect(markedCount(root)).toBe(3));
    expect(markBox().getAttribute('aria-checked')).toBe('true');

    press('d', root.querySelector('input[type="search"]')!);
    // A later change drawn on screen means the key press above was handled by then.
    searchTiles(root)[2]!.querySelector<HTMLElement>('.search-tile-image')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(2));
    expect(searchTiles(root)[2]!.className).toBe('search-tile trash'); // unselected by Ctrl-click, and still marked: a click never unmarks
    expect(root.textContent).not.toContain('to the trash?');
    searchTiles(root)[2]!.querySelector<HTMLElement>('.search-tile-image')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(3));

    press('d');
    await shows(root, 'Move 3 photos to the trash?');
    press('Escape');
    await vi.waitFor(() => expect(root.textContent).not.toContain('to the trash?'));
    expect(await decisions()).toEqual([]);

    press('d');
    await shows(root, 'Move 3 photos to the trash?');
    // The page then scrolls to the photo after the trashed ones, now first, not to whichever took the outlined one's place.
    const nextLink = searchTiles(root)[3]!.querySelector('a')!.href;
    // The grid draws only the rows near the screen and scrolls its frame itself. jsdom lays nothing out: here the
    // frame is scrolled 5,000 px down, so the grid's top is that far above the frame's.
    const frame = searchTiles(root)[3]!.closest<HTMLElement>('.scroll-frame')!;
    const grid = frame.querySelector<HTMLElement>('.search-results .virtual-grid')!;
    Object.defineProperty(frame, 'scrollTop', { configurable: true, get: () => 5_000, set: () => {} });
    grid.getBoundingClientRect = () => ({ top: -5_000 } as DOMRect);
    const scrolledTo: number[] = [];
    frame.scrollTo = ((options: ScrollToOptions) => void scrolledTo.push(options.top!)) as typeof frame.scrollTo;
    press('Enter');
    await vi.waitFor(async () => expect(await decisions()).toMatchObject([{ kind: 'APPROVED', groupId: expect.stringMatching(/^sweep:/) }]));
    expect((await decisions())[0]!.items).toHaveLength(3);
    await shows(root, 'already in the trash queue hidden');
    await vi.waitFor(() => expect(scrolledTo.at(-1)).toBe(0)); // up to the first row, where that photo is now
    // Scrolled there: the first row is drawn, and its first photo is the one after the trashed ones.
    delete (frame as { scrollTop?: number }).scrollTop;
    delete (grid as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    frame.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(searchTiles(root)[0]?.querySelector('a')!.href).toBe(nextLink));

    // Back on Duplicates, the burst's photos are in the trash queue: its group is gone.
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(0), { timeout: 3_000 });
  });

  it('Search: the bar steps aside as the wheel scrolls down, and comes back on any scroll up and on a key, D included', async () => {
    const root = await searchShown();
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    press(' ');
    await vi.waitFor(() => expect(markedCount(root)).toBe(1));
    // A frame that scrolls (jsdom lays nothing out: the bar counts as stuck at the frame's top), and screen frames run by hand.
    const frame = root.querySelector<HTMLElement>('.search.scroll-frame:not([hidden])')!;
    let top = 0;
    Object.defineProperty(frame, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    Object.defineProperty(frame, 'scrollHeight', { configurable: true, value: 10_000 });
    Object.defineProperty(frame, 'clientHeight', { configurable: true, value: 800 });
    const scrollTo = (to: number) => { top = to; frame.dispatchEvent(new Event('scroll')); };
    frame.scrollBy = ((options: ScrollToOptions) => scrollTo(top + (options.top ?? 0))) as typeof frame.scrollBy;
    const ticks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (tick: FrameRequestCallback) => ticks.push(tick));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    // A frame runs every callback asked for before it, as the browser's does (the grid asks for one on each scroll too).
    const glide = (frames = 1_000) => { for (let i = 0; i < frames && ticks.length > 0; i++) for (const tick of ticks.splice(0)) tick(0); };
    const wheel = (deltaY: number) => searchTiles(root)[1]!.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
    const away = () => frame.hasAttribute('data-bar-away');

    wheel(400);
    glide();
    expect(top).toBe(400);
    expect(away()).toBe(true);
    // Up by the wheel: at once, not only back at the top.
    wheel(-40);
    glide(1);
    expect(top).toBeGreaterThan(0);
    expect(away()).toBe(false);
    glide();
    // Up by anything else (the scrollbar; Chrome's own scrolling when the wheel's photo has left the page).
    wheel(400);
    glide();
    expect(away()).toBe(true);
    scrollTo(top - 10);
    expect(away()).toBe(false);
    // Down by anything but the wheel leaves it.
    scrollTo(top + 300);
    expect(away()).toBe(false);

    // D while the wheel's turn still glides down: the bar comes back with its question and stays.
    wheel(4_000);
    glide(1);
    expect(away()).toBe(true);
    press('d');
    expect(away()).toBe(false);
    glide();
    expect(away()).toBe(false);
    await vi.waitFor(() => expect(root.querySelector('.search:not([hidden]) .pinned-bar .confirm')).not.toBeNull());
    // The next turn of the wheel down steps it aside again.
    press('Escape');
    await vi.waitFor(() => expect(root.querySelector('.search:not([hidden]) .pinned-bar .confirm')).toBeNull());
    wheel(400);
    glide();
    expect(away()).toBe(true);
  });

  it('Search: M keeps the selected photos selected as they become examples', async () => {
    const root = await duplicatesShown();
    await click(root, 'Search more like these');
    await vi.waitFor(() => expect(searchTiles(root).length).toBeGreaterThanOrEqual(3), { timeout: 3_000 });
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    const before = root.querySelectorAll('.search .examples').length;
    press('m');
    await shows(root, 'D · Trash marked (0)');
    expect(root.querySelectorAll('.search .examples').length).toBe(before);
    expect(selectedCount(root)).toBe(1);
  });

  it('Duplicates: Ctrl/Cmd-click and Shift-click outline several photos as in Search, and Space marks them together', async () => {
    const root = await duplicatesShown();
    const image = (index: number) => dupTiles(root)[index]!.querySelector<HTMLElement>('.tile-image')!;
    const outlined = () => dupTiles(root).map((t) => t.classList.contains('focused'));
    image(1).click();
    image(2).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    await vi.waitFor(() => expect(outlined()).toEqual([false, true, true]));
    image(1).dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
    await vi.waitFor(() => expect(outlined()).toEqual([false, false, true]));
    image(0).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); // from the photo last clicked
    await vi.waitFor(() => expect(outlined()).toEqual([true, true, false]));
    image(2).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true, ctrlKey: true }));
    await vi.waitFor(() => expect(outlined()).toEqual([true, true, true]));
    expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'KEEP (your choice)', 'TRASH']); // only the plain click changed a mark
    press(' ');
    await vi.waitFor(() => expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'TRASH', 'TRASH']));
    expect(await decisions()).toEqual([]);
  });

  it('Duplicates and Search: clicking blank tab space clears outlines; Shift+Arrow selects ranges', async () => {
    const root = await duplicatesShown();
    root.querySelector<HTMLElement>('.duplicates-body')!.click();
    await vi.waitFor(() => expect(dupTiles(root).every((t) => !t.classList.contains('focused'))).toBe(true));
    press('ArrowRight', window, { shiftKey: true });
    await vi.waitFor(() => expect(dupTiles(root).map((t) => t.classList.contains('focused'))).toEqual([true, true, false]));

    await click(root, 'Search more like these');
    await vi.waitFor(() => expect(searchTiles(root).length).toBeGreaterThanOrEqual(3));
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    root.querySelector<HTMLElement>('.search-body')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(0));
    press('ArrowRight', window, { shiftKey: true });
    await vi.waitFor(() => expect(searchTiles(root).slice(0, 2).every((t) => t.classList.contains('selected'))).toBe(true));
    expect(selectedCount(root)).toBe(2);
  });

  it('Search: clicks select one, Ctrl/Cmd-click toggles individuals, and Shift-click selects a range without trash decisions', async () => {
    const root = await searchShown();
    const image = (index: number) => searchTiles(root)[index]!.querySelector<HTMLElement>('.search-tile-image')!;
    image(0).click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    image(0).click();
    image(1).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(2));
    image(0).dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    expect(searchTiles(root)[1]!.classList.contains('selected')).toBe(true);
    image(2).click();
    await vi.waitFor(() => expect(searchTiles(root)[2]!.classList.contains('selected')).toBe(true));
    expect(selectedCount(root)).toBe(1);
    image(0).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(3));
    expect(root.querySelector('.search [role="alertdialog"]')).toBeNull();
    expect(await decisions()).toEqual([]);
  });

  it('Search: the Hide button and H confirm multiple selections; Cancel keeps them, Enter hides them without trashing', async () => {
    const root = await searchShown();
    const before = searchTiles(root).length;
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    searchTiles(root)[1]!.querySelector<HTMLElement>('.search-tile-image')!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await vi.waitFor(() => expect(selectedCount(root)).toBe(2));
    press('h', root.querySelector('input[type="search"]')!);
    press('Delete');
    await click(root, 'Oldest');
    await vi.waitFor(() => expect(root.querySelector('.search-body button[aria-pressed="true"]')!.textContent).toBe('Oldest'));
    expect(root.querySelector('.search [role="alertdialog"]')).toBeNull();
    expect(searchTiles(root)).toHaveLength(before);
    await click(root, 'H · Hide from results');
    await shows(root, 'Hide 2 selected photos from these results?', 'Nothing will be trashed.');
    expect(root.querySelector('.search [role="alertdialog"]')!.getAttribute('aria-label')).toBe('Hide from results?');
    expect(searchTiles(root)).toHaveLength(before);
    await click(root, 'Esc · Cancel');
    await vi.waitFor(() => expect(root.querySelector('.search [role="alertdialog"]')).toBeNull());
    press('H');
    await shows(root, 'Hide 2 selected photos from these results?');
    press('Enter');
    await vi.waitFor(() => expect(searchTiles(root)).toHaveLength(before - 2));
    expect(selectedCount(root)).toBe(0);
    expect(root.querySelector('.search [role="alertdialog"]')).toBeNull();
    expect(await decisions()).toEqual([]);
    expect(google.trash.size).toBe(0);
  });

  it('Search: the × hides just its result immediately, keeping other selections; H hides a single selection immediately', async () => {
    const root = await searchShown();
    const before = searchTiles(root).length;
    const selected = searchTiles(root)[0]!;
    selected.querySelector<HTMLElement>('.search-tile-image')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    let scrollY = 600;
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {
      scrollY = 0;
    });
    searchTiles(root)[1]!.querySelector<HTMLButtonElement>('[aria-label="Hide this result"]')!.click();
    await vi.waitFor(() => expect(searchTiles(root)).toHaveLength(before - 1));
    expect(window.scrollY).toBe(600);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(selected.classList.contains('selected')).toBe(true);
    expect(selectedCount(root)).toBe(1);
    expect(root.querySelector('.search [role="alertdialog"]')).toBeNull();
    expect(root.querySelector('.viewer')).toBeNull();
    press('h');
    await vi.waitFor(() => expect(searchTiles(root)).toHaveLength(before - 2));
    expect(selectedCount(root)).toBe(0);
    expect(root.querySelector('.search [role="alertdialog"]')).toBeNull();
    expect(await decisions()).toEqual([]);
    expect(google.trash.size).toBe(0);
  });

  it('Search: H works in the viewer, and hiding all results asks first and closes it safely', async () => {
    const root = await searchShown();
    const before = searchTiles(root).length;
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    await vi.waitFor(() => expect(selectedCount(root)).toBe(1));
    press('Enter');
    await shows(root, 'Toggle trash');
    expect(root.querySelector('.viewer-info strong')!.textContent).toBe('Not marked for the trash');
    press('h');
    await vi.waitFor(() => expect(searchTiles(root)).toHaveLength(before - 1));
    expect(root.querySelector('.viewer')).not.toBeNull();
    press('Escape');
    await vi.waitFor(() => expect(root.querySelector('.viewer')).toBeNull());
    await click(root.querySelector<HTMLElement>('.search')!, 'A · Select all');
    await vi.waitFor(() => expect(selectedCount(root)).toBe(before - 1));
    press('Enter');
    await vi.waitFor(() => expect(root.querySelector('.viewer')).not.toBeNull());
    press('h');
    await vi.waitFor(() => expect(root.querySelector('.viewer')).toBeNull());
    await shows(root, `Hide ${before - 1} selected photos from these results?`);
    press('Escape');
    await vi.waitFor(() => expect(root.querySelector('.search [role="alertdialog"]')).toBeNull());
    press('h');
    await shows(root, `Hide ${before - 1} selected photos from these results?`);
    await click(root, 'Enter · Hide from results');
    await vi.waitFor(() => expect(searchTiles(root)).toHaveLength(0));
    expect(root.querySelector('.viewer')).toBeNull();
    expect(await decisions()).toEqual([]);
    expect(google.trash.size).toBe(0);
  });

  it('Duplicates and Search: the − and + buttons and the - and + keys change the photo size, each tab its own', async () => {
    const root = await duplicatesShown();
    const size = (tab: string) => root.querySelector<HTMLElement>(`.${tab}`)!.style.getPropertyValue('--tile-px');
    const sizeButton = (tab: string, label: string) => root.querySelector<HTMLButtonElement>(`.${tab}:not([hidden]) [aria-label="${label}"]`)!;
    expect(size('duplicates')).toBe('300px');
    sizeButton('duplicates', 'Larger photos').click();
    await vi.waitFor(() => expect(size('duplicates')).toBe('400px'));
    press('+');
    await vi.waitFor(() => expect(size('duplicates')).toBe('520px'));
    press('-');
    press('-');
    press('-');
    await vi.waitFor(() => expect(size('duplicates')).toBe('200px'));
    expect(sizeButton('duplicates', 'Smaller photos').disabled).toBe(true);

    await click(root, 'Search more like these');
    await vi.waitFor(() => expect(searchTiles(root).length).toBeGreaterThanOrEqual(3), { timeout: 3_000 });
    expect(size('search')).toBe('160px');
    press('=');
    await vi.waitFor(() => expect(size('search')).toBe('220px'));
    sizeButton('search', 'Smaller photos').click();
    await vi.waitFor(() => expect(size('search')).toBe('160px'));
    expect(size('duplicates')).toBe('200px');
  });

  it('Search: L adds a less-like example, its × removes it, Start over clears everything', async () => {
    const root = await duplicatesShown();
    await click(root, 'Search more like these');
    await vi.waitFor(() => expect(searchTiles(root).length).toBeGreaterThanOrEqual(3), { timeout: 3_000 });
    searchTiles(root).at(-1)!.querySelector<HTMLElement>('.search-tile-image')!.click();
    press('l');
    await vi.waitFor(() => expect(examples(root, 'Less like:')).toBe(1));

    const lessRow = [...root.querySelectorAll('.search:not([hidden]) .examples')].find((e) => e.textContent?.startsWith('Less like:'))!;
    lessRow.querySelector<HTMLElement>('.remove')!.click();
    await vi.waitFor(() => expect(examples(root, 'Less like:')).toBe(0));
    expect(examples(root, 'More like:')).toBe(3);

    await click(root, 'Start over');
    await vi.waitFor(() => expect(searchTiles(root)).toHaveLength(0));
    expect(examples(root, 'More like:')).toBe(0);
    // The cursor is in the search field, ready for the next description.
    expect(document.activeElement).toBe(root.querySelector('.search:not([hidden]) #search-query'));
  });

  it("Search: D asks first, saying the photos go to Google Photos' trash", async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a');
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3), { timeout: 3_000 });
    await click(root, 'Search more like these');
    await vi.waitFor(() => expect(searchTiles(root).length).toBeGreaterThan(0), { timeout: 3_000 });
    searchTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    press(' ');
    press('d');
    await shows(root, "They go to Google Photos' trash, where they stay for 30 days.");
  }, 15_000);

  it('Search: opening the tab with nothing typed puts the cursor in the search field; coming back after typing leaves it alone', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a');
    await shows(root, 'Eligible5');
    await click(root, 'Search');
    const field = await vi.waitFor(() => {
      const input = root.querySelector<HTMLInputElement>('.search:not([hidden]) #search-query');
      expect(input).not.toBeNull();
      return input!;
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    // Typed text: leaving the tab and coming back does not grab the cursor again.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'receipts');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.blur();
    await click(root, 'Scan');
    await click(root, 'Search');
    await vi.waitFor(() => expect(root.querySelector('.search:not([hidden])')).not.toBeNull());
    expect(document.activeElement).not.toBe(field);
  });

  it('Settings: the protection checkboxes are saved and change the Scan counts and the line on each tab; Change opens them; the Scan button starts a scan', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a');
    await shows(root, 'Eligible5');
    await click(root, 'Search'); // it is drawn once opened: it says what is protected
    await click(root, 'Settings');
    const favourites = await vi.waitFor(() => {
      const box = root.querySelector<HTMLButtonElement>('.settings-tab:not([hidden]) .protection-card button.protect-kind');
      expect(box).not.toBeNull();
      return box!;
    });
    expect(favourites.textContent).toBe('Favourites');
    expect(favourites.getAttribute('aria-pressed')).toBe('true');
    // In Settings what the padlocks mean is always showing, under the title.
    expect(root.querySelector('.settings-tab .protection-card .protect-reveal.always .protect-text')?.textContent).toBe('Favourites, archived photos and photos in albums won’t be offered for trashing');

    favourites.click();
    await shows(root, 'Eligible6');
    // Search's padlocks follow: favourites open, and what that means is said.
    await vi.waitFor(() => expect(root.querySelector('.search .protect-text')?.textContent).toBe('Archived photos and photos in albums won’t be offered for trashing'));
    expect(await new IndexedDbPreferences(indexedDB).protection('account-a')).toEqual({ favourites: false, albums: true, archived: true });
    favourites.click();
    await shows(root, 'Eligible5');

    // Clicking a kind's padlock and name on Search sets the same choices, that kind only.
    await click(root, 'Search');
    const kind = (name: string) => [...root.querySelectorAll<HTMLButtonElement>('.search:not([hidden]) button.protect-kind')].find((b) => b.textContent === name)!;
    const states = () => [...root.querySelectorAll('.search .protect-icon')].map((i) => i.getAttribute('aria-label'));
    kind('Albums').click();
    await vi.waitFor(() => expect(states()).toEqual(['Favourites: protected', 'Archive: protected', 'Albums: not protected']));
    expect(await new IndexedDbPreferences(indexedDB).protection('account-a')).toEqual({ favourites: true, albums: false, archived: true });
    kind('Favourites').click();
    await vi.waitFor(() => expect(states()).toEqual(['Favourites: not protected', 'Archive: protected', 'Albums: not protected']));
    kind('Archive').click();
    await vi.waitFor(() => expect(states()).toEqual(['Favourites: not protected', 'Archive: not protected', 'Albums: not protected']));
    expect(root.querySelector('.search .protect-text')?.textContent).toBe('All photos can be suggested for trashing');
    expect(await new IndexedDbPreferences(indexedDB).protection('account-a')).toEqual({ favourites: false, albums: false, archived: false });

    await click(root, 'Scan');
    await click(root, 'Check for new photos');
    await vi.waitFor(() => expect(requests('app-wake-engine')).toHaveLength(1));
    expect((await new IndexedDbJobStore(indexedDB).get(jobId('library-scan', 'account-a')))!.status).toBe('running');
  });

  it('Settings: how many new photos the check on opening analyses by itself is saved on Enter or leaving the field; anything else puts it back (2026-12-10)', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a#settings');
    await shows(root, 'Checking for new photos', 'Analyse the new photos by itself when there are at most');
    const field = await vi.waitFor(() => {
      const input = root.querySelector<HTMLInputElement>('.settings-tab:not([hidden]) .auto-check-card input');
      expect(input).not.toBeNull();
      return input!;
    });
    expect(field.value).toBe('300');
    const type = (text: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const preferences = new IndexedDbPreferences(indexedDB);

    field.focus();
    type('1,500');
    press('Enter', field);
    await vi.waitFor(async () => expect(await preferences.autoAnalysisLimit('account-a')).toBe(1_500));
    await vi.waitFor(() => expect(field.value).toBe('1500'));

    field.focus();
    type('lots');
    field.blur();
    await vi.waitFor(() => expect(field.value).toBe('1500'));
    expect(await preferences.autoAnalysisLimit('account-a')).toBe(1_500);

    field.focus();
    type('0');
    field.blur();
    await vi.waitFor(async () => expect(await preferences.autoAnalysisLimit('account-a')).toBe(0));
  });

  it('the review tab comes back on the tab it was left on', async () => {
    await duplicatesShown();
    for (const root of roots.splice(0)) root.unmount();
    vi.resetModules();
    const again = await open('review', '?account=account-a');
    await vi.waitFor(() => expect(labels(again)).toHaveLength(3), { timeout: 3_000 });
  });

  it('popup: its one button asks for the review tab on the tab last open there', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('popup');
    await shows(root, 'Review my photos');
    expect([...root.querySelectorAll('.launch button')].map((b) => b.textContent)).toEqual(['Review my photos ↗']);
    await click(root, 'Review my photos');
    expect(requests('app-open-review')).toEqual([{ kind: 'app-open-review', account: 'account-a', tab: null }]);
    // Firefox leaves the popup open after the tab opens; Chrome closes it itself: so it closes itself, once the request is sent.
    await vi.waitFor(() => expect(window.close).toHaveBeenCalledTimes(1));
  });

  it('popup: with groups waiting its button opens the review tab on Duplicates, without saying how many', async () => {
    await scannedAndAnalysed(indexedDB);
    await new IndexedDbReviewStore(indexedDB).saveSummary({ account: 'account-a', groupsToReview: 1_731, atMs: NOW + 1, protection: ALL_PROTECTED });
    const root = await open('popup');
    // The saved count is read after the page draws: until then the button opens the tab last open.
    await vi.waitFor(async () => {
      await click(root, 'Review my photos');
      expect(requests('app-open-review').at(-1)).toEqual({ kind: 'app-open-review', account: 'account-a', tab: 'duplicates' });
    });
    expect(root.textContent).not.toContain('1,731');
  });

  it('review tab: opens on the tab asked for, and switches when asked again while open', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a#duplicates');
    await vi.waitFor(() => expect(labels(root)).toHaveLength(3), { timeout: 3_000 });
    expect(location.hash).toBe(''); // taken out, so asking again works
    expect(location.search).toBe('?account=account-a');

    location.hash = 'scan';
    await vi.waitFor(() => expect(root.querySelector('.scan-tab')?.hasAttribute('hidden')).toBe(false));
    expect(dupTiles(root)).toHaveLength(0); // Duplicates hidden
    location.hash = 'duplicates';
    await vi.waitFor(() => expect(labels(root)).toHaveLength(3)); // the same page: its groups kept
    expect(location.hash).toBe('');
    location.hash = 'settings';
    await vi.waitFor(() => expect(root.querySelector('.settings-tab')?.hasAttribute('hidden')).toBe(false));
    expect(location.hash).toBe('');
  });

  it('review tab: with no account in the address, the tab asked for stays open once the signed-in account is known', async () => {
    await scannedAndAnalysed(indexedDB);
    localStorage.setItem('photo-cleaner.revealed.account-a', JSON.stringify(['duplicates', 'search']));
    localStorage.setItem('photo-cleaner.revealed-seen.account-a', JSON.stringify(['search']));
    let answer = () => {};
    account = () => new Promise((resolve) => { answer = () => resolve(SIGNED_IN); });
    const root = await open('review', '#search');
    await shows(root, 'No account yet');
    answer();
    await vi.waitFor(() => expect(root.querySelector('.search:not([hidden]) #search-query')).not.toBeNull(), { timeout: 3_000 });
    await shows(root, 'Scan (done)'); // the scan has been read
    // Not taken for a library never scanned while its scan was read: that opens Scan, and forgets which tabs had appeared.
    expect(root.querySelector('.search:not([hidden]) #search-query')).not.toBeNull();
    expect(localStorage.getItem('photo-cleaner.review-tab')).toBe('search');
    expect(JSON.parse(localStorage.getItem('photo-cleaner.revealed-seen.account-a')!)).not.toContain('duplicates');
  });

  it('Duplicates opened without Google Photos: its previews come once Google Photos is opened and the tab is back in front', async () => {
    await scannedAndAnalysed(indexedDB);
    account = NO_TAB;
    const root = await open('review', '?account=account-a#duplicates');
    await vi.waitFor(() => expect(labels(root)).toHaveLength(3), { timeout: 3_000 });
    await shows(root, 'Preview unavailable: open Google Photos');
    await click(root, 'Open Google Photos');
    account = SIGNED_IN;
    window.dispatchEvent(new Event('focus')); // back on the review tab, which asks again who is signed in
    await vi.waitFor(() => expect(dupTiles(root).map((t) => t.querySelector('img') !== null)).toEqual([true, true, true]), { timeout: 3_000 });
    expect(root.textContent).not.toContain('Preview unavailable');
  });

  it('says what went wrong in the trash queue above the tabs, whichever is open, in the shared words when Google answered unexpectedly', async () => {
    await scannedAndAnalysed(indexedDB);
    const reviewStore = new IndexedDbReviewStore(indexedDB);
    const decide = (i: number) => reviewStore.recordDecision('account-a', `elsewhere-${i}`, 'APPROVED', [fakeDecisionItem(i)], [mk(`lib-${i}`)], NOW);
    await decide(4);
    const [failed] = await reviewStore.jobs('account-a', ['QUEUED']);
    await reviewStore.transition(failed!.id, 'QUEUED', 'SENDING', null, NOW);
    await reviewStore.transition(failed!.id, 'SENDING', 'FAILED', 'Google Photos accepted the request, but the photo is not in its trash', NOW);
    // Shown on Clutter too, never opening Duplicates.
    const root = await open('review', '?account=account-a#categories');
    await shows(root, '1 photo could not be moved to the trash (Google Photos accepted the request, but the photo is not in its trash).');
    expect(root.querySelector('header .queue-problems')).not.toBeNull();
    expect(root.textContent).not.toContain('no longer understands');

    // The background page stops the queue at an answer it can't use; the open tab hears of it.
    await decide(5);
    const { INCOMPATIBLE_TEXT } = await import('../../src/app/shared/googleProblems');
    await reviewStore.stopTrashWork('account-a', INCOMPATIBLE_TEXT, NOW);
    await shows(root, `Photos waiting for the trash were not moved. ${INCOMPATIBLE_TEXT}`, '1 photo could not be moved to the trash');
    expect(root.querySelectorAll('.queue-problems strong')).toHaveLength(2);
    // The same banner on Duplicates; not again among its counts.
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(labels(root)).toHaveLength(3), { timeout: 3_000 });
    expect(root.querySelectorAll('.queue-problems strong')).toHaveLength(2);
    expect(root.querySelector('.status-lines')!.textContent).not.toContain('could not be moved');
  });

  it("says above the tabs, whichever is open, when photos whose trashing was undone had been deleted for good from Google Photos' trash", async () => {
    await scannedAndAnalysed(indexedDB);
    const reviewStore = new IndexedDbReviewStore(indexedDB);
    await reviewStore.recordDecision('account-a', 'sweep:1', 'APPROVED', [fakeDecisionItem(4), fakeDecisionItem(5)], [mk('lib-4'), mk('lib-5')], NOW);
    for (const job of await reviewStore.jobs('account-a', ['QUEUED'])) {
      await reviewStore.transition(job.id, 'QUEUED', 'SENDING', null, NOW);
      await reviewStore.transition(job.id, 'SENDING', 'COMPLETED', null, NOW);
    }
    await reviewStore.undoLast('account-a', NOW);
    for (const job of await reviewStore.jobs('account-a', ['RESTORE_REQUESTED'])) {
      await reviewStore.transition(job.id, 'RESTORE_REQUESTED', 'DELETED_FOR_GOOD', "Deleted for good: Google Photos' trash was emptied, so the photo can't be restored", NOW);
    }
    const root = await open('review', '?account=account-a#search');
    const text = "2 photos whose trashing you undid were deleted for good from Google Photos' trash (it was emptied), so they can't be restored.";
    await shows(root, text);
    expect(root.querySelector('header .queue-problems')!.textContent).toContain(text);
    expect(root.textContent).not.toContain('could not be restored from the trash yet');
    // Duplicates' counts say it too, and never count them as restored.
    await click(root, 'Duplicates');
    await shows(root, "0 restored · 2 deleted for good, can't be restored");
  });

  it('asks for a store rating above the tabs once 100 photos are in the trash and none are on their way; Rate hides it for good', async () => {
    const { bindUsageEmitter } = await import('../../src/app/shared/usageClient');
    const events: import('../../src/app/shared/usage').UsageEvent[] = [];
    bindUsageEmitter((event) => { events.push(event); });
    await scannedAndAnalysed(indexedDB);
    const reviewStore = new IndexedDbReviewStore(indexedDB);
    const many = Array.from({ length: 101 }, (_, i) => i);
    await reviewStore.recordDecision('account-a', 'sweep:1', 'APPROVED', many.map((i) => fakeDecisionItem(i)), many.map((i) => mk(`lib-${i}`)), NOW);
    const queued = await reviewStore.jobs('account-a', ['QUEUED']);
    for (const job of queued.slice(0, 100)) {
      await reviewStore.transition(job.id, 'QUEUED', 'SENDING', null, NOW);
      await reviewStore.transition(job.id, 'SENDING', 'COMPLETED', null, NOW);
    }
    // One photo still waits: not yet.
    const root = await open('review', '?account=account-a#categories');
    await shows(root, 'Clutter');
    expect(root.querySelector('.rating-card')).toBeNull();
    // The last one is trashed in the background; the open tab hears of it.
    await reviewStore.transition(queued[100]!.id, 'QUEUED', 'SENDING', null, NOW);
    await reviewStore.transition(queued[100]!.id, 'SENDING', 'COMPLETED', null, NOW);
    await shows(root, 'Did Photo Cleaner help?', "101 photos from this library are in Google Photos' trash.");
    expect(root.querySelector('header .rating-card')).not.toBeNull();
    expect(events).toContainEqual({ name: 'rating_prompt', params: { action: 'shown' } });
    const rate = root.querySelector<HTMLAnchorElement>('.rating-card a')!;
    expect(rate.href).toBe('https://chromewebstore.google.com/detail/photo-cleaner-duplicates/aifhbfggponjmfgcmphpdpdmckkelbpj/reviews');
    expect(rate.target).toBe('_blank');
    // The browser opens the store in a new tab; jsdom can't, so only the page's own handling runs.
    root.addEventListener('click', (event) => event.preventDefault(), { once: true });
    rate.click();
    await vi.waitFor(() => expect(root.querySelector('.rating-card')).toBeNull());
    expect(events).toContainEqual({ name: 'rating_prompt', params: { action: 'rated' } });
    // Saved for this computer, so no page asks again (ratingCard.test.ts); Settings keeps a quiet link.
    const { IndexedDbRatingStore } = await import('../../src/app/shared/ratingStore');
    await vi.waitFor(async () => expect(await new IndexedDbRatingStore(indexedDB).answer()).toBe('rated'));
    await click(root, 'Settings');
    await shows(root, 'rating it on the Chrome Web Store');
  });

  it('No thanks hides the rating request for good', async () => {
    await scannedAndAnalysed(indexedDB);
    const reviewStore = new IndexedDbReviewStore(indexedDB);
    const many = Array.from({ length: 100 }, (_, i) => i);
    await reviewStore.recordDecision('account-a', 'sweep:1', 'APPROVED', many.map((i) => fakeDecisionItem(i)), many.map((i) => mk(`lib-${i}`)), NOW);
    for (const job of await reviewStore.jobs('account-a', ['QUEUED'])) {
      await reviewStore.transition(job.id, 'QUEUED', 'SENDING', null, NOW);
      await reviewStore.transition(job.id, 'SENDING', 'COMPLETED', null, NOW);
    }
    const root = await open('review', '?account=account-a#search');
    await shows(root, 'Did Photo Cleaner help?');
    await click(root, 'No thanks');
    await vi.waitFor(() => expect(root.querySelector('.rating-card')).toBeNull());
    const { IndexedDbRatingStore } = await import('../../src/app/shared/ratingStore');
    await vi.waitFor(async () => expect(await new IndexedDbRatingStore(indexedDB).answer()).toBe('declined'));
  });

  it("says above the tabs, whichever is open, when the developer's switch pauses trashing for everyone; not again in Duplicates", async () => {
    await scannedAndAnalysed(indexedDB);
    website.status = { pauseTrashing: true, message: 'Google changed its trash; an update is on its way.' };
    const reviewStore = new IndexedDbReviewStore(indexedDB);
    await reviewStore.recordDecision('account-a', 'elsewhere-4', 'APPROVED', [fakeDecisionItem(4)], [mk('lib-4')], NOW);
    const root = await open('review', '?account=account-a#categories');
    await shows(root, 'Trashing is paused for now. Google changed its trash; an update is on its way.', 'Nothing in your library was changed');
    expect(root.querySelector('header .queue-problems')!.textContent).toContain('Trashing is paused for now.');
    expect(website.requests).not.toHaveLength(0);
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(labels(root)).toHaveLength(3), { timeout: 3_000 });
    expect(root.querySelector('header .queue-problems')!.textContent).toContain('Trashing is paused for now.');
    expect(root.querySelector('.status-lines')!.textContent).not.toContain('Trashing is paused');
  });

  // 2026-12-09: no warning before anything is queued (the owner's wish); the banner above the tabs speaks once photos wait.
  it('Duplicates on a scan more than a day old: D queues, and the banner says the photos wait for a check for new photos, with Google Photos open (2026-12-08)', async () => {
    await scannedAndAnalysed(indexedDB);
    vi.setSystemTime(NOW + 25 * 3_600_000);
    const root = await open('review', '?account=account-a#duplicates');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(3), { timeout: 3_000 });
    expect(root.textContent).not.toContain('The library scan is out of date');
    expect(root.querySelector('header .queue-problems')?.textContent ?? '').not.toContain('Checking for new photos');
    press('d');
    await shows(root, 'Checking for new photos before moving', "Keep Google Photos open until they're in the trash.");
    expect(root.querySelector('header .queue-problems')!.textContent).toContain('Checking for new photos before moving');
    // Said once, above the tabs, not again among Duplicates' counts.
    expect(root.querySelector('.status-lines')!.textContent).not.toContain('Checking for new photos');
    expect(await new IndexedDbReviewStore(indexedDB).jobs('account-a', ['QUEUED'])).not.toHaveLength(0);
  });

  it('review tab: listens for tabs asked for in the address once, however often it draws', async () => {
    await scannedAndAnalysed(indexedDB);
    const listens = vi.spyOn(window, 'addEventListener');
    const stops = vi.spyOn(window, 'removeEventListener');
    const hashListeners = (spy: MockInstance) => spy.mock.calls.filter(([type]) => type === 'hashchange').length;
    const root = await open('review', '?account=account-a');
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(labels(root)).toHaveLength(3), { timeout: 3_000 });
    await click(root, 'Search');
    await click(root, 'Settings');
    await vi.waitFor(() => expect(root.querySelector('nav.tabs [aria-current="page"]')?.textContent).toBe('Settings'));
    location.hash = 'scan'; // asked while open: follows, as before
    await vi.waitFor(() => expect(root.querySelector('nav.tabs [aria-current="page"]')?.textContent).toMatch(/^Scan/));
    expect(location.hash).toBe('');
    expect(hashListeners(listens)).toBe(1);
    expect(hashListeners(stops)).toBe(0);
  });

  it.each([
    ['still looking', null],
    ['a sleeping tab', 'The Google Photos tab is asleep; click on it to wake it.'],
    ['a tab not responding', 'The Google Photos tab is not responding; reload it.'],
    ['a signed-out tab', 'Google Photos is signed out in this tab.'],
  ])('popup with %s says why, and offers to open Google Photos once it knows', async (_, problem) => {
    account = problem === null ? () => new Promise(() => {}) : { account: null, problem, photosTabOpen: true };
    const root = await open('popup');
    if (problem === null) {
      await shows(root, 'Looking for Google Photos…');
      expect(root.querySelector('button')).toBeNull(); // over within seconds; a button would flash up on every opening
      return;
    }
    await shows(root, problem);
    await click(root, 'Open Google Photos');
    await photosOpened();
  });

  it('popup: when the extension fails to say which account, it says why', async () => {
    account = { error: 'Could not open the saved data.' };
    const root = await open('popup');
    await shows(root, 'Could not open the saved data.');
    expect(root.textContent).not.toContain('Photo Cleaner works inside Google Photos');
    await shows(root, 'Open Google Photos');
  });

  it('popup: an answer that arrives late does not replace a newer one', async () => {
    const answers: ((answer: AccountAnswer) => void)[] = [];
    account = () => new Promise((resolve) => answers.push(resolve));
    const root = await open('popup');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    window.dispatchEvent(new Event('focus')); // asks again
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1](SIGNED_IN);
    await shows(root, 'someone@example.com');
    answers[0](NO_TAB);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(root.textContent).toContain('someone@example.com');
    expect(root.textContent).not.toContain('Photo Cleaner works inside Google Photos');
  });

  it('popup without Google Photos: opening it says so, then offers the scan once it is signed in, never a second tab', async () => {
    account = NO_TAB;
    let opened!: (answer: unknown) => void;
    photosOpen = () => new Promise((resolve) => { opened = resolve; });
    const root = await open('popup');
    await click(root, 'Open Google Photos');
    await photosOpened();
    await shows(root, 'Opening Google Photos…');
    expect(root.textContent).not.toContain('Photo Cleaner works inside Google Photos');
    expect([...root.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Open Google Photos');
    // Never back to "no Google Photos" in between.
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(root.textContent!));
    watch.observe(root, { childList: true, subtree: true, characterData: true });
    account = SIGNED_IN;
    opened(true);
    await shows(root, 'someone@example.com', 'Scan library');
    watch.disconnect();
    expect(seen.some((text) => text.includes('Photo Cleaner works inside Google Photos'))).toBe(false);
    expect(root.textContent).not.toContain('Opening Google Photos…');
  });

  it('popup: Google Photos that could not be opened is offered again', async () => {
    account = NO_TAB;
    photosOpen = async () => ({ error: 'No window to open it in.' });
    const root = await open('popup');
    await click(root, 'Open Google Photos');
    await photosOpened();
    await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('Photo Cleaner: could not open Google Photos', expect.any(Error)));
    errors.mockClear(); // expected, checked above
    await shows(root, 'Photo Cleaner works inside Google Photos', 'Open Google Photos');
  });

  it('review tab: Open Google Photos asks for it', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a');
    await click(root, 'Open Google Photos');
    await photosOpened();
  });

  it('scan paused because Google Photos was closed offers to open it', async () => {
    const jobs = new IndexedDbJobStore(indexedDB);
    const waiting = endJob(startScanJob('account-a', NOW), 'paused', 'Google Photos was closed. Open photos.google.com, signed in to this account; the scan continues by itself.', NOW, true);
    await jobs.update(waiting.id, () => waiting);
    const root = await open('review', '?account=account-a');
    await shows(root, 'Google Photos was closed', 'Open Google Photos');
    const noticeButton = root.querySelector<HTMLButtonElement>('.scan-step .scan-notice button');
    expect(noticeButton?.textContent).toBe('Open Google Photos');
    noticeButton!.click();
    await photosOpened();
    expect(await jobs.get(waiting.id)).toMatchObject({ status: 'paused', resumeWhenPhotosOpen: true });
  });

  it('scan paused for want of access to photos.google.com offers to allow it, which asks the browser', async () => {
    const jobs = new IndexedDbJobStore(indexedDB);
    const waiting = endJob(startScanJob('account-a', NOW), 'paused', NO_SITE_ACCESS_WAITING_TEXT, NOW, true);
    await jobs.update(waiting.id, () => waiting);
    const root = await open('review', '?account=account-a');
    await shows(root, NO_SITE_ACCESS_WAITING_TEXT);
    const noticeButton = root.querySelector<HTMLButtonElement>('.scan-step .scan-notice button');
    expect(noticeButton?.textContent).toBe(ALLOW_ACCESS_LABEL);
    noticeButton!.click();
    await vi.waitFor(() => expect(accessRequests).toEqual([{ origins: ['https://photos.google.com/*'] }]));
    // Nothing else: the service worker hears the access come back and sets up the Photos tabs, so the scan carries on.
    expect(requests('app-open-photos')).toEqual([]);
    expect(await jobs.get(waiting.id)).toMatchObject({ status: 'paused', resumeWhenPhotosOpen: true });
  });

  it.each(['popup', 'review'] as const)('%s: Full speed can be chosen in stage 1 and stays checked in stage 2', async (page) => {
    const jobs = new IndexedDbJobStore(indexedDB);
    const reading = startScanJob('account-a', NOW);
    await jobs.update(reading.id, () => reading);
    const root = await open(page, page === 'review' ? '?account=account-a' : undefined);
    await shows(root, 'Read your library', 'Find duplicates and clutter', 'Full speed');
    const steps = () => [...root.querySelectorAll<HTMLElement>('.scan-step')];
    expect(steps()).toHaveLength(2);
    expect(steps()[0].getAttribute('aria-current')).toBe('step');
    expect(steps()[0].textContent).not.toContain('Full speed');
    expect(steps()[1].textContent).toContain('Up next');
    expect(steps()[1].textContent).toContain('Full speed');
    const checkbox = () => [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .find((input) => input.closest('label')?.textContent?.includes('Full speed'))!;
    expect(checkbox().checked).toBe(false);
    checkbox().click();
    await vi.waitFor(async () => expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({ status: 'paused', fullSpeed: true }));
    await vi.waitFor(() => expect(checkbox().checked).toBe(true));
    expect(steps()[1].querySelector('button')).toBeNull(); // Choosing speed doesn't offer analysis before step 1 finishes.

    await jobs.update(reading.id, (job) => endJob(job!, 'completed', null, NOW));
    await jobs.update(jobId('analysis', 'account-a'), (previous) => startAnalysisJob('account-a', NOW, previous?.kind === 'analysis' ? previous : null, NO_ANALYSIS));
    await vi.waitFor(() => expect(steps()[1].getAttribute('aria-current')).toBe('step'));
    expect(steps()[0].textContent).toContain('Complete');
    expect(checkbox().checked).toBe(true);
    checkbox().click();
    await vi.waitFor(async () => expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({ status: 'running', fullSpeed: false }));
  });

  it.each(['popup', 'review'] as const)('%s: while photos are analysed there is no bar and no total; the review tab shows the finder and says to start now, the popup neither', async (page) => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('analysis', 'account-a'), () => reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), {
      ...NO_ANALYSIS, stage: 'analysing', detail: 140, photos: 600, newPhotos: 600, newAnalysed: 120, analysed: 120,
    }, NOW));
    const root = await open(page, page === 'review' ? '?account=account-a' : undefined);
    await shows(root, '120 photos checked');
    expect(root.textContent).not.toContain('of 600');
    expect(root.querySelector('.scan-step .bar')).toBeNull();
    if (page === 'review') {
      expect(root.querySelector('.finder .finder-lens')).not.toBeNull();
      // Once the page has read that there are duplicates to review; until then the hint says they are coming.
      await vi.waitFor(() => expect(root.querySelector('.step-hint')?.textContent).toContain('You don’t have to wait'));
    } else {
      expect(root.querySelector('.finder')).toBeNull();
      expect(root.querySelector('.step-hint')).toBeNull();
    }
  });

  it('review tab: where each photo\'s time goes is behind a small speed icon, shown when it is pressed', async () => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('analysis', 'account-a'), () => reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), {
      ...NO_ANALYSIS, stage: 'analysing', detail: 140, photos: 600, newPhotos: 600, newAnalysed: 120, analysed: 120, photosPerSecond: 3, perPhotoMs: { ai: 325, fingerprint: 325, faces: 86, preview: 1, save: 3, pace: 1, other: 0 },
    }, NOW));
    const root = await open('review', '?account=account-a');
    await shows(root, '120 photos checked · 20% · 3.0 photos a second');
    expect(root.textContent).not.toContain('Per photo (ms)');
    const icon = root.querySelector<HTMLButtonElement>('button.speed-icon')!;
    expect(icon.getAttribute('aria-expanded')).toBe('false');
    icon.click();
    await shows(root, 'Per photo (ms): AI 325');
    expect(icon.getAttribute('aria-expanded')).toBe('true');
    icon.click();
    await vi.waitFor(() => expect(root.textContent).not.toContain('Per photo (ms)'));
  });

  it.each(['popup', 'review'] as const)('%s: the protection report stays in step 1 with the analysis detail beside its scan times, and Resume stays at the top', async (page) => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('analysis', 'account-a'), () => reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), {
      ...NO_ANALYSIS, stage: 'analysing', detail: 140, photos: 6, newPhotos: 6, newAnalysed: 2,
    }, NOW));
    const root = await open(page, page === 'review' ? '?account=account-a' : undefined);
    await shows(root, 'Protection details', 'Detail 140');
    const [library, analysis] = [...root.querySelectorAll<HTMLElement>('.scan-step')];
    const timesRow = () => library.querySelector('details.protection .report-times');
    expect(timesRow()?.textContent).toMatch(/^Scan started .*Detail 140$/);
    expect(analysis.querySelector('details.protection')).toBeNull();
    expect(analysis.textContent).not.toContain('Detail 140');
    expect(analysis.getAttribute('aria-current')).toBe('step');
    library.querySelector('summary')!.click();
    expect(library.querySelector('details')!.open).toBe(true);
    expect(library.querySelector('.protection-report .tables')).not.toBeNull();
    expect(library.querySelector('.protection-report .version-line')?.textContent).toBe('Photo Cleaner 1.2.3');
    expect(library.querySelector('.protection-report .report-actions button')?.textContent).toBe('Copy report');
    await click(root, 'Pause');
    await vi.waitFor(async () => expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({ status: 'paused' }));
    await vi.waitFor(() => expect(root.querySelector('.scan-title button')?.textContent).toBe('Resume'));
    expect(analysis.querySelector('.step-heading button')).toBeNull();
    expect(analysis.querySelector('.step-status')?.textContent).toBe('Paused');
    expect(timesRow()?.textContent).toMatch(/Detail 140$/);
    expect(analysis.textContent).not.toContain('Detail 140');
    expect(library.querySelector('details')!.open).toBe(true);
    await click(root, 'Resume');
    await vi.waitFor(async () => expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({ status: 'running' }));
    await vi.waitFor(() => expect(analysis.querySelector('.step-status')?.textContent).toBe('In progress'));
    expect(root.querySelector('.scan-title button')?.textContent).toBe('Pause');
    library.querySelector('summary')!.click();
    expect(library.querySelector('details')!.open).toBe(false);
  });

  it("review: after Google's answer stopped the analysis, the protection details show the details for support, and Copy report copies them", async () => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    const problem = { where: 'analysis: preview', kind: 'PROTOCOL' as const, message: 'Preview response is not an image', rpcCode: null, httpStatus: 200 };
    const running = reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), {
      ...NO_ANALYSIS, stage: 'analysing', detail: 140, photos: 6, newPhotos: 6, newAnalysed: 2, googleProblem: problem,
    }, NOW);
    await jobs.update(jobId('analysis', 'account-a'), () => endJob(running, 'paused', 'Google may have changed something.', NOW));
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const root = await open('review', '?account=account-a');
      const line = 'For support: analysis: preview · PROTOCOL · Preview response is not an image · HTTP 200';
      await shows(root, 'Protection details', line);
      const [library, analysis] = [...root.querySelectorAll<HTMLElement>('.scan-step')];
      expect(library.querySelector('details.protection .support-line')?.textContent).toBe(line);
      expect(analysis.textContent).not.toContain('For support');
      library.querySelector('summary')!.click();
      await click(root, 'Copy report');
      await vi.waitFor(() => expect(library.querySelector('.report-actions button')?.textContent).toBe('Copied'));
      const copied = writeText.mock.calls[0]![0];
      expect(copied).toMatch(/^Protection coverage/);
      expect(copied.endsWith(`\nPhoto Cleaner 1.2.3\n${line}`)).toBe(true);

      // Resumed: the old details are gone.
      await click(root, 'Resume');
      await vi.waitFor(() => expect(root.textContent).not.toContain('For support'));
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it('review: Chrome on Linux without WebGPU shows its message with Copy Chrome command, which copies the terminal command', async () => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    const { noGraphicsText } = await import('../../src/app/ai/graphics');
    const running = reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', detail: 140, photos: 6, newPhotos: 6 }, NOW);
    await jobs.update(jobId('analysis', 'account-a'), () => endJob(running, 'paused', noGraphicsText({ kind: 'no-card' }, 'linux'), NOW));
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const root = await open('review', '?account=account-a');
      await shows(root, 'Chrome on Linux', 'Copy Chrome command');
      const analysis = [...root.querySelectorAll<HTMLElement>('.scan-step')][1]!;
      (await ready(analysis, 'Copy Chrome command')).click();
      await vi.waitFor(() => expect(analysis.querySelector('.scan-notice button')?.textContent).toBe('Copied'));
      expect(writeText).toHaveBeenCalledWith('google-chrome --ozone-platform=x11 --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE');
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  /** A scan that stopped while reading the album list, as the developer's did, with its entry in the problem log. */
  async function stoppedAtAlbums() {
    const jobs = new IndexedDbJobStore(indexedDB);
    const problem = { where: 'scan: album list', kind: 'PROTOCOL' as const, message: 'Album has 10 fields, expected 9 or 12', rpcCode: null, httpStatus: null };
    const reading = reportProgress(startScanJob('account-a', NOW), { ...NO_PROGRESS, phase: 'ALBUM_LIST', libraryEntries: 18_432, favouriteEntries: 15, googleProblem: problem }, NOW);
    await jobs.update(jobId('library-scan', 'account-a'), () => endJob(reading, 'failed', 'Photo Cleaner no longer understands Google Photos’ answers.', NOW));
    await new IndexedDbProblemLog(indexedDB).add({
      ...problem, atMs: NOW, version: '9.8.7', request: { op: 'listAlbumsPage', sent: [] }, stack: null,
      answer: { rpcId: 'Z5xsfc', at: [0, 1], answer: [[['key:44'], ['key:44', null]]], focus: ['key:44', null], envelope: null, cause: null },
    });
    return `For support: ${problem.where} · PROTOCOL · ${problem.message}`;
  }

  /** The button starting with [label] in [within], once it can be pressed. */
  const ready = (within: HTMLElement, label: string) => vi.waitFor(() => {
    const button = [...within.querySelectorAll('button')].find((b) => b.textContent?.startsWith(label));
    if (!button || button.disabled) throw new Error(`"${label}" is not ready in: ${within.textContent}`);
    return button;
  }, { timeout: 3_000 });

  it('review: a scan stopped while reading albums shows Google’s details on step 1, and Copy diagnostics copies the problem log', async () => {
    const line = await stoppedAtAlbums();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const root = await open('review', '?account=account-a');
      await shows(root, 'Scan stopped', line);
      const library = root.querySelector<HTMLElement>('.scan-step')!;
      expect(library.querySelector('.support-line')?.textContent).toBe(line);
      expect(root.querySelector('details.protection')).toBeNull(); // the library was never read
      (await ready(library, 'Copy diagnostics')).click();
      await vi.waitFor(() => expect(library.querySelector('.diagnostics button')?.textContent).toBe('Copied'));
      const copied = writeText.mock.calls[0]![0];
      expect(copied).toMatch(/^Photo Cleaner 1\.2\.3 · diagnostics copied/);
      expect(copied).toContain('Step 1, read your library: failed at ALBUM_LIST · library 18,432 · favourites 15');
      expect(copied).toContain('1. ');
      expect(copied).toContain('scan: album list\n   PROTOCOL · Album has 10 fields, expected 9 or 12\n   Request: listAlbumsPage (Z5xsfc) · sent with nothing\n   Gave up at: [0][1]');
      expect(copied).not.toContain('someone@example.com');
      expect(copied).toMatch(/\n\nUsage statistics: [^\n]+$/); // whether the problem shows up in usage statistics

      // What it copies can be looked at first.
      expect(library.querySelector('textarea')).toBeNull();
      const details = library.querySelector<HTMLDetailsElement>('.diagnostics details')!;
      details.querySelector('summary')!.click();
      await vi.waitFor(() => expect(library.querySelector('textarea')?.value).toBe(copied));
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it('a scan whose background page shows no sign of life says it is not responding; Restart asks for a new page and keeps the problem', async () => {
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', NOW - 120_000)); // nothing since
    for (const page of ['popup', 'review'] as const) {
      const root = await open(page, page === 'review' ? '?account=account-a' : undefined);
      await shows(root, 'Scan not responding', "Photo Cleaner's background work stopped responding", 'Not responding');
      await ready(root.querySelector<HTMLElement>('.scan-step')!, 'Copy diagnostics');
      if (page === 'popup') {
        for (const r of roots.splice(0)) r.unmount();
        vi.resetModules();
      }
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await click(document.getElementById('root')!, 'Restart');
    await vi.waitFor(() => expect(requests('app-restart-engine')).toHaveLength(1));
    expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'running' });
    expect((await jobs.get(jobId('library-scan', 'account-a')))!.aliveAtMs).toBeGreaterThanOrEqual(NOW);
    await vi.waitFor(async () => expect(await new IndexedDbProblemLog(indexedDB).recent(NOW)).toMatchObject([{ where: 'scan: background page not responding', kind: 'UNEXPECTED' }]));
    await shows(document.getElementById('root')!, 'Scanning');
  });

  // 2026-12-28: the status bar along the bottom says what runs in the background, from any tab (shared/statusBar.ts).
  it('the status bar is away while nothing runs, says how far back the analysis has got on every tab, and goes when it ends', async () => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    const root = await open('review', '?account=account-a');
    await vi.waitFor(() => expect(root.querySelector('.scan-step')).not.toBeNull());
    // Away while nothing runs (Clutter's own first sorting may still be going as the page opens: the bar goes once it is done).
    await vi.waitFor(() => expect(root.querySelector('.status-bar')!.classList.contains('is-out')).toBe(false), { timeout: 8_000 });
    const running = reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 6, analysed: 3, detail: 140, analysedBackToMs: new Date(2024, 2, 9).getTime() }, NOW);
    await jobs.update(jobId('analysis', 'account-a'), () => markAlive(running, Date.now()));
    await vi.waitFor(() => expect(root.querySelector('.status-bar')!.textContent).toContain('Analysing your photos · back to March 2024'));
    expect(root.querySelector('.status-bar')!.classList.contains('is-out')).toBe(true);
    for (const tab of ['Duplicates', 'Settings', 'Scan']) {
      await click(root, tab);
      expect(root.querySelector('.status-bar')!.textContent).toContain('back to March 2024');
    }
    await jobs.update(jobId('analysis', 'account-a'), () => endJob(running, 'completed', null, NOW));
    // Work shows a spinner; a result (what Clutter found) never does.
    expect(root.querySelector('.status-bar .status-row.is-result .spinner-inline')).toBeNull();
    // The analysis ended: the bar goes (once Clutter has said what it found, if it sorts then); it keeps its last words while it slides away.
    await vi.waitFor(() => expect(root.querySelector('.status-bar')!.classList.contains('is-out')).toBe(false), { timeout: 12_000 });
  }, 30_000);

  it('the status bar’s arrows step through its lines', async () => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    const root = await open('review', '?account=account-a');
    await vi.waitFor(() => expect(root.querySelector('.scan-step')).not.toBeNull());
    await vi.waitFor(() => expect(root.querySelector('.status-bar')!.classList.contains('is-out')).toBe(false), { timeout: 8_000 });
    expect(root.querySelector('.status-arrow')).toBeNull();
    await jobs.update(jobId('library-scan', 'account-a'), () => markAlive(startScanJob('account-a', NOW), Date.now()));
    const running = reportProgress(startAnalysisJob('account-a', NOW, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 6, analysed: 3, detail: 140 }, NOW);
    await jobs.update(jobId('analysis', 'account-a'), () => markAlive(running, Date.now()));
    // The two jobs, and what Clutter found as the page opened, if it said so.
    const dots = () => [...root.querySelectorAll('.status-dots .dot')];
    await vi.waitFor(() => expect(dots().length).toBeGreaterThanOrEqual(2));
    const bar = root.querySelector('.status-bar')!;
    const text = () => bar.querySelector('.status-text')!.textContent!;
    const press = async (name: string) => {
      const before = text();
      bar.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click();
      await vi.waitFor(() => expect(text()).not.toBe(before));
      return text();
    };
    // Once around: a find is gone when stepped away from, and the two jobs are left.
    for (let i = dots().length; i > 0; i--) await press('Next status');
    await vi.waitFor(() => expect(dots()).toHaveLength(2));
    const first = text();
    const second = await press('Next status');
    expect([first, second].sort()).toEqual(['Analysing your photos', 'Reading your library']);
    expect(await press('Previous status')).toBe(first);
  }, 30_000);

  it('the status bar gives the trash queue a line of its own, from any tab, while photos wait', async () => {
    await scannedAndAnalysed(indexedDB);
    website.status = { pauseTrashing: true, message: 'Google changed its trash; an update is on its way.' };
    await new IndexedDbReviewStore(indexedDB).recordDecision('account-a', 'elsewhere-4', 'APPROVED', [fakeDecisionItem(4)], [mk('lib-4')], NOW);
    const root = await open('review', '?account=account-a#categories');
    await vi.waitFor(() => expect(root.querySelector('.status-bar .status-trash')!.textContent).toContain('Trashing is paused for now · 1 photo waiting'));
    expect(root.querySelector('.status-bar')!.classList.contains('is-out')).toBe(true);
    // Paused: nothing moves, so no bar that suggests it does.
    expect(root.querySelector('.status-bar .status-progress')).toBeNull();
    await click(root, 'Settings');
    expect(root.querySelector('.status-bar .status-trash')!.textContent).toContain('1 photo waiting');
  });

  it('review tab: while a scan runs its icon turns and its address carries "scanning" (so a bookmark of it keeps still); afterwards both are put back', async () => {
    const drawing = { clearRect() {}, beginPath() {}, arc() {}, stroke() {} };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(drawing as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,ring');
    document.head.innerHTML = '<link rel="icon" type="image/png" href="icon32.png">';
    const icon = () => document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href;
    try {
      const jobs = new IndexedDbJobStore(indexedDB);
      await jobs.update(jobId('library-scan', 'account-a'), () => startScanJob('account-a', NOW));
      const root = await open('review', '?account=account-a');
      await shows(root, 'Scanning');
      await vi.waitFor(() => expect(location.search).toBe('?account=account-a&scanning'));
      expect(icon()).toBe('data:image/png;base64,ring');

      await jobs.update(jobId('library-scan', 'account-a'), (job) => endJob(job!, 'paused', null, NOW));
      await vi.waitFor(() => expect(location.search).toBe('?account=account-a'));
      expect(icon()).toBe(new URL('icon32.png', location.href).href);
    } finally {
      document.head.innerHTML = '';
    }
  });

  it('review tab: opened at an address still marked "scanning" with no scan running, takes the mark off', async () => {
    const root = await open('review', '?account=account-a&scanning');
    await shows(root, 'Scan library');
    await vi.waitFor(() => expect(location.search).toBe('?account=account-a'));
  });

  it('a finished scan whose report lets nothing be trashed names why, and Copy diagnostics explains it without album titles', async () => {
    const source = new FakePhotos(Array.from({ length: 4 }, (_, i) => fakeItem(i)), [fakeAlbum('Wedding in Rome', [1]), fakeAlbum('Family secret', [2])]);
    source.inaccessibleAlbums.add('Family secret');
    await scan(source, new IndexedDbInventoryStore(indexedDB));
    const jobs = new IndexedDbJobStore(indexedDB);
    await jobs.update(jobId('library-scan', 'account-a'), () => endJob(startScanJob('account-a', NOW), 'completed', null, NOW));
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const root = await open('review', '?account=account-a');
      await shows(root, "No photo can be trashed: 1 album couldn't be read");
      const library = root.querySelector<HTMLElement>('.scan-step')!;
      (await ready(library, 'Copy diagnostics')).click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
      const copied = writeText.mock.calls[0]![0];
      expect(copied).toContain("Blocking trashing: 1 album couldn't be read");
      expect(copied).toContain('Album issue 1 (blocks): could not be read');
      expect(copied).toContain('Photos: 3 unknown for scan incomplete');
      expect(copied).not.toMatch(/Wedding|Rome|Family|secret/);
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it('a paused analysis on a photo list days old offers Check for new photos, which reads the list again', async () => {
    const jobs = new IndexedDbJobStore(indexedDB);
    const daysAgo = NOW - 3 * 24 * 60 * 60 * 1000;
    await jobs.update(jobId('library-scan', 'account-a'), () => endJob(startScanJob('account-a', daysAgo), 'completed', null, daysAgo));
    const analysing = reportProgress(startAnalysisJob('account-a', daysAgo, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 6, newPhotos: 6, newAnalysed: 2 }, daysAgo);
    await jobs.update(jobId('analysis', 'account-a'), () => endJob(analysing, 'paused', 'Google may have changed something.', daysAgo));
    const popup = await open('popup');
    await shows(popup, 'Scan paused', 'Out of date, so nothing can be trashed yet', 'Check for new photos');
    for (const r of roots.splice(0)) r.unmount();
    vi.resetModules();

    const root = await open('review', '?account=account-a');
    await shows(root, 'Check for new photos');
    expect(root.querySelector('.scan-step .scan-notice button')?.textContent).toBe('Check for new photos');
    await click(root, 'Check for new photos');
    await vi.waitFor(async () => expect(await jobs.get(jobId('library-scan', 'account-a'))).toMatchObject({ status: 'running' }));
    expect((await jobs.get(jobId('library-scan', 'account-a')))!.startedAtMs).toBeGreaterThanOrEqual(NOW); // a new read, not the old one
    expect(await jobs.get(jobId('analysis', 'account-a'))).toMatchObject({ status: 'paused' }); // it follows the new read
    expect(requests('app-wake-engine').length).toBeGreaterThan(0);
  });

  // Changed on 2026-12-12 at the owner's wish: out of date, it said so with a warning and counted every photo unknown.
  it('a check whose albums come from a full read over a day old is shown complete, as it was, without a warning', async () => {
    const hour = 3_600_000;
    const inventory = new IndexedDbInventoryStore(indexedDB);
    const source = new FakePhotos(Array.from({ length: 6 }, (_, i) => fakeItem(i)));
    const jobs = new IndexedDbJobStore(indexedDB);
    /** A full read [fullAgo] hours before now, then a quick refresh [checkAgo] hours before now, saved as the Scan's jobs. */
    const checked = async (fullAgo: number, checkAgo: number) => {
      await scan(source, inventory, { nowMs: NOW - fullAgo * hour });
      const { progress } = await scan(source, inventory, { nowMs: NOW - checkAgo * hour });
      expect(progress.at(-1)!.albumsReadAtMs).toBe(NOW - fullAgo * hour); // a quick refresh: its albums are the full read's
      const at = NOW - checkAgo * hour;
      await jobs.update(jobId('library-scan', 'account-a'), () => endJob(reportProgress(startScanJob('account-a', at), progress.at(-1)!, at), 'completed', null, at));
      const analysed = reportProgress(startAnalysisJob('account-a', at, null, NO_ANALYSIS), { ...NO_ANALYSIS, stage: 'analysing', photos: 6, analysed: 6, detail: 140 }, at);
      await jobs.update(jobId('analysis', 'account-a'), () => endJob(analysed, 'completed', null, at));
    };
    // Within the day of the full read, a quick refresh is up to date.
    await checked(20, 2);
    const fresh = await open('review', '?account=account-a');
    await shows(fresh, 'Scan (done)', 'Scan complete', '0 unknown');
    for (const r of roots.splice(0)) r.unmount();
    vi.resetModules();

    // (The full read 25 hours ago is "before" the last read: the clock moved back, so it reads in full.)
    await checked(25, 14);
    const root = await open('review', '?account=account-a');
    await shows(root, 'Scan (done)', 'Scan complete', 'Checked yesterday', '0 unknown');
    expect(root.textContent).not.toContain('Out of date');
    expect(root.querySelector('.scan-step .scan-notice')).toBeNull();
  });

  it('popup: a stopped scan offers Copy diagnostics too', async () => {
    const line = await stoppedAtAlbums();
    const root = await open('popup');
    await shows(root, line);
    await ready(root, 'Copy diagnostics');
  });

  it('review: Copy diagnostics is always there, also with nothing stopped and with no account; the Scan card offers it only after a stop', async () => {
    await scannedAndAnalysed(indexedDB);
    const root = await open('review', '?account=account-a');
    await shows(root, 'Scan complete');
    await click(root, 'Settings');
    await shows(root, 'Something not working?');
    await ready(root.querySelector<HTMLElement>('.diagnostics-card')!, 'Copy diagnostics');
    expect(root.querySelector('.scan-card .diagnostics')).toBeNull();
    for (const r of roots.splice(0)) r.unmount();
    vi.resetModules();

    account = NO_TAB;
    const empty = await open('review');
    await shows(empty, 'No account yet');
    await click(empty, 'Settings');
    await shows(empty, 'Something not working?');
    await ready(empty, 'Copy diagnostics');
  });

  it('erase (in the review tab’s Settings) takes two clicks; Cancel goes back; a failure is shown and can be tried again', async () => {
    const root = await open('review', '?account=account-a');
    await click(root, 'Settings');
    await click(root, "Erase Photo Cleaner's data");
    await shows(root, 'Your photos in Google Photos are not touched', 'Confirm to erase');
    expect(requests('app-erase-all')).toEqual([]);
    await click(root, 'Cancel');
    await vi.waitFor(() => expect(root.textContent).not.toContain('Confirm to erase'));

    eraseAnswer = { error: 'Another Photo Cleaner page is still holding the saved data.' };
    await click(root, "Erase Photo Cleaner's data");
    await shows(root, 'Confirm to erase');
    await click(root, 'Confirm to erase');
    await shows(root, 'Another Photo Cleaner page is still holding the saved data.', 'Confirm to erase');

    // The background page didn't answer (it was restarted meanwhile): said so, never left "Erasing…".
    eraseAnswer = () => Promise.reject(new Error('The message port closed before a response was received.'));
    await click(root, 'Confirm to erase');
    await shows(root, "Photo Cleaner's background page didn't answer", 'Confirm to erase');
    expect(root.textContent).not.toContain('Erasing…');

    // While the background page erases, the buttons wait; once it has, the card says so (and every page starts over).
    let answer: (value: unknown) => void = () => {};
    eraseAnswer = () => new Promise((resolve) => { answer = resolve; });
    await click(root, 'Confirm to erase');
    await vi.waitFor(() => expect(requests('app-erase-all')).toHaveLength(3));
    await shows(root, 'Erasing…');
    expect([...root.querySelectorAll<HTMLButtonElement>('.erase-buttons button')].map((b) => b.disabled)).toEqual([true, true]);
    answer({ ok: true });
    await shows(root, "Photo Cleaner's data has been erased. This page starts over in a moment.");
    expect(root.textContent).not.toContain('Erasing…');
  });

  it('erasing the AI data (in Settings, beside the full erase, under the uninstall note) takes two clicks; Cancel goes back', async () => {
    const root = await open('review', '?account=account-a');
    await click(root, 'Settings');
    await shows(root, 'kept only in this browser', 'Uninstalling Photo Cleaner deletes it', 'Erase the AI data, keep my choices', "Erase Photo Cleaner's data");
    await click(root, 'Erase the AI data, keep my choices');
    await shows(root, 'fingerprints', 'Keeps your choices', 'Your photos in Google Photos are not touched.', 'about an hour', 'Confirm to erase');
    expect(root.querySelector('.erase-card .confirm-text strong')?.textContent).toBe('Your photos in Google Photos are not touched.');
    // Only the chosen erase is offered while it is confirmed.
    expect(root.textContent).not.toContain("Erase Photo Cleaner's data");
    expect(requests('app-erase-ai')).toEqual([]);
    await click(root, 'Cancel');
    await vi.waitFor(() => expect(root.textContent).not.toContain('Confirm to erase'));
    await shows(root, 'Erase the AI data, keep my choices', "Erase Photo Cleaner's data");

    let answer: (value: unknown) => void = () => {};
    eraseAnswer = () => new Promise((resolve) => { answer = resolve; });
    await click(root, 'Erase the AI data, keep my choices');
    await click(root, 'Confirm to erase');
    await shows(root, 'Erasing…');
    expect(requests('app-erase-ai')).toEqual([{ kind: 'app-erase-ai' }]);
    expect(requests('app-erase-all')).toEqual([]);
    answer({ ok: true });
    await shows(root, 'The AI data has been erased. This page starts over in a moment.');
  });
});

// --- the Categories tab ---

const categoryTiles = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.categories:not([hidden]) .category-tile')];
const folds = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.categories:not([hidden]) .fold')];
const pageTabs = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('nav.tabs .page-tabs .page-tab')].map((t) => [...t.querySelectorAll('button')].map((b) => b.textContent).join(' '));
const fold = (root: HTMLElement, name: string) => folds(root).find((f) => f.querySelector(':scope > .fold-head strong')?.textContent === name);

/** The review tab on Categories, its list drawn: everything is small, so under "A few more". */
async function categoriesShown() {
  await scannedAndAnalysed(indexedDB);
  const root = await open('review', '?account=account-a');
  await click(root, 'Clutter');
  await shows(root, 'Probably clutter', 'You also have a lot of these', 'A few more');
  return root;
}

describe('the Categories tab', () => {
  it('is worked out while another tab shows, so Clutter opens on its list; never while the analysis runs (the user, 2026-12-07)', async () => {
    await scannedAndAnalysed(indexedDB);
    const jobs = new IndexedDbJobStore(indexedDB);
    // Check for new photos: the analysis of the new ones is running on the background page.
    await jobs.update(jobId('analysis', 'account-a'), (previous) => startAnalysisJob('account-a', NOW, previous?.kind === 'analysis' ? previous : null, NO_ANALYSIS));
    const root = await open('review', '?account=account-a#duplicates');
    await vi.waitFor(() => expect(labels(root)).toHaveLength(3), { timeout: 3_000 });
    expect(shippedReads.count).toBe(0);
    expect(root.querySelector('.categories')).toBeNull(); // Clutter never opened

    await jobs.update(jobId('analysis', 'account-a'), (job) => endJob(job!, 'completed', null, NOW));
    await vi.waitFor(() => expect(shippedReads.count).toBe(1), { timeout: 3_000 });
    // Clutter was due while someone was on Duplicates: it bursts in there, as the page is looked at (2026-12-29).
    await vi.waitFor(() => expect([...root.querySelectorAll('nav.tabs > button')].map((b) => b.textContent?.trim())).toContain('Clutter'), { timeout: 3_000 });
    await click(root, 'Clutter');
    await shows(root, 'Probably clutter', 'A few more');
    expect(shippedReads.count).toBe(1);
  });

  it('the list: arrows and Enter open "A few more" and a category, with its surest photos; Review opens its review page, the Clutter tab comes back, Esc doesn’t', async () => {
    const root = await categoriesShown();
    expect(root.querySelector('.categories:not([hidden]) .protect-corner .protect-row')?.textContent).toContain('Photo protection:');
    press('Enter'); // the first fold: the clutter's "A few more"
    await vi.waitFor(() => expect(fold(root, 'Receipts')).toBeDefined());
    expect(fold(root, 'Receipts')!.querySelector('.fold-head')!.textContent).toContain('3 photos · 1 protected');
    press('ArrowDown');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.classList.contains('focused')).toBe(true));
    press('ArrowRight');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.querySelectorAll('.fold-photo')).toHaveLength(3));
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.querySelectorAll('.fold-photo img')).toHaveLength(3));
    expect(fold(root, 'Receipts')!.querySelectorAll('.fold-photo.protected')).toHaveLength(1); // the favourite
    // The preview is only a glimpse: its photos are no buttons, and a click opens nothing (Review is for that).
    expect(fold(root, 'Receipts')!.querySelectorAll('.fold-photo button, button.fold-photo')).toHaveLength(0);
    fold(root, 'Receipts')!.querySelector<HTMLElement>('.fold-photo')!.click();
    press('r'); // no key opens Review: several folds can be open at once
    await click(fold(root, 'Receipts')!, 'Review');
    await pageBarShows(root, '3 photos · 1 protected', 0);
    expect(root.querySelector('.viewer')).toBeNull();
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
    expect(pageTabs(root)).toEqual(['Receipts ×']);
    // No button back to the list, nor a line of how clicks select (each photo says so on hover): the tabs go back.
    expect(root.textContent).not.toContain('All categories');
    expect(root.textContent).not.toContain('Click to select');
    // Esc leaves the page as it is (the user, 2026-12-07).
    press('Escape');
    press('a'); // a later change drawn on screen means Esc was handled by then
    await pageBarShows(root, '3 photos · 1 protected', 2);
    expect(categoryTiles(root)).toHaveLength(3);
    [...root.querySelectorAll<HTMLElement>('nav.tabs button.tab')].find((b) => b.textContent!.includes('Clutter'))!.click();
    await vi.waitFor(() => expect(fold(root, 'Receipts')?.classList.contains('focused')).toBe(true));
    expect(categoryTiles(root)).toHaveLength(0);
    expect(pageTabs(root)).toEqual(['Receipts ×']); // the page stays open in its tab
  });

  it('Stats for nerds works on Clutter\'s photos: the list\'s previews, the review page and the large view', async () => {
    const root = await categoriesShown();
    const statsShownFor = async (image: HTMLElement) => {
      const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      image.dispatchEvent(menu);
      expect(menu.defaultPrevented).toBe(false); // Chrome's own menu stays
      for (const listener of runtimeListeners) listener({ kind: 'app-show-embedding-stats', tabId: 99 }, { id: 'photo-cleaner' });
      await shows(root, 'Stats for nerds', 'Full embedding vector');
      root.querySelector<HTMLButtonElement>('button[aria-label="Close Stats for nerds"]')!.click();
      await vi.waitFor(() => expect(root.querySelector('#embedding-vector')).toBeNull());
    };
    press('Enter');
    await vi.waitFor(() => expect(fold(root, 'Receipts')).toBeDefined());
    press('ArrowDown');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.classList.contains('focused')).toBe(true));
    press('ArrowRight');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.querySelectorAll('.fold-photo img')).toHaveLength(3));
    await statsShownFor(fold(root, 'Receipts')!.querySelector<HTMLElement>('.fold-photo img')!);

    await click(fold(root, 'Receipts')!, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)[0]?.querySelector('img')).toBeTruthy());
    await statsShownFor(categoryTiles(root)[0]!.querySelector<HTMLElement>('img')!);

    press('ArrowRight'); // selects the first photo
    press('Enter');
    await vi.waitFor(() => expect(root.querySelector('.viewer-photo img')).toBeTruthy());
    await statsShownFor(root.querySelector<HTMLElement>('.viewer-photo img')!);
  });

  it('the magnifier after the order opens the Like box in its place, cursor in it; Esc in it or × closes it, the page stays', async () => {
    const root = await categoriesShown();
    press('Enter');
    await vi.waitFor(() => expect(fold(root, 'Receipts')).toBeDefined());
    press('ArrowDown');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.classList.contains('focused')).toBe(true));
    press('ArrowRight');
    await click(fold(root, 'Receipts')!, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
    const bar =() => root.querySelector<HTMLElement>('.categories:not([hidden]) .category-bar')!;
    const order = () => bar().querySelector('.segmented[aria-label="Order"]');
    const likeBox = () => bar().querySelector<HTMLInputElement>('#category-like');
    expect(order()).not.toBeNull();
    expect(likeBox()).toBeNull();

    bar().querySelector<HTMLButtonElement>('button[aria-label="Sort by words"]')!.click();
    await vi.waitFor(() => expect(likeBox()).not.toBeNull());
    expect(order()).toBeNull();
    expect(document.activeElement).toBe(likeBox());
    // Typed into, as the keyboard does: React reads the field's new value from the input event.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(likeBox(), 'paper');
    likeBox()!.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(likeBox()!.value).toBe('paper'));
    press('Escape', likeBox()!);
    await vi.waitFor(() => expect(likeBox()).toBeNull());
    expect(order()).not.toBeNull();
    expect(categoryTiles(root)).toHaveLength(3); // Esc closed the box only, not the page

    bar().querySelector<HTMLButtonElement>('button[aria-label="Sort by words"]')!.click();
    await vi.waitFor(() => expect(likeBox()).not.toBeNull());
    expect(likeBox()!.value).toBe(''); // closed, it was emptied
    // With the cursor out of the box too (after Enter, or a click elsewhere), Esc closes the box, not the page.
    likeBox()!.blur();
    press('Escape');
    await vi.waitFor(() => expect(likeBox()).toBeNull());
    expect(categoryTiles(root)).toHaveLength(3);

    bar().querySelector<HTMLButtonElement>('button[aria-label="Sort by words"]')!.click();
    await vi.waitFor(() => expect(likeBox()).not.toBeNull());
    bar().querySelector<HTMLButtonElement>('button[aria-label="Close the Like box"]')!.click();
    await vi.waitFor(() => expect(likeBox()).toBeNull());
    expect(order()).not.toBeNull();
  });

  it('the Like box: Enter orders the photos most like the words first and says so; the cursor leaves the box; × goes back to the order before', async () => {
    // The search field's AI model, as the extension's search-ai.js offers it: every description points at 90°, so the
    // receipts (photos at 0°, 2° and 4°) come in the opposite order to Best's.
    const textModel = 'export const embedQuery = async (text, onProgress) => { onProgress(0.5); return Float32Array.from([0, 1]); };';
    const runtime = (globalThis as unknown as { chrome: { runtime: { getURL: (path: string) => string } } }).chrome.runtime;
    const getURL = runtime.getURL;
    runtime.getURL = (path) => (path === 'search-ai.js' ? `data:text/javascript,${encodeURIComponent(textModel)}` : getURL(path));
    const root = await categoriesShown();
    press('Enter');
    await vi.waitFor(() => expect(fold(root, 'Receipts')).toBeDefined());
    press('ArrowDown');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.classList.contains('focused')).toBe(true));
    press('ArrowRight');
    await click(fold(root, 'Receipts')!, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
    const bar = () => root.querySelector<HTMLElement>('.categories:not([hidden]) .category-bar')!;
    const likeBox = () => bar().querySelector<HTMLInputElement>('#category-like');
    const shown = () => categoryTiles(root).map((t) => t.querySelector('figcaption a')!.getAttribute('href')!.split('/').pop());
    expect(shown()).toEqual(['lib-0', 'lib-1', 'lib-2']);

    bar().querySelector<HTMLButtonElement>('button[aria-label="Sort by words"]')!.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(likeBox()));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(likeBox(), ' paper ');
    likeBox()!.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(likeBox()!.value).toBe(' paper '));
    likeBox()!.form!.requestSubmit();
    await vi.waitFor(() => expect(bar().querySelector('.like-status')?.textContent).toBe('Most like “paper” first; nothing is hidden.'));
    expect(shown()).toEqual(['lib-2', 'lib-1', 'lib-0']);
    expect(document.activeElement).not.toBe(likeBox()); // the keys work the photos again
    expect(likeBox()!.value).toBe(' paper ');

    bar().querySelector<HTMLButtonElement>('button[aria-label="Close the Like box"]')!.click();
    await vi.waitFor(() => expect(likeBox()).toBeNull());
    expect(bar().querySelector('.segmented[aria-label="Order"] button[aria-pressed="true"]')!.textContent).toBe('Best');
    expect(shown()).toEqual(['lib-0', 'lib-1', 'lib-2']);
  });

  it('the open categories’ tabs, always in the main row after Categories: each page opened stays a tab; a click shows it as left, from any tab; Categories shows the list; × closes it', async () => {
    const root = await categoriesShown();
    const mainTab = (label: string) => [...root.querySelectorAll<HTMLElement>('nav.tabs button.tab')].find((b) => b.textContent!.includes(label))!.click();
    const selected = () => [...root.querySelectorAll<HTMLElement>('nav.tabs .page-tabs:not(.elsewhere) .page-tab.selected')].map((t) => t.textContent);
    const played = vi.spyOn(Element.prototype, 'animate');
    // A new tab arrives with a movement, once; the page under the tabs plays one at every switch.
    const tabsPlayed = () => played.mock.contexts.filter((el) => (el as Element).classList.contains('page-tab')).map((el) => (el as Element).textContent);
    const pagesPlayed = () => played.mock.contexts.filter((el) => (el as Element).classList.contains('category-content')).length;
    // They slide in when the first category opens, not again for the next.
    const rowPlayed = () => played.mock.contexts.filter((el) => (el as Element).classList.contains('page-tabs')).length;
    expect(root.querySelector<HTMLElement>('.page-tabs')!.hidden).toBe(true);
    await click(root, '▸A few more');
    await click(root, '▸Receipts');
    await click(root, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
    expect(tabsPlayed()).toEqual(['Receipts×']);
    expect(pagesPlayed()).toBe(1);
    expect(rowPlayed()).toBe(1);
    categoryTiles(root)[2]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    press('k'); // kept
    await pageBarShows(root, '3 photos · 1 protected · 1 kept', 0);
    expect(selected()).toEqual(['Receipts×']);
    mainTab('Clutter'); // the list, the page staying open in its tab
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(0));
    expect(selected()).toEqual([]);
    expect(pageTabs(root)).toEqual(['Receipts ×']);
    folds(root).filter((f) => f.querySelector(':scope > .fold-head strong')?.textContent === 'A few more')[1]!.querySelector<HTMLElement>('.fold-head')!.click();
    await click(root, '▸People');
    await click(fold(root, 'People')!, 'Review');
    await vi.waitFor(() => expect(pageTabs(root)).toEqual(['Receipts ×', 'People ×']));
    await pageBarShows(root, '2 photos', 0);
    await click(root.querySelector<HTMLElement>('.page-tabs')!, 'Receipts');
    await pageBarShows(root, '3 photos · 1 protected · 1 kept', 0); // as it was left
    expect(tabsPlayed()).toEqual(['Receipts×', 'People×']);
    expect(pagesPlayed()).toBe(4); // Receipts, the list, People, Receipts again
    expect(rowPlayed()).toBe(1);
    // In the main tab row, right after Categories, and still there while another main tab shows (none marked showing
    // then); a click on one from there brings Categories forward on that page.
    const row = root.querySelector<HTMLElement>('nav.tabs .page-tabs')!;
    expect(row.parentElement!.previousElementSibling!.textContent).toContain('Clutter');
    mainTab('Search');
    await vi.waitFor(() => expect(row.classList.contains('elsewhere')).toBe(true));
    expect(pageTabs(root)).toEqual(['Receipts ×', 'People ×']);
    expect(selected()).toEqual([]);
    await click(row, 'People');
    await pageBarShows(root, '2 photos', 0);
    expect(root.querySelector('.categories')!.hasAttribute('hidden')).toBe(false);
    expect(selected()).toEqual(['People×']);
    expect(tabsPlayed()).toEqual(['Receipts×', 'People×']);
    expect(rowPlayed()).toBe(1);
    await click(row, 'Receipts');
    await pageBarShows(root, '3 photos · 1 protected · 1 kept', 0);
    root.querySelector<HTMLElement>('[aria-label="Close Receipts"]')!.click();
    await vi.waitFor(() => expect(pageTabs(root)).toEqual(['People ×']));
    await shows(root, 'Probably clutter'); // no tab before it: the list
    await click(root.querySelector<HTMLElement>('.page-tabs')!, 'People');
    await pageBarShows(root, '2 photos', 0);
    root.querySelector<HTMLElement>('[aria-label="Close People"]')!.click();
    await vi.waitFor(() => expect(root.querySelector<HTMLElement>('.page-tabs')!.hidden).toBe(true));
    await shows(root, 'Probably clutter');
    played.mockRestore();
  });

  it('a clutter page opened again leaves out the photos kept before: "Kept: 1 · Show" brings them, first; Stop keeping on the note', async () => {
    const root = await categoriesShown();
    await click(root, '▸A few more');
    await click(root, '▸Receipts');
    await click(root, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
    categoryTiles(root)[2]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    press('k');
    await pageBarShows(root, '3 photos · 1 protected · 1 kept', 0);
    const kept = categoryTiles(root)[2]!.querySelector('img')!.getAttribute('alt');
    root.querySelector<HTMLElement>('[aria-label="Close Receipts"]')!.click();
    await shows(root, 'Probably clutter');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.querySelector('.fold-head')!.textContent).toContain('2 photos · 1 protected · 1 kept'));
    await click(fold(root, 'Receipts')!, 'Review');
    await pageBarShows(root, '2 photos · 1 protected', 0);
    await shows(root, 'Kept: 1 · Show');
    await click(root.querySelector<HTMLElement>('.categories:not([hidden]) .left-out')!, 'Show');
    await pageBarShows(root, '3 photos · 1 protected · 1 kept', 0);
    expect(root.textContent).not.toContain('Kept: 1');
    expect(categoryTiles(root)[0]!.className).toBe('category-tile kept protected'); // first
    expect(categoryTiles(root)[0]!.querySelector('img')!.getAttribute('alt')).toBe(kept);
    categoryTiles(root)[0]!.querySelector<HTMLElement>('.search-tile-image')!.click();
    await shows(root, 'You kept this photo, so it is never trashed. To trash it, press Stop keeping (or K).');
    await click(root, 'Stop keeping');
    await pageBarShows(root, '3 photos · 1 protected', 1);
    expect(categoryTiles(root)[0]!.querySelector('.tile-note')).toBeNull();
  });

  it('every tab and every category page scrolls in a frame of its own, and comes back as far down as it was left', async () => {
    // jsdom doesn't scroll: here a frame keeps the place it is given.
    const tops = new WeakMap<Element, number>();
    const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get(this: Element) { return tops.get(this) ?? 0; },
      set(this: Element, px: number) { tops.set(this, px); },
    });
    try {
      const root = await categoriesShown();
      const shown = () => {
        const frames = root.querySelectorAll<HTMLElement>('.scroll-frame:not([hidden])');
        expect(frames).toHaveLength(1); // one frame on screen at a time
        return frames[0]!;
      };
      const scrollTo = (px: number) => {
        const frame = shown();
        frame.scrollTop = px;
        frame.dispatchEvent(new Event('scroll'));
      };
      const mainTab = (label: string) => [...root.querySelectorAll<HTMLElement>('nav.tabs button')].find((b) => b.textContent!.includes(label))!.click();
      const pageTabs = () => root.querySelector<HTMLElement>('.page-tabs')!;
      await click(root, '▸A few more');
      await click(root, '▸Receipts');
      await click(root, 'Review');
      await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
      expect(shown().scrollTop).toBe(0); // a page opened for the first time: at its top
      scrollTo(900);
      mainTab('Clutter');
      await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(0));
      expect(shown().scrollTop).toBe(0);
      scrollTo(300);
      await click(pageTabs(), 'Receipts');
      await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
      expect(shown().scrollTop).toBe(900);
      mainTab('Clutter');
      await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(0));
      expect(shown().scrollTop).toBe(300);
      // The main tabs keep theirs the same way.
      mainTab('Scan');
      await vi.waitFor(() => expect(shown().classList.contains('scan-tab')).toBe(true));
      expect(shown().scrollTop).toBe(0);
      scrollTo(200);
      mainTab('Clutter');
      await vi.waitFor(() => expect(shown().classList.contains('category-content')).toBe(true));
      expect(shown().scrollTop).toBe(300);
      mainTab('Scan');
      await vi.waitFor(() => expect(shown().scrollTop).toBe(200));
    } finally {
      if (native) Object.defineProperty(Element.prototype, 'scrollTop', native);
      else delete (Element.prototype as { scrollTop?: number }).scrollTop;
    }
  });

  it('a clutter page: nothing selected; a protected photo says why; K keeps one; clicks and A select as in Search; D asks, Enter trashes; Undo; the other tabs follow', async () => {
    const root = await categoriesShown();
    await click(root, '▸A few more');
    await click(root, '▸Receipts');
    await click(root, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
    const tiles = categoryTiles(root);
    expect(tiles.map((t) => t.className)).toEqual(['category-tile protected', 'category-tile', 'category-tile']);
    const image = (i: number) => categoryTiles(root)[i]!.querySelector<HTMLElement>('.search-tile-image')!;

    image(0).click();
    await shows(root, 'This photo is protected because it’s a favourite. To trash it, turn off favourite protection in Settings.');
    await click(root, 'OK');
    expect(categoryTiles(root)[0]!.className).toBe('category-tile selected protected'); // selected, for K; never trashed
    image(2).click();
    press('k');
    await vi.waitFor(() => expect(categoryTiles(root)[2]!.className).toBe('category-tile kept protected')); // locked, as protected photos
    expect(categoryTiles(root)[2]!.querySelector('.tile-note')!.textContent).toBe('Kept by you');
    expect(categoryTiles(root)[1]!.querySelector('.tile-note')).toBeNull();
    await pageBarShows(root, '3 photos · 1 protected · 1 kept', 0);
    image(2).click();
    press('k'); // no longer kept
    await pageBarShows(root, '3 photos · 1 protected', 1);
    // Selected only: the plain outline. Space marks it for the trash: framed in red with "Trash" on it (the user, 2026-12-07).
    expect(categoryTiles(root)[2]!.className).toBe('category-tile selected');
    const markBox = () => root.querySelector<HTMLElement>('.categories:not([hidden]) .category-bar [role="checkbox"]')!;
    expect(markBox().className).toBe('mark-box none'); // Space's checkbox: shown and empty
    expect(markBox().getAttribute('aria-checked')).toBe('false');
    press(' ');
    await pageBarShows(root, '3 photos · 1 protected', 1, 1);
    expect(markBox().getAttribute('aria-checked')).toBe('true');
    expect(categoryTiles(root)[2]!.className).toBe('category-tile selected trash');
    expect(categoryTiles(root)[2]!.querySelector('.tile-note')!.textContent).toBe('Trash');
    image(1).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); // a range
    await pageBarShows(root, '3 photos · 1 protected', 2, 1);
    root.querySelector<HTMLElement>('.categories:not([hidden]) .category-head h2')!.click(); // blank space clears the selection, not the marks
    await pageBarShows(root, '3 photos · 1 protected', 0, 1);
    expect(markBox().className).toBe('mark-box away'); // nothing selected: not shown, but keeps its place
    press('a'); // every photo that can be trashed
    await pageBarShows(root, '3 photos · 1 protected', 2, 1);
    expect(markBox().getAttribute('aria-checked')).toBe('mixed'); // half ticked: one of them is marked
    markBox().click(); // as Space: marks the other too
    await pageBarShows(root, '3 photos · 1 protected', 2, 2);
    expect(markBox().getAttribute('aria-checked')).toBe('true');

    press('d');
    await shows(root, 'Trash 2 photos from Receipts? They stay in Google Photos’ trash for 30 days');
    press('Escape');
    await vi.waitFor(() => expect(root.textContent).not.toContain('Trash 2 photos'));
    expect(await decisions()).toEqual([]);
    press('d');
    await shows(root, 'Enter · Trash');
    press('Enter');
    await vi.waitFor(async () => expect(await decisions()).toMatchObject([{ kind: 'APPROVED', groupId: expect.stringMatching(/^category:receipts:/), items: [{ mediaKey: 'lib-1' }, { mediaKey: 'lib-2' }] }]));
    expect(requests('app-wake-engine')).toHaveLength(1); // the background page sends them
    await shows(root, 'Moved 2 photos from Receipts to the trash.');
    // Behind the page's history icon too, with its Restore.
    await vi.waitFor(() => expect(root.querySelector('.categories:not([hidden]) .category-head .history-button[aria-label="Trashed from here"]')).not.toBeNull());
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(1));

    // Duplicates: the burst's photos are in the trash queue, so its group is gone.
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(dupTiles(root)).toHaveLength(0), { timeout: 3_000 });
    await click(root.querySelector<HTMLElement>('nav.tabs .page-tabs')!, 'Receipts'); // straight back to its page
    await click(root, 'Undo');
    await vi.waitFor(async () => expect(await decisions()).toEqual([]));
    await shows(root, 'Undone:');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3)); // back on the page still open
    // The banner's × closes it.
    root.querySelector<HTMLElement>('.categories:not([hidden]) .banner.tone-positive .message-close')!.click();
    await vi.waitFor(() => expect(root.textContent).not.toContain('Undone:'));
    expect(categoryTiles(root)).toHaveLength(3);
    // The other tabs follow the undo too.
    await click(root, 'Duplicates');
    await vi.waitFor(() => expect(labels(root)).toEqual(['KEEP · protected (favourite)', 'TRASH', 'TRASH']), { timeout: 3_000 });
  });

  it('a trashing is behind the history icon at the top right, on its page and on the list, where Restore brings it back', async () => {
    const root = await categoriesShown();
    const listHistory = () => root.querySelector<HTMLElement>('.categories:not([hidden]) .category-list .history-button');
    expect(listHistory()).toBeNull(); // nothing trashed yet: no icon
    await click(root, '▸A few more');
    await click(root, '▸Receipts');
    await click(root, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(3));
    press('a');
    press(' ');
    press('d');
    press('Enter');
    await shows(root, 'Moved 2 photos from Receipts to the trash.');
    // On the page: an icon with how many trashings can be restored, its list closed until clicked.
    const pageHead = () => root.querySelector<HTMLElement>('.categories:not([hidden]) .category-head')!;
    const pageHistory = () => pageHead().querySelector<HTMLElement>('.history-button');
    const panel = (within: HTMLElement) => within.querySelector<HTMLElement>('.history-panel');
    await vi.waitFor(() => expect(pageHistory()?.textContent).toBe('1'));
    expect(pageHistory()!.getAttribute('aria-label')).toBe('Trashed from here');
    expect(pageHistory()!.title).toBe('Trashed from here: 1 trashing · 2 photos can be restored');
    expect(panel(pageHead())).toBeNull();
    pageHistory()!.click();
    await vi.waitFor(() => expect(panel(pageHead())!.querySelector('.fold-history')!.textContent).toMatch(/^2 photos · .+ · restore until .+Restore$/));
    expect(panel(pageHead())!.querySelector('.history-panel-head')!.textContent).toBe('Trashed from here1 trashing · 2 photos can be restored×');
    // Esc closes it, and then leaves the page as it is.
    press('Escape');
    await vi.waitFor(() => expect(panel(pageHead())).toBeNull());
    press('Escape');
    press('ArrowRight'); // a later change drawn on screen means Esc was handled by then
    await vi.waitFor(() => expect(categoryTiles(root)[0]!.classList.contains('selected')).toBe(true));
    expect(categoryTiles(root)).toHaveLength(1);
    // The category's fold says how many are in the trash; its trashings are on the list's history icon, named after where they came from.
    [...root.querySelectorAll<HTMLElement>('nav.tabs button.tab')].find((b) => b.textContent!.includes('Clutter'))!.click();
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.querySelector('.fold-head')!.textContent).toContain('1 photo · 1 protected · 2 in the trash'));
    expect(fold(root, 'Receipts')!.querySelector('.history-panel, .fold-history')).toBeNull();
    const listPanel = () => panel(root.querySelector<HTMLElement>('.categories:not([hidden]) .category-list')!);
    expect(listHistory()!.getAttribute('aria-label')).toBe('Recently trashed');
    expect(listHistory()!.textContent).toBe('1');
    expect(listPanel()).toBeNull();
    listHistory()!.click();
    await vi.waitFor(() => expect(listPanel()!.querySelector('.fold-history')!.textContent).toMatch(/^Receipts · 2 photos · .+ · restore until .+Restore$/));
    expect(listPanel()!.querySelector('.fold-history li')!.classList.contains('muted')).toBe(false);
    await click(listPanel()!, 'Restore');
    await shows(root, 'Restored:');
    await vi.waitFor(async () => expect(await decisions()).toEqual([]));
    await vi.waitFor(() => expect(listPanel()!.querySelector('.fold-history')!.textContent).toContain('undone'));
    // A trashing that can't be restored any more is a quieter line than one with Restore; the icon has no number then.
    expect(listPanel()!.querySelector('.fold-history li')!.classList.contains('muted')).toBe(true);
    expect(listHistory()!.textContent).toBe('');
    await vi.waitFor(() => expect(fold(root, 'Receipts')!.querySelector('.fold-head')!.textContent).toContain('3 photos · 1 protected'));
    // × closes the list.
    listPanel()!.querySelector<HTMLElement>('button[aria-label="Close Recently trashed"]')!.click();
    await vi.waitFor(() => expect(listPanel()).toBeNull());
  });

  it('a keep page: nothing selected; arrows and Home/End move the selection, Shift extends it; A selects; Enter views large, Esc closes', async () => {
    const root = await categoriesShown();
    // The second section's "A few more".
    folds(root).filter((f) => f.querySelector(':scope > .fold-head strong')?.textContent === 'A few more')[1]!.querySelector<HTMLElement>('.fold-head')!.click();
    await click(root, '▸People');
    await click(root, 'Review');
    await vi.waitFor(() => expect(categoryTiles(root)).toHaveLength(2));
    await shows(root, 'Most people keep photos like these.');
    await pageBarShows(root, '2 photos', 0);
    const selected = () => categoryTiles(root).map((t) => t.classList.contains('selected'));
    press(' '); // nothing selected: says what to do
    await shows(root, 'Select photos first, then press Space to mark them for the trash.');
    root.querySelector<HTMLElement>('.categories:not([hidden]) .toast .message-close')!.click(); // its × closes it at once
    await vi.waitFor(() => expect(root.querySelector('.categories:not([hidden]) .toast')).toBeNull());
    press('ArrowRight'); // nothing selected: the first press selects the first photo
    await vi.waitFor(() => expect(selected()).toEqual([true, false]));
    press('ArrowRight');
    await vi.waitFor(() => expect(selected()).toEqual([false, true]));
    press('Home');
    await vi.waitFor(() => expect(selected()).toEqual([true, false]));
    press('ArrowRight', window, { shiftKey: true });
    await pageBarShows(root, '2 photos', 2);
    press('a');
    await pageBarShows(root, '2 photos', 0);
    press('a');
    await pageBarShows(root, '2 photos', 2);
    press('End');
    await vi.waitFor(() => expect(selected()).toEqual([false, true]));
    press('Enter');
    await vi.waitFor(() => expect(root.querySelector('.viewer')).toBeTruthy());
    expect(root.querySelector('.viewer-info')!.textContent).toContain('Not marked for the trash');
    press(' '); // Space in the viewer marks the photo shown
    await vi.waitFor(() => expect(root.querySelector('.viewer-info')!.textContent).toContain('Marked for the trash'));
    press('Escape');
    await vi.waitFor(() => expect(root.querySelector('.viewer')).toBeNull());
    await pageBarShows(root, '2 photos', 1, 1);
    press('-');
    press('+');
    root.querySelector<HTMLElement>('.categories:not([hidden]) .category-head h2')!.click();
    await pageBarShows(root, '2 photos', 0, 1);
    press('End');
    press(' '); // unmarked again
    await pageBarShows(root, '2 photos', 1, 0);
    press('d');
    await shows(root, 'Mark photos for the trash first: select them and press Space.');
  });
});

describe('the developer page for faces', () => {
  it('shows both picks of a group still to review, takes a judgement, and says it in the results', async () => {
    await scannedAndAnalysed(indexedDB, 0, null, false);
    const analysis = new IndexedDbAnalysisStore(indexedDB);
    // The sharpest of the burst looks down; the first photo looks at the camera.
    const face = (noseY: number) => ({ x: 0.2, y: 0.2, w: 0.2, h: 0.2, score: 0.95, cut: 0, marks: [0.3, 0.3, 0.4, 0.3, 0.35, noseY, 0.31, 0.4, 0.39, 0.4] });
    for (const [i, noseY] of [0.355, 0.39, 0.39].entries()) await analysis.saveFaces({ account: 'account-a', model: FACE_MODEL, mediaKey: mk(`lib-${i}`), faces: [face(noseY)] });
    window.history.replaceState(null, '', '/dev-faces.html?account=account-a');
    document.body.innerHTML = '<div id="root"></div>';
    await import('../../src/app/dev/faces');
    const root = document.getElementById('root')!;
    await shows(root, 'Same pick either way: 0 · different: 1', "Today's pick", 'level 0%', 'Face pick', 'level 100%');
    await click(root, 'Face pick is better');
    await shows(root, "Judged here, of 1 group still to review: face pick better 1, today's better 0, no difference 0");
    expect(root.querySelector('[aria-pressed="true"]')?.textContent).toBe('Face pick is better');
    await vi.waitFor(() => expect(root.querySelectorAll('img')).toHaveLength(2));
  });
});
