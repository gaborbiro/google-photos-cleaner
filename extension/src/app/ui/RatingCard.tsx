import { useEffect, useState, useSyncExternalStore } from 'react';
import { CHANGES_CHANNEL } from '../shared/constants';
import { RatingCardModel } from '../shared/ratingCardModel';
import { IndexedDbRatingStore } from '../shared/ratingStore';
import { emitUsage } from '../shared/usageClient';

/** The rating request's model for this page: its answer is saved for the whole computer. */
export function useRatingCard(): RatingCardModel {
  const [model] = useState(() => {
    const store = new IndexedDbRatingStore();
    return new RatingCardModel({
      read: () => store.answer(),
      save: (answer) => store.save(answer, Date.now()),
      report: (action) => emitUsage({ name: 'rating_prompt', params: { action } }),
    });
  });
  useEffect(() => {
    void model.load();
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    channel.onmessage = (event) => { model.changed(event.data?.kind); };
    return () => { channel.close(); };
  }, [model]);
  return model;
}

/** Asks once, after a real clean-up, for a rating on the Chrome Web Store (see [RatingCardModel]). */
export function RatingCard({ model }: { model: RatingCardModel }) {
  const view = useSyncExternalStore(model.subscribe, model.getView);
  if (!view.shown) return null;
  return <section className="card tone-good rating-card" aria-label={view.label}>
    <strong>{view.title}</strong>
    <p>{view.text}</p>
    <div className="buttons">
      <a className="button" href={view.rateUrl} target="_blank" rel="noreferrer" onClick={() => void model.rate()}>{view.rateLabel} <span aria-hidden="true">↗</span></a>
      <button onClick={() => void model.decline()}>{view.declineLabel}</button>
    </div>
  </section>;
}
