// Where the background page (engine.html: scans and AI) runs. Chrome keeps it in an offscreen document, hidden and
// independent of any tab. Firefox has no offscreen documents, so there it is a tab of its own: pinned, opened in the
// background, closed again when the work is done. Either way it holds no state of its own: everything is saved as
// it goes, so a page that goes away (the user closed its tab, Firefox unloaded it) is replaced by a new one that
// carries on from the saved positions.

import { BROWSER } from '../shared/version';

export const ENGINE_PAGE = 'engine.html';

export interface EngineHost {
  /** Whether the background page is open and loaded. */
  running(): Promise<boolean>;
  /** Opens the background page. A second open while one is open is refused (offscreen) or not done (tab). */
  open(): Promise<void>;
  /** Closes the background page, if open. */
  close(): Promise<void>;
  /**
   * Whether tab [tabId], just closed, was the background page's tab and closed by someone else (the user):
   * then its work stopped. Always false for the offscreen document, which has no tab.
   */
  closedFromOutside(tabId: number): boolean;
}

/** Chrome: an offscreen document. */
export function offscreenEngine(offscreen: typeof chrome.offscreen): EngineHost {
  return {
    running: () => offscreen.hasDocument(),
    open: () => offscreen.createDocument({
      url: ENGINE_PAGE,
      reasons: [offscreen.Reason.WORKERS],
      justification: 'Runs long scans in the background, independent of open tabs.',
    }),
    close: () => offscreen.closeDocument(),
    closedFromOutside: () => false,
  };
}

/** The parts of the tabs API the engine's tab needs. */
export interface EngineTabs {
  query(query: chrome.tabs.QueryInfo): Promise<chrome.tabs.Tab[]>;
  create(properties: chrome.tabs.CreateProperties): Promise<chrome.tabs.Tab>;
  remove(tabIds: number | number[]): Promise<void>;
}

/**
 * Firefox: a pinned tab, opened in the background. [pageUrl] is the engine page's full address. The tab is found
 * by its address: Firefox always lets an extension see its own pages' addresses, without the "tabs" permission
 * (Extension.sys.mjs adds moz-extension://<id>/* to its allowed origins). A tab Firefox unloaded (discarded, also
 * after a restart restores the pinned tab without loading it) runs nothing: it is closed and replaced.
 */
export function tabEngine(tabs: EngineTabs, pageUrl: string): EngineHost {
  /** Tabs this service worker is closing itself, so their closing is not the user's. */
  const closing = new Set<number>();
  /** The engine tabs seen since this service worker started. */
  const known = new Set<number>();
  const engineTabs = async (): Promise<chrome.tabs.Tab[]> => {
    const found = (await tabs.query({ url: `${pageUrl}*` })).filter((tab) => tab.id !== undefined);
    for (const tab of found) known.add(tab.id!);
    return found;
  };
  const remove = async (ids: number[]): Promise<void> => {
    if (ids.length === 0) return;
    for (const id of ids) closing.add(id);
    await tabs.remove(ids);
  };
  return {
    running: async () => (await engineTabs()).some((tab) => !tab.discarded),
    open: async () => {
      const found = await engineTabs();
      if (found.some((tab) => !tab.discarded)) return;
      await remove(found.map((tab) => tab.id!));
      const tab = await tabs.create({ url: pageUrl, active: false, pinned: true });
      if (tab.id !== undefined) known.add(tab.id);
    },
    close: async () => remove((await engineTabs()).map((tab) => tab.id!)),
    closedFromOutside: (tabId) => {
      const ours = closing.delete(tabId);
      const engine = known.delete(tabId);
      return engine && !ours;
    },
  };
}

/** This build's background page host. */
export function engineHost(): EngineHost {
  return BROWSER === 'firefox' ? tabEngine(chrome.tabs, chrome.runtime.getURL(ENGINE_PAGE)) : offscreenEngine(chrome.offscreen);
}
