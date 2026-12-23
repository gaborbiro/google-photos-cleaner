// Service worker of the app extension. Chrome stops it after ~30 s idle, so it holds no
// state: it starts and stops the background page (which does the work), talks to the
// Photos tabs, and opens the app's tabs. Job state lives in the job store.

import { isOpResult, isReadOp, isWriteOp, type OpError, type OpResult, type PageOp, type TabCommand } from '../../shared/protocol';
import { UsageSender } from '../shared/usageSender';
import { IndexedDbUsageStore } from '../shared/usageStore';
import type { UsageState } from '../shared/usageStore';
import { UsageLaunches } from '../shared/usageLaunches';
import { IndexedDbReviewStore } from '../duplicates/reviewStore';
import { freezeBucket, setupStateOf, USAGE_CONFIG } from '../shared/usage';
import { bindUsageEmitter, emitUsage } from '../shared/usageClient';
import { reportedFailureReason } from '../shared/failureReason';
import { checkForNewPhotosOnOpen, pauseRunningJobs, resumeWaitingForPhotos } from '../shared/actions';
import { CHANGES_CHANNEL } from '../shared/constants';
import { eraseAiData, eraseAllData } from '../shared/erase';
import { plainMessage } from '../shared/errors';
import { ACCOUNT_CHECK, INCOMPATIBLE_TEXT, isIncompatible, logGoogleProblem, tabProblem } from '../shared/googleProblems';
import { SIGNED_OUT_OR_CHANGED_TEXT, TAB_NOT_RESPONDING } from '../scan/source';
import { ENGINE_CLOSED_TEXT, ENGINE_FAILED_TEXT } from '../shared/job';
import { keepProblemsHere, problemsSaved, recordFreeze, recordUnexpectedReport } from '../shared/problemLog';
import { HEARTBEAT_PORT, libraryPhotosFrom } from '../shared/pageWatch';
import { aboutPhotos, hasSiteAccess, NO_SITE_ACCESS, NO_SITE_ACCESS_TEXT } from '../shared/siteAccess';
import { checkedBeat, FreezeWatch, TICK_MS, type HeartbeatFreeze } from './freezeWatch';
import { engineHost } from './engineHost';
import { BROWSER } from '../shared/version';
import { IndexedDbJobStore } from '../shared/store';
import { isAppRequest, isMalformedAppRequest, markScanning, reviewUrl, SHOW_EMBEDDING_STATS, type AccountAnswer, type AppRequest, type ReviewTab } from '../shared/messages';

const PHOTOS_URL = 'https://photos.google.com/';
const STATS_MENU_ID = 'photo-cleaner-stats-for-nerds';
const store = new IndexedDbJobStore();
const review = new IndexedDbReviewStore();
const usageStore = new IndexedDbUsageStore();
const usage = new UsageSender(usageStore, USAGE_CONFIG);
const usageLaunches = new UsageLaunches((input) => { void usage.record(input); }, (surface) => {
  if (USAGE_CONFIG) void chrome.runtime.sendMessage({ kind: 'usage-probe', surface }).catch(unlessNoPageOpen('the usage probe'));
});
let usageContext: UsageState | null = null;
if (USAGE_CONFIG) {
  void usageStore.get().then((state) => { usageContext = state; }, (error: unknown) => {
    // Until it can be read, nothing is recorded (as before an answer).
    console.warn('Photo Cleaner: could not read the usage settings', error);
  });
}
bindUsageEmitter((event, receipt) => {
  // Before an answer the sender keeps the event on this computer; after a no, nothing.
  if (!USAGE_CONFIG || !usageContext || usageContext.answer === 'no') return;
  usageLaunches.record({ event, receipt, epoch: usageContext.epoch, atMs: Date.now() });
});
keepProblemsHere();

async function photosTabs(): Promise<chrome.tabs.Tab[]> {
  const tabs = await chrome.tabs.query({ url: `${PHOTOS_URL}*` });
  return tabs.sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
}

/** Puts the page script and relay into a Photos tab opened before this extension started; both run once. */
async function injectInto(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['page.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

/** Chrome's words when nothing listens (in a tab, or no extension page open): the message never arrived. */
function neverArrived(error: unknown): boolean {
  return error instanceof Error && error.message.includes('Receiving end does not exist');
}

/** For a message to the extension's own pages: none being open is expected; any other failure is logged. */
function unlessNoPageOpen(what: string): (error: unknown) => void {
  return (error) => {
    if (!neverArrived(error)) console.warn(`Photo Cleaner: ${what} could not be sent`, error);
  };
}

/** Tells every open Photo Cleaner page that something changed ([kind]: 'erased', 'ai-erased', 'usage-changed'). */
function announce(kind: string): void {
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage({ kind });
  channel.close();
}

/** Whether [sender] is one of the extension's own [pages] (e.g. 'popup.html'), whatever follows its path. */
function sentFrom(sender: chrome.runtime.MessageSender, pages: readonly string[]): boolean {
  const path = sender.url?.split('?')[0].split('#')[0];
  return pages.some((page) => path === chrome.runtime.getURL(page));
}

/**
 * Runs [message] in Photos tab [tabId]. A tab opened before the extension started has nothing listening
 * until the scripts are put in: a failed read is sent again once they are. A trash or restore is sent
 * again only when Chrome says it never arrived; any other failure (the tab closed or reloaded
 * mid-request) throws, as it may have reached Google already, and is never sent twice.
 */
async function sendToTab(tabId: number, message: TabCommand): Promise<OpResult> {
  let reply: unknown;
  try {
    reply = await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    if (isWriteOp(message.op) && !neverArrived(error)) throw error;
    console.info(`Photo Cleaner: no answer from a Google Photos tab to "${message.op}"; putting the page script in and asking again`, error);
    await injectInto(tabId);
    reply = await chrome.tabs.sendMessage(tabId, message);
  }
  if (isOpResult(reply)) return reply;
  // The relay always answers a result: anything else means the tab's scripts are out of step with this worker.
  return { ok: false, error: { kind: 'PROTOCOL', message: `The Google Photos tab gave an answer to "${message.op}" that could not be read` } };
}

/** The account in a Photos tab's answer to `status`; a failure, or an answer that doesn't say, as an error. */
function readStatus(result: OpResult): { fingerprint: string; email: string | null } | { failure: OpError } {
  if (!result.ok) return { failure: result.error };
  const data = result.data as { accountFingerprint?: unknown; accountEmail?: unknown } | null;
  if (typeof data !== 'object' || data === null || typeof data.accountFingerprint !== 'string' ||
    (data.accountEmail !== undefined && typeof data.accountEmail !== 'string')) {
    return { failure: { kind: 'PROTOCOL', message: 'The Google Photos tab did not say which account is signed in' } };
  }
  return { fingerprint: data.accountFingerprint, email: data.accountEmail ?? null };
}

/** How long a Photos tab has to say which account it is signed in to, so the popup never waits on a frozen tab. */
const ACCOUNT_CHECK_MS = 5_000;

/** A tab that gave no answer within a time limit. */
class TabSilent extends Error {}

/** [work]'s result, or a [TabSilent] failure once [ms] have passed without one. */
function timeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TabSilent(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * The account [tab] is signed in to. [answered] tells a tab that answered but couldn't say (signed out,
 * Google changed something) from one that is asleep or didn't answer in time.
 */
async function askAccount(tab: chrome.tabs.Tab): Promise<{ answer: AccountAnswer; answered: boolean }> {
  const tabId = tab.id ?? null;
  if (tab.discarded) return { answer: { account: null, problem: 'The Google Photos tab is asleep; click on it to wake it.', photosTabOpen: true }, answered: false };
  let result: OpResult;
  try {
    if (tabId === null) throw new Error('the tab has no id');
    result = await timeLimit(sendToTab(tabId, { kind: 'pc-command', op: 'status', params: {} }), ACCOUNT_CHECK_MS);
  } catch (error) {
    console.warn('Photo Cleaner: a Google Photos tab did not answer the account check', error);
    return { answer: { account: null, problem: 'The Google Photos tab is not responding; reload it.', photosTabOpen: true }, answered: false };
  }
  const status = readStatus(result);
  if ('failure' in status) return { answer: { account: null, problem: accountProblem(tabId, status.failure), photosTabOpen: true }, answered: true };
  loggedAccountProblems.delete(tabId);
  return { answer: { account: status, problem: null, photosTabOpen: true }, answered: true };
}

/**
 * Which account is signed in: in [tab] when it is a Photos tab (one that has just loaded), else in the first open Photos tab
 * that can say (active first, then most recently used). Every tab is asked at once, so one that doesn't
 * answer costs the time limit once. Without an account, why: a tab that answered gives the reason
 * (signed out…), before one that is asleep or not responding.
 */
async function accountOf(tab?: chrome.tabs.Tab): Promise<AccountAnswer> {
  // Without the access Chrome hides which tabs are Google Photos, so this comes first: not "no tab is open".
  if (!(await hasSiteAccess())) return { account: null, problem: NO_SITE_ACCESS_TEXT, photosTabOpen: null, noSiteAccess: true };
  const tabs = tab?.url?.startsWith(PHOTOS_URL) ? [tab] : await photosTabs();
  if (tabs.length === 0) return { account: null, problem: 'No Google Photos tab is open.', photosTabOpen: false };
  const asked = tabs.map(askAccount);
  let reason: { answer: AccountAnswer; answered: boolean } | null = null;
  for (const pending of asked) {
    const found = await pending;
    if (found.answer.account) return found.answer;
    if (reason === null || (found.answered && !reason.answered)) reason = found;
  }
  if (reason === null) throw new Error('No Photos tab was asked which account is signed in');
  return reason.answer;
}

/**
 * The problem last logged for each Photos tab's account check. The open pages ask every 5 seconds, so a tab stuck
 * on one problem is logged (and counted in usage statistics) once, not on every check, until its answer changes
 * (2026-12-21: one open page sent 104 `feature_failed` in an hour, and pushed everything else out of the problem log).
 * Only for as long as this worker runs: after Chrome restarts it, a problem still there is logged once more.
 */
const loggedAccountProblems = new Map<number | null, string>();

/**
 * What the popup says when Photos tab [tabId] couldn't say which account is signed in. A sign-out the page
 * plainly shows is said as one; the rest is logged, once while it lasts, and a sign-out that may be Google's change
 * says both (page/rpc.ts).
 */
function accountProblem(tabId: number | null, error: OpError): string {
  if (error.kind === 'SESSION' && !error.maybeGoogleChange) {
    loggedAccountProblems.delete(tabId);
    return 'Google Photos is signed out in this tab.';
  }
  const seen = [error.kind, error.maybeGoogleChange === true, error.rpcCode ?? '', error.httpStatus ?? '', error.message].join('|');
  if (loggedAccountProblems.get(tabId) !== seen) {
    loggedAccountProblems.set(tabId, seen);
    logGoogleProblem(ACCOUNT_CHECK, error);
  }
  if (error.kind === 'SESSION') return SIGNED_OUT_OR_CHANGED_TEXT;
  if (isIncompatible(error.kind)) return INCOMPATIBLE_TEXT;
  return 'Google Photos is not answering right now. Reload the Google Photos tab, or try again in a minute.';
}

// --- running a scan's requests in the right account's tab ---

/** Which account each Photos tab was last seen signed in to; rebuilt as needed (this worker restarts often). */
const tabAccounts = new Map<number, string>();
const RELOAD_TIMEOUT_MS = 30_000;

/**
 * How long a scan's or analysis's read may wait for a Photos tab. The tab's relay has its own limit (90 s,
 * content/relay.ts) for a page script that runs but is slow; this one is for a tab the browser froze (Edge's
 * sleeping tabs, Efficiency mode), where the relay's timer does not run either and a read would wait forever:
 * an analysis stalled until Google Photos was reloaded by hand (2026-12-10).
 */
export const TAB_READ_LIMIT_MS = 120_000;
/** How long the account check before each request may wait: a tab that runs answers it at once. */
export const TAB_STATUS_LIMIT_MS = 30_000;

/** The reload under way in each tab, so the requests that found it frozen together reload it once. */
const reloading = new Map<number, Promise<void>>();
/** How many times each tab was reloaded here: a request sent before the latest reload needn't reload it again. */
const reloads = new Map<number, number>();

/** Once tab [tabId], now loading, has loaded, or after [RELOAD_TIMEOUT_MS]. */
function loaded(tabId: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      // Asked all the same: a tab still loading then does not answer, and says so.
      console.warn(`Photo Cleaner: a Google Photos tab did not finish loading within ${RELOAD_TIMEOUT_MS} ms`);
      done();
    }, RELOAD_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    function listener(id: number, info: chrome.tabs.OnUpdatedInfo) {
      if (id === tabId && info.status === 'complete') done();
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

/** Reloads tab [tabId] and waits for it to load, or [RELOAD_TIMEOUT_MS]. A sleeping or frozen tab runs its scripts again. */
function reload(tabId: number): Promise<void> {
  const under = reloading.get(tabId);
  if (under) return under;
  reloads.set(tabId, (reloads.get(tabId) ?? 0) + 1);
  const isLoaded = loaded(tabId);
  const reloaded = chrome.tabs.reload(tabId).then(() => isLoaded).finally(() => reloading.delete(tabId));
  reloading.set(tabId, reloaded);
  return reloaded;
}

/** Chrome puts background tabs to sleep (Memory Saver); a sleeping tab runs no scripts until reloaded. */
async function wake(tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.discarded || tab.id === undefined) return;
  await reload(tab.id);
}

/**
 * [command]'s answer from tab [tabId] within [limitMs]. A tab that gives none is frozen: it is reloaded and asked
 * once more, and if it still gives none, [TabSilent]. Only for reads, which may safely be sent twice.
 */
async function askThawing(tabId: number, command: TabCommand, limitMs: number): Promise<OpResult> {
  const reloadsBefore = reloads.get(tabId) ?? 0;
  try {
    return await timeLimit(sendToTab(tabId, command), limitMs);
  } catch (error) {
    if (!(error instanceof TabSilent)) throw error;
    if ((reloads.get(tabId) ?? 0) === reloadsBefore) {
      console.warn(`Photo Cleaner: a Google Photos tab gave no answer to "${command.op}" within ${limitMs / 1000} s; reloading it`);
      await reload(tabId);
    } else {
      // Another request found the tab frozen and reloaded it since this one was sent: only sent again.
      await reloading.get(tabId);
    }
    return await timeLimit(sendToTab(tabId, command), limitMs);
  }
}

/** Photos tabs kept awake since this service worker started; after a restart each is set again, which is harmless. */
const keptAwake = new Set<number>();

/**
 * While the background page works in [tabId], Chrome may not put the tab to sleep (Memory Saver, low memory),
 * until [letPhotosTabsSleep]. Chrome may still freeze it ([askThawing]), and the user may still close it. If Chrome
 * refuses, the work goes on: a tab that falls asleep is woken ([wake]).
 */
async function keepAwake(tabId: number): Promise<void> {
  if (keptAwake.has(tabId)) return;
  try {
    await chrome.tabs.update(tabId, { autoDiscardable: false });
    keptAwake.add(tabId);
  } catch (error) {
    console.warn('Photo Cleaner: could not keep the Google Photos tab awake', error);
  }
}

/**
 * The work is done: Photos tabs may sleep again, as Chrome and the user's Memory Saver choose. Every Photos tab
 * kept awake is let go, also those kept before the service worker restarted, which it no longer remembers.
 */
async function letPhotosTabsSleep(): Promise<void> {
  keptAwake.clear();
  const awake = (await photosTabs()).filter((tab) => tab.id !== undefined && tab.autoDiscardable === false);
  await Promise.all(awake.map((tab) => chrome.tabs.update(tab.id!, { autoDiscardable: true }).catch((error: unknown) => {
    console.warn('Photo Cleaner: could not let a Google Photos tab sleep again', error);
  })));
}

/**
 * Keeps the computer from going to sleep by itself, or no longer. The screen may still turn off. Chrome holds the
 * request for the extension, also while this service worker is stopped, until it is released or Chrome closes.
 * Firefox has nothing like it: there the computer sleeps as it is set to.
 */
function keepComputerAwake(on: boolean): void {
  if (BROWSER === 'firefox') return;
  if (on) chrome.power.requestKeepAwake('system');
  else chrome.power.releaseKeepAwake();
}

/** The account [tab] is signed in to; its failed account check; or null when the tab did not answer at all. */
async function statusOf(tab: chrome.tabs.Tab): Promise<{ fingerprint: string } | { failure: OpError } | null> {
  if (tab.id === undefined) return null;
  try {
    await wake(tab);
    const status = readStatus(await askThawing(tab.id, { kind: 'pc-command', op: 'status', params: {} }, TAB_STATUS_LIMIT_MS));
    if ('failure' in status) {
      tabAccounts.delete(tab.id);
      return status;
    }
    tabAccounts.set(tab.id, status.fingerprint);
    return { fingerprint: status.fingerprint };
  } catch (error) {
    console.warn('Photo Cleaner: a Google Photos tab did not answer', error);
    tabAccounts.delete(tab.id);
    // Open but silent even after a reload: said as such, not as a closed tab.
    return error instanceof TabSilent ? { failure: TAB_NOT_RESPONDING } : null;
  }
}

/**
 * A Photos tab signed in to [account]: the one used last time if it still is, otherwise the first that is.
 * Without one, why (see [tabProblem]): a scan then says Google changed something, or that it is signed
 * out, rather than asking for a Google Photos tab that is already open.
 */
async function tabFor(account: string): Promise<{ tabId: number } | { failure: OpError }> {
  if (!(await hasSiteAccess())) return { failure: NO_SITE_ACCESS };
  const tabs = await photosTabs();
  const known = tabs.find((t) => t.id !== undefined && tabAccounts.get(t.id) === account);
  const failures: OpError[] = [];
  for (const tab of known ? [known, ...tabs.filter((t) => t !== known)] : tabs) {
    const answer = await statusOf(tab);
    if (answer && 'fingerprint' in answer && answer.fingerprint === account) return { tabId: tab.id! };
    if (answer && 'failure' in answer) failures.push(answer.failure);
  }
  return { failure: tabProblem(failures) };
}

/**
 * [op] in a Photos tab signed in to [account]. Always answers a result: a tab that stopped answering is
 * a passing failure (TRANSIENT). For a trash or restore that leaves it unknown whether Google got the
 * request; the trash queue reads the trash back to find out, and never has it sent twice here. A read that
 * gets no answer at all in [TAB_READ_LIMIT_MS] finds the tab frozen: it is reloaded and the read sent again,
 * and a tab still silent after that is [TAB_NOT_RESPONDING], which a scan or analysis waits out like a closed tab.
 */
async function runOp(account: string, op: PageOp, params: Record<string, unknown>): Promise<OpResult> {
  const command: TabCommand = { kind: 'pc-command', op, params };
  try {
    const found = await tabFor(account);
    if ('failure' in found) return { ok: false, error: found.failure };
    const { tabId } = found;
    await keepAwake(tabId);
    let result: OpResult;
    if (isReadOp(op)) {
      try {
        result = await askThawing(tabId, command, TAB_READ_LIMIT_MS);
      } catch (error) {
        if (!(error instanceof TabSilent)) throw error;
        console.warn(`Photo Cleaner: a Google Photos tab gave no answer to "${op}", even after it was reloaded`);
        return { ok: false, error: TAB_NOT_RESPONDING };
      }
    } else {
      // A trash or restore gets no time limit here: the tab may still send it once it thaws, and the trash
      // queue must not take it for one that failed.
      result = await sendToTab(tabId, command);
    }
    // A read in a tab that went to sleep mid-scan: one more try after waking it. Not a write: the page
    // script may have sent it to Google before the tab stopped answering (TRANSIENT after its time limit).
    if (!result.ok && isReadOp(op) && (result.error.kind === 'NO_PHOTOS_TAB' || result.error.kind === 'TRANSIENT')) {
      let tab: chrome.tabs.Tab;
      try {
        tab = await chrome.tabs.get(tabId);
      } catch (error) {
        console.warn('Photo Cleaner: the Google Photos tab closed during a request', error);
        return result;
      }
      if (tab.discarded) {
        await wake(tab);
        return await timeLimit(sendToTab(tabId, command), TAB_READ_LIMIT_MS);
      }
    }
    return result;
  } catch (error) {
    console.warn(`Photo Cleaner: a Google Photos tab stopped answering "${op}"`, error);
    return { ok: false, error: { kind: 'TRANSIENT', message: 'The Google Photos tab stopped answering' } };
  }
}

// --- the background page (an offscreen document in Chrome, a pinned tab in Firefox: engineHost.ts) ---

const engine = engineHost();

async function engineRunning(): Promise<boolean> {
  return engine.running();
}

/** While the AI data is being erased, the background page stays closed, so nothing is written meanwhile. */
let erasingAiData = false;

async function wakeEngine(): Promise<void> {
  if (erasingAiData) {
    console.info('Photo Cleaner: the background page waits while the AI data is erased');
    return;
  }
  if (await engineRunning()) return;
  try {
    await engine.open();
  } catch (error) {
    // Two wake-ups can race; a second document is refused, and one is all we need.
    if (!(await engineRunning())) throw error;
  }
}

async function wakeEngineIfWorkLeft(): Promise<void> {
  const jobs = await store.all();
  if (jobs.some((job) => job.status === 'running') || (await review.trashWorkAccounts()).length > 0) await wakeEngine();
}

/**
 * An error nobody caught in the background page (from engine/guard.ts) goes to the problem log. If
 * the page never got going, its jobs would wait for it forever: they pause, saying so, and the page
 * is closed, so that Resume starts a new one.
 */
async function engineError(started: boolean, message: string, stack: string | null): Promise<void> {
  emitUsage({ name: 'feature_failed', params: { feature: 'engine', reason: started ? reportedFailureReason(message) : 'not_started' } });
  console.error(`Photo Cleaner: ${started ? 'an error in the background page' : 'the background page could not start'}`, message);
  recordUnexpectedReport(started ? 'background page: error' : 'background page: could not start', message, stack);
  if (!started) {
    await pauseRunningJobs(store, ENGINE_FAILED_TEXT, Date.now());
    await closeEngine();
  }
  await problemsSaved();
}

/**
 * The background page stopped responding (the user pressed Restart), or its AI failed on the graphics
 * card (it asks itself): a new one carries on from the saved positions.
 */
async function restartEngine(): Promise<void> {
  console.warn('Photo Cleaner: restarting the background page');
  if (await engineRunning()) await engine.close();
  keepComputerAwake(false); // the new page asks for it again
  await wakeEngine();
}

async function closeEngineIfIdle(): Promise<void> {
  const jobs = await store.all();
  const trashWork = await review.trashWorkAccounts();
  if (!jobs.some((job) => job.status === 'running') && trashWork.length === 0) await closeEngine();
}

/** Closes the background page, if open, and lets the computer and the Photos tabs it kept awake sleep again. */
async function closeEngine(): Promise<void> {
  if (await engineRunning()) await engine.close();
  keepComputerAwake(false);
  await letPhotosTabsSleep();
}

/** A Photos tab signed in to [account] answered: jobs that paused for want of one carry on. */
async function carryOn(account: string): Promise<void> {
  if (await resumeWaitingForPhotos(store, account, Date.now())) {
    console.info('Photo Cleaner: Google Photos is back for a waiting account; carrying on');
    await wakeEngine();
  }
}

const READY_ATTEMPTS = 3;
const READY_RETRY_MS = 2_000;

/**
 * A Photos page has just loaded. Google's page may not be able to say which account it is signed in
 * to straight away, so it is asked a few times, briefly, before giving up (the open pages ask again later). Answers whether it could say.
 */
async function photosReady(tab: chrome.tabs.Tab | undefined): Promise<boolean> {
  for (let attempt = 1; attempt <= READY_ATTEMPTS; attempt++) {
    const answer = await accountOf(tab);
    if (answer.account) {
      await carryOn(answer.account.fingerprint);
      return true;
    }
    console.info(`Photo Cleaner: a Photos page loaded but its account is not known yet (${answer.problem}); attempt ${attempt} of ${READY_ATTEMPTS}`);
    if (attempt < READY_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, READY_RETRY_MS));
  }
  return false;
}

/**
 * Erases everything saved, as uninstalling would: the background page stops first (so nothing is
 * written meanwhile), then the data goes, then every open Photo Cleaner page reloads empty.
 */
async function eraseAll(): Promise<{ ok: true }> {
  usageLaunches.clear();
  usageContext = null;
  usage.stop();
  await closeEngine();
  tabAccounts.clear();
  await eraseAllData();
  announce('erased');
  console.info('Photo Cleaner: all saved data erased');
  return { ok: true };
}

/**
 * Erases the AI data, keeping the user's choices (shared/erase.ts eraseAiData). The background page stops first and
 * can't be started meanwhile, so a scan or analysis under way stops and writes nothing more (its job goes with the
 * data); then every open Photo Cleaner page starts over, so none shows what is gone. Restores and queued trashing
 * carry on afterwards as after a browser restart: queued photos wait for a new scan (duplicates/trash.ts).
 */
async function eraseAi(): Promise<{ ok: true }> {
  erasingAiData = true;
  try {
    await closeEngine();
    tabAccounts.clear();
    await eraseAiData();
  } finally {
    erasingAiData = false;
  }
  announce('ai-erased');
  console.info('Photo Cleaner: the AI data was erased; choices kept');
  carryOnSavedWork();
  return { ok: true };
}

// --- tabs ---

/** Brings [tab] forward in its window, and the window to the front. */
async function bringForward(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) throw new Error('The tab to bring forward has no id');
  await chrome.tabs.update(tab.id, { active: true });
  if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
}

/**
 * Brings the best Photos tab forward, or opens one. For the popup ([stay]) a new tab opens behind it, as a popup closes
 * once another tab comes forward, and this one goes on to offer the scan. A tab that turns out to need the person
 * (Google asks them to sign in, or can't say who they are) comes forward after all.
 */
async function openPhotos(stay: boolean): Promise<true> {
  const open = (await photosTabs())[0];
  if (open) {
    await bringForward(open);
    return true;
  }
  const opened = await chrome.tabs.create({ url: PHOTOS_URL, active: !stay });
  if (!stay) return true;
  if (opened.id === undefined) throw new Error('The Google Photos tab has no id');
  await loaded(opened.id);
  const tab = await chrome.tabs.get(opened.id);
  // Sent on to Google's sign-in page: without the "tabs" permission, Chrome gives no address for it.
  if (!tab.url?.startsWith(PHOTOS_URL) || !(await photosReady(tab))) await bringForward(tab);
  return true;
}
/**
 * Opens the review tab on [tab], or brings the open one forward. For the account it already shows, only
 * the part after # changes: Chrome then switches its tab without a reload, keeping selections and place.
 * [tab] null: the tab last open there; a review tab already showing the account is only brought forward.
 */
async function openReview(account: string | null, tab: ReviewTab | null): Promise<void> {
  const base = chrome.runtime.getURL('review.html');
  const existing = (await chrome.tabs.query({ url: `${base}*` }))[0];
  if (existing?.id !== undefined) {
    // The open tab's address may carry "scanning" (markScanning): it is kept, so Chrome does not reload it.
    const shown = existing.url?.split('#')[0];
    const sameAccount = shown !== undefined && markScanning(shown, false) === reviewUrl(base, account, null);
    const url = sameAccount ? `${shown}${tab ? `#${tab}` : ''}` : reviewUrl(base, account, tab);
    await chrome.tabs.update(existing.id, tab === null && sameAccount ? { active: true } : { active: true, url });
    if (existing.windowId !== undefined) await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: reviewUrl(base, account, tab) });
  }
}

async function handle(request: AppRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (request.kind) {
    case 'app-usage-event': {
      if (!sentFrom(sender, ['popup.html', 'review.html', 'engine.html'])) return false;
      usageLaunches.record(request.input);
      await usage.settled();
      return true;
    }
    case 'app-usage-consent': {
      if (!sentFrom(sender, ['popup.html', 'review.html'])) return false;
      usageContext = null;
      usageLaunches.clear();
      usage.stop();
      // Both only describe the setup in the consent event: one that can't be read makes it "unknown", not a failed answer.
      const firstKept = await usageStore.get().then((state) => state.kept[0]?.atMs ?? null, (error: unknown) => {
        console.warn('Photo Cleaner: could not read the usage events kept so far', error);
        return null;
      });
      const setupState = await store.all().then((jobs) => setupStateOf(jobs.map((j) => j.startedAtMs), firstKept), (error: unknown) => {
        console.warn('Photo Cleaner: could not read the saved scans for the usage answer', error);
        return 'unknown' as const;
      });
      const state = await usage.consent(request.answer, setupState);
      usageContext = state;
      announce('usage-changed');
      if (state.answer === 'yes') void usage.record({ event: { name: 'usage_enabled', params: {} }, epoch: state.epoch, atMs: Date.now() });
      return { ok: true };
    }
    case 'app-account': {
      // The popup and review tab ask this as they open (and every few seconds while open): a good moment to
      // carry on, and to check for new photos once the last check is old, so trashing needn't wait for one.
      const answer = await accountOf();
      if (answer.account) {
        await carryOn(answer.account.fingerprint);
        if (await checkForNewPhotosOnOpen(store, answer.account.fingerprint, Date.now())) await wakeEngine();
      }
      return answer;
    }
    case 'app-photos-ready':
      await photosReady(sender.tab);
      return true;
    case 'app-erase-all':
      return eraseAll();
    case 'app-erase-ai':
      return eraseAi();
    case 'app-wake-engine':
      await wakeEngine();
      return true;
    case 'app-engine-idle':
      await closeEngineIfIdle();
      return true;
    case 'app-engine-error':
      await engineError(request.started, request.message, request.stack);
      return true;
    case 'app-restart-engine':
      await restartEngine();
      return true;
    case 'app-run-op':
      return runOp(request.account, request.op, request.params);
    case 'app-idle-state':
      return chrome.idle.queryState(60);
    case 'app-keep-awake':
      keepComputerAwake(request.on);
      return true;
    case 'app-open-review': {
      const source = 'popup';
      emitUsage({ name: 'surface_open_requested', params: { source_surface: source, target_surface: 'review' } });
      try {
        await openReview(request.account, request.tab);
        emitUsage({ name: 'surface_open_result', params: { source_surface: source, target_surface: 'review', result: 'accepted' } });
        return true;
      } catch (error) {
        emitUsage({ name: 'surface_open_result', params: { source_surface: source, target_surface: 'review', result: 'failed' } });
        throw error;
      }
    }
    case 'app-open-photos':
      return openPhotos(sentFrom(sender, ['popup.html']));
  }
}

// --- pages that freeze (freezeWatch.ts) ---

/** While a page is frozen, an extension call this often keeps Chrome from stopping the service worker (after 30 s idle). */
const KEEP_ALIVE_EVERY_MS = 20_000;
const freezes = new FreezeWatch(() => Date.now(), (freeze) => void heartbeatFreezeEnded(freeze));
let freezeTicks: ReturnType<typeof setInterval> | null = null;
let lastKeptAliveMs = 0;
let nextPage = 0;

async function heartbeatFreezeEnded(freeze: HeartbeatFreeze): Promise<void> {
  const libraryPhotos = await libraryPhotosFrom(store)().catch((error: unknown) => {
    console.warn('Photo Cleaner: could not read the library size for a freeze', error);
    return null;
  });
  emitUsage({ name: 'page_froze', params: { surface: freeze.surface, duration_bucket: freezeBucket(freeze.durationMs, freeze.ending === 'closed frozen'), seen_by: 'service_worker', script: 'unknown' } });
  recordFreeze({ atMs: Date.now(), surface: freeze.surface, seenBy: 'service worker', durationMs: freeze.durationMs, ending: freeze.ending, measuredBy: 'heartbeat', frames: 0, scripts: [], libraryPhotos });
}

function freezeTick(): void {
  freezes.tick();
  if (freezes.anyFrozen && Date.now() - lastKeptAliveMs >= KEEP_ALIVE_EVERY_MS) {
    lastKeptAliveMs = Date.now();
    chrome.runtime.getPlatformInfo().catch((error: unknown) => console.warn('Photo Cleaner: could not keep the service worker running while a page is frozen', error));
  }
  if (!freezes.watching && freezeTicks !== null) {
    clearInterval(freezeTicks);
    freezeTicks = null;
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== HEARTBEAT_PORT) return;
  if (port.sender?.id !== chrome.runtime.id || !port.sender || !sentFrom(port.sender, ['popup.html', 'review.html'])) {
    port.disconnect();
    return;
  }
  const page = nextPage++;
  port.onMessage.addListener((message: unknown) => {
    const beat = checkedBeat(message);
    if (beat === null) return;
    freezes.beat(page, beat);
    freezeTicks ??= setInterval(freezeTick, TICK_MS);
  });
  port.onDisconnect.addListener(() => freezes.disconnected(page));
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (!isAppRequest(message)) {
    // Not answered: the sender then hears that the extension did not answer.
    if (isMalformedAppRequest(message)) console.error('Photo Cleaner: a request to the extension was not understood', (message as { kind: string }).kind);
    return false;
  }
  handle(message, sender).then(sendResponse, (error: unknown) => {
    console.error('Photo Cleaner: a request to the extension failed', message.kind, error);
    sendResponse({ error: plainMessage(error, 'Something went wrong inside the extension. Try again; if it keeps happening, reload the extension.') });
  });
  return true; // answered asynchronously
});

// A scan that was running when the browser closed carries on when it starts again. A background page found open at
// that moment is left over from before: Firefox restores the pinned engine tab after a restart, and one restored
// while the add-on wasn't loaded (a temporary add-on is loaded again by hand) is an empty page at the engine's address
// that runs nothing, yet looked running, so no scan ever carried on. It is closed and a new one opened.
function carryOnSavedWork(): void {
  closeLeftoverEngine()
    .then(wakeEngineIfWorkLeft)
    .catch((error: unknown) => console.error('Photo Cleaner: could not start the saved work again', error));
}
async function closeLeftoverEngine(): Promise<void> {
  if (await engineRunning()) await engine.close();
}
chrome.runtime.onStartup.addListener(carryOnSavedWork);
// A background page that crashed never said it was done: seen the next time this service worker starts, which is often.
engineRunning().then((running) => {
  if (!running) keepComputerAwake(false);
}).catch((error: unknown) => console.warn('Photo Cleaner: could not check whether the background page is open', error));
/**
 * Photos tabs open before Photo Cleaner could use them (opened before an install, or while its access to
 * photos.google.com was taken away) get the page script; those asleep get it as they wake. The page script announces itself
 * (app-photos-ready), so a scan waiting for Google Photos carries on.
 */
function setUpOpenPhotosTabs(after: string): void {
  photosTabs().then((tabs) => tabs.forEach((tab) => {
    if (tab.id !== undefined && !tab.discarded) injectInto(tab.id).catch((e: unknown) => console.warn('Photo Cleaner: could not put the page script into a Photos tab', e));
  }), (error: unknown) => console.warn(`Photo Cleaner: could not list the Google Photos tabs after ${after}`, error));
}
chrome.runtime.onInstalled.addListener(() => {
  carryOnSavedWork();
  chrome.contextMenus.create({
    id: STATS_MENU_ID,
    title: 'Stats for nerds',
    contexts: ['image'],
    documentUrlPatterns: [`${chrome.runtime.getURL('review.html')}*`],
  });
  setUpOpenPhotosTabs('an install');
});
// The person allowed Photo Cleaner to use photos.google.com again (its button, or the browser's Site access).
chrome.permissions.onAdded.addListener((permissions) => {
  if (!aboutPhotos(permissions.origins)) return;
  console.info('Photo Cleaner: allowed to use photos.google.com again');
  setUpOpenPhotosTabs('access was allowed');
});
// Taken away: said where it shows (the popup and review tab ask every few seconds), and the work waits.
chrome.permissions.onRemoved.addListener((permissions) => {
  if (aboutPhotos(permissions.origins)) console.info('Photo Cleaner: no longer allowed to use photos.google.com');
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== STATS_MENU_ID || tab?.id === undefined) return;
  // runtime.sendMessage reaches the extension's review page without changing or replacing Chrome's menu.
  void chrome.runtime.sendMessage({ kind: SHOW_EMBEDDING_STATS, tabId: tab.id }).catch((error: unknown) => {
    console.warn('Photo Cleaner: Stats for nerds could not reach the review tab', error);
  });
});
// Firefox: the user closed the background page's tab. Its work stops there: running jobs pause, saying so, rather
// than waiting to be found not responding; Resume opens a new tab, which carries on from the saved positions.
chrome.tabs.onRemoved.addListener((tabId) => {
  if (!engine.closedFromOutside(tabId)) return;
  console.info("Photo Cleaner: the background page's tab was closed; pausing its work");
  pauseRunningJobs(store, ENGINE_CLOSED_TEXT, Date.now()).catch((error: unknown) => console.error('Photo Cleaner: could not pause the work of the closed tab', error));
});
