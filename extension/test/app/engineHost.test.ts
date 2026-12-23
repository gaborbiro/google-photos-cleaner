import { describe, expect, it, vi } from 'vitest';
import { offscreenEngine, tabEngine, type EngineTabs } from '../../src/app/background/engineHost';

const PAGE = 'moz-extension://photo-cleaner/engine.html';

/** Firefox's tabs, as engineHost.ts sees them. */
function fakeTabs(open: chrome.tabs.Tab[] = []) {
  let tabs = [...open];
  let nextId = 100;
  const api = {
    query: vi.fn(async ({ url }: chrome.tabs.QueryInfo) => tabs.filter((tab) => url === `${PAGE}*` && tab.url?.startsWith(PAGE))),
    create: vi.fn(async ({ url, pinned }: chrome.tabs.CreateProperties) => {
      const tab = { id: nextId++, url, pinned, active: false } as chrome.tabs.Tab;
      tabs.push(tab);
      return tab;
    }),
    remove: vi.fn(async (ids: number | number[]) => { tabs = tabs.filter((tab) => ![ids].flat().includes(tab.id!)); }),
  } satisfies EngineTabs;
  return { api, open: () => tabs };
}

describe('the background page in a tab (Firefox)', () => {
  it('opens one pinned tab behind the others; open again while it runs does nothing', async () => {
    const tabs = fakeTabs([{ id: 1, url: 'https://photos.google.com/' } as chrome.tabs.Tab]);
    const engine = tabEngine(tabs.api, PAGE);
    expect(await engine.running()).toBe(false);
    await engine.open();
    await engine.open();
    expect(tabs.api.create).toHaveBeenCalledExactlyOnceWith({ url: PAGE, active: false, pinned: true });
    expect(await engine.running()).toBe(true);
  });

  it('a tab Firefox unloaded is not running: it is closed and replaced', async () => {
    const tabs = fakeTabs([{ id: 7, url: PAGE, discarded: true } as chrome.tabs.Tab]);
    const engine = tabEngine(tabs.api, PAGE);
    expect(await engine.running()).toBe(false);
    await engine.open();
    expect(tabs.open().map((tab) => tab.id)).toEqual([100]);
    expect(engine.closedFromOutside(7)).toBe(false);
  });

  it('closes every engine tab, also one with a query in its address, and leaves the others', async () => {
    const tabs = fakeTabs([{ id: 7, url: `${PAGE}?x` } as chrome.tabs.Tab, { id: 1, url: 'https://photos.google.com/' } as chrome.tabs.Tab]);
    const engine = tabEngine(tabs.api, PAGE);
    await engine.close();
    expect(tabs.open().map((tab) => tab.id)).toEqual([1]);
    await engine.close();
    expect(tabs.api.remove).toHaveBeenCalledOnce();
  });

  it('tells a tab the user closed from one it closed itself, and from other tabs', async () => {
    const tabs = fakeTabs();
    const engine = tabEngine(tabs.api, PAGE);
    await engine.open();
    await engine.close();
    expect(engine.closedFromOutside(100)).toBe(false);
    await engine.open();
    expect(engine.closedFromOutside(101)).toBe(true);
    expect(engine.closedFromOutside(101)).toBe(false);
    expect(engine.closedFromOutside(5)).toBe(false);
  });
});

describe('the background page as an offscreen document (Chrome)', () => {
  it('opens, checks and closes the document, which has no tab', async () => {
    const offscreen = {
      hasDocument: vi.fn().mockResolvedValue(true),
      createDocument: vi.fn().mockResolvedValue(undefined),
      closeDocument: vi.fn().mockResolvedValue(undefined),
      Reason: { WORKERS: 'WORKERS' },
    } as unknown as typeof chrome.offscreen;
    const engine = offscreenEngine(offscreen);
    await engine.open();
    expect(offscreen.createDocument).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: 'engine.html', reasons: ['WORKERS'] }));
    expect(await engine.running()).toBe(true);
    await engine.close();
    expect(offscreen.closeDocument).toHaveBeenCalledOnce();
    expect(engine.closedFromOutside(3)).toBe(false);
  });
});
