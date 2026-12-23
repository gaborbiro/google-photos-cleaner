import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CHANGES_CHANNEL } from '../shared/constants';
import type { AppRequest } from '../shared/messages';
import { USAGE_CONFIG, type UsagePlace, type UsageSurface } from '../shared/usage';
import { UsageCardModel } from '../shared/usageCardModel';
import { useAllJobs } from './hooks';
import { emitUsage, refreshUsageConsent } from '../shared/usageClient';
import { IndexedDbUsageStore } from '../shared/usageStore';

/** Consent is global; Settings offers it at any time, other places ask once a scan has finished (see [UsageCardModel]). */
export function UsageCard({ place = 'setting' }: { place?: UsagePlace }) {
  const [model] = useState(() => {
    const store = new IndexedDbUsageStore();
    return new UsageCardModel({
      read: async () => (await store.get()).answer,
      save: (answer) => chrome.runtime.sendMessage({ kind: 'app-usage-consent', answer } satisfies AppRequest),
      refreshConsent: refreshUsageConsent,
      configured: USAGE_CONFIG !== null,
    }, place);
  });
  const view = useSyncExternalStore(model.subscribe, model.getView);
  const jobs = useAllJobs();
  useEffect(() => { model.jobsChanged(jobs); }, [model, jobs]);
  useEffect(() => {
    void model.load();
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    channel.onmessage = (event) => { model.changed(event.data?.kind); };
    return () => { channel.close(); };
  }, [model]);
  if (!view.shown) return null;
  return <section className="card usage-card" aria-label={view.label}>
    {view.ask ? <>
      <strong>{view.title}</strong><p>{view.description}</p>
      <div className="buttons"><button disabled={view.busy} onClick={() => void model.choose('yes')}>{view.allowLabel}</button>
        <button disabled={view.busy} onClick={() => void model.choose('no')}>{view.declineLabel}</button></div>
    </> : <label><input type="checkbox" checked={view.enabled} disabled={view.busy} onChange={(e) => void model.toggle(e.target.checked)} /> {view.settingLabel}</label>}
    <small>{view.statusText} <a href={view.policyUrl} target="_blank" rel="noreferrer">{view.policyLabel}</a></small>
    {view.problemText && <p role="status">{view.problemText}</p>}
  </section>;
}

/** Reports visibility after React committed the page; preserved hidden review tabs do not count. */
export function useUsageSurface(surface: UsageSurface, root?: 'review'): void {
  const rootSeen = useRef(false);
  useEffect(() => {
    let alive = true;
    let visible = false;
    let activeSince: number | null = null;
    const engagement = () => {
      const now = performance.now();
      if (activeSince !== null && now - activeSince >= 1) emitUsage({ name: 'surface_engagement', params: { surface } }, undefined, Math.min(now - activeSince, 60_000));
      activeSince = document.visibilityState !== 'hidden' && document.hasFocus() ? now : null;
    };
    const report = () => {
      const nowVisible = document.visibilityState !== 'hidden';
      if (nowVisible && !visible) {
        emitUsage({ name: 'surface_view', params: { surface } });
        if (root && !rootSeen.current) {
          rootSeen.current = true;
          emitUsage({ name: 'surface_ready', params: { surface: root } });
        }
      }
      if (!nowVisible) rootSeen.current = false;
      visible = nowVisible;
    };
    const consent = () => { activeSince = null; visible = false; rootSeen.current = false; report(); engagement(); };
    void refreshUsageConsent().then(() => { if (alive) report(); });
    engagement();
    const timer = setInterval(engagement, 15_000);
    document.addEventListener('visibilitychange', report);
    document.addEventListener('visibilitychange', engagement);
    window.addEventListener('focus', engagement);
    window.addEventListener('blur', engagement);
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    channel.onmessage = (event) => { if (event.data?.kind === 'usage-changed') void refreshUsageConsent().then(consent); };
    const probe = (message: { kind?: string; surface?: string }, sender: chrome.runtime.MessageSender) => {
      if (root && sender.id === chrome.runtime.id && message?.kind === 'usage-probe' && message.surface === root && document.visibilityState !== 'hidden') {
        emitUsage({ name: 'surface_ready', params: { surface: root } });
      }
    };
    chrome.runtime.onMessage?.addListener(probe);
    return () => {
      alive = false;
      clearInterval(timer);
      channel.close();
      chrome.runtime.onMessage?.removeListener(probe);
      document.removeEventListener('visibilitychange', report);
      document.removeEventListener('visibilitychange', engagement);
      window.removeEventListener('focus', engagement);
      window.removeEventListener('blur', engagement);
    };
  }, [surface, root]);
}
