import { describe, expect, it, vi } from 'vitest';
import { USAGE_NOT_SAVED_TEXT, UsageCardModel, type UsageCardDeps } from '../../src/app/shared/usageCardModel';
import type { UsageAnswer } from '../../src/app/shared/usage';
import type { Job } from '../../src/app/shared/job';

const finishedScan = { kind: 'library-scan', status: 'finished' } as Job;

function card(place: 'setting' | 'surface' | 'question' = 'setting', overrides: Partial<UsageCardDeps> = {}) {
  let saved: UsageAnswer = 'unknown';
  const deps: UsageCardDeps = {
    read: vi.fn(async () => saved),
    save: vi.fn(async (answer: 'yes' | 'no') => { saved = answer; return { ok: true }; }),
    refreshConsent: vi.fn(async () => {}),
    configured: true,
    ...overrides,
  };
  const model = new UsageCardModel(deps, place);
  const changes = vi.fn();
  model.subscribe(changes);
  return { model, deps, changes, view: () => model.getView(), setSaved: (answer: UsageAnswer) => { saved = answer; } };
}

describe('the usage statistics card', () => {
  it('stays hidden until the saved answer is read, then asks with two buttons of the same weight', async () => {
    const { model, view, changes } = card();
    expect(view().shown).toBe(false);
    await model.load();
    expect(changes).toHaveBeenCalled();
    expect(view()).toMatchObject({
      shown: true, ask: true, busy: false, problemText: null, label: 'Optional usage statistics',
      title: 'Help improve Photo Cleaner?', allowLabel: 'Allow usage statistics', declineLabel: 'No thanks',
      statusText: 'You can change this at any time.', policyLabel: 'What is sent',
      policyUrl: 'https://photocleaner.org/privacy.html#usage',
    });
  });

  it('says when this build reports nothing', async () => {
    const { model, view } = card('setting', { configured: false });
    await model.load();
    expect(view().statusText).toBe('Reporting is not configured in this build; nothing will be sent.');
  });

  it('the popup, panel and Scan tab ask only once a scan has finished; Settings always offers it', async () => {
    for (const place of ['surface', 'question'] as const) {
      const { model, view } = card(place);
      await model.load();
      expect(view().shown).toBe(false);
      model.jobsChanged([{ ...finishedScan, status: 'running' } as Job]);
      expect(view().shown).toBe(false);
      model.jobsChanged([finishedScan]);
      expect(view().shown).toBe(true);
    }
    const settings = card('setting');
    await settings.model.load();
    expect(settings.view().shown).toBe(true);
  });

  it('an answer is saved through the background page; then the checkbox, and this page\'s events follow it', async () => {
    const { model, view, deps } = card('surface');
    await model.load();
    model.jobsChanged([finishedScan]);
    const saving = model.choose('yes');
    expect(view().busy).toBe(true); // the buttons can't be pressed twice
    await saving;
    expect(deps.save).toHaveBeenCalledExactlyOnceWith('yes');
    expect(deps.refreshConsent).toHaveBeenCalledOnce();
    expect(view()).toMatchObject({ shown: true, ask: false, enabled: true, busy: false, settingLabel: 'Send optional usage statistics' });
    await model.toggle(false);
    expect(deps.save).toHaveBeenLastCalledWith('no');
    expect(view()).toMatchObject({ ask: false, enabled: false });
  });

  it('the Scan tab stops showing the card once answered: the setting is in Settings', async () => {
    const { model, view } = card('question');
    await model.load();
    model.jobsChanged([finishedScan]);
    await model.choose('no');
    expect(view().shown).toBe(false);
  });

  it('an answer the background page refuses or doesn\'t answer is said, logged, and can be tried again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const save = vi.fn<UsageCardDeps['save']>().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('Receiving end does not exist'))
        .mockResolvedValueOnce(undefined).mockResolvedValue({ ok: true });
      const { model, view, deps } = card('setting', { save });
      await model.load();
      for (let i = 0; i < 3; i++) {
        await model.choose('yes');
        expect(view()).toMatchObject({ ask: true, busy: false, problemText: USAGE_NOT_SAVED_TEXT });
      }
      expect(warn).toHaveBeenCalledTimes(3);
      expect(deps.refreshConsent).not.toHaveBeenCalled();
      await model.choose('yes');
      expect(view()).toMatchObject({ ask: false, enabled: true, problemText: null });
    } finally { warn.mockRestore(); }
  });

  it('follows answers given on other pages and erasing; ignores other changes', async () => {
    const { model, view, deps, setSaved } = card('setting');
    await model.load();
    setSaved('yes');
    model.changed('jobs-changed');
    await vi.waitFor(() => expect(deps.read).toHaveBeenCalledTimes(1));
    model.changed('usage-changed');
    await vi.waitFor(() => expect(view().enabled).toBe(true));
    setSaved('unknown');
    model.changed('erased');
    await vi.waitFor(() => expect(view().ask).toBe(true));
  });

  it('an answer that can\'t be read keeps the card hidden and is logged; a later read shows it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const read = vi.fn<UsageCardDeps['read']>().mockRejectedValueOnce(new Error('database blocked')).mockResolvedValue('no');
      const { model, view } = card('setting', { read });
      await model.load();
      expect(view()).toMatchObject({ shown: false, problemText: null });
      expect(warn).toHaveBeenCalledExactlyOnceWith('Photo Cleaner: could not read the usage choice for its card', expect.any(Error));
      await model.load();
      expect(view()).toMatchObject({ shown: true, ask: false, enabled: false, problemText: null });
    } finally { warn.mockRestore(); }
  });

  it('a read that answers after a newer one, or after a saved answer, doesn\'t bring back the old answer', async () => {
    let releaseOld!: (answer: UsageAnswer) => void;
    const read = vi.fn<UsageCardDeps['read']>()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }))
      .mockResolvedValue('unknown');
    const { model, view } = card('setting', { read });
    const old = model.load();
    await model.load();
    await model.choose('yes');
    releaseOld('no');
    await old;
    expect(view()).toMatchObject({ ask: false, enabled: true });
  });
});
