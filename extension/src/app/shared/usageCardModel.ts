// The usage statistics card (popup, the review tab's Scan tab and Settings): the saved answer,
// whether the card shows here (see [usageView]), and saving a new answer through the background page,
// which keeps or drops the events kept so far (UsageSender.consent). The card only draws this.
import type { Job } from './job';
import { anyScanFinished, USAGE_POLICY, usageView, type UsageAnswer, type UsagePlace } from './usage';

export interface UsageCardDeps {
  /** The saved answer. */
  read: () => Promise<UsageAnswer>;
  /** Asks the background page to save the answer: its reply, `{ ok: true }` once saved; it may also reject. */
  save: (answer: 'yes' | 'no') => Promise<unknown>;
  /** Lets this page's own events follow the new answer (usageClient's refreshUsageConsent). */
  refreshConsent: () => Promise<void>;
  /** Whether this build reports at all (USAGE_CONFIG). */
  configured: boolean;
}

export interface UsageCardView {
  /** Not shown until the saved answer is read, nor where this place doesn't offer the choice now. */
  shown: boolean;
  /** No answer yet: the question with its two buttons. Otherwise the checkbox. */
  ask: boolean;
  /** The checkbox's state. */
  enabled: boolean;
  /** While an answer is being saved: the buttons and the checkbox can't be pressed. */
  busy: boolean;
  label: string;
  title: string;
  description: string;
  allowLabel: string;
  declineLabel: string;
  settingLabel: string;
  statusText: string;
  policyUrl: string;
  policyLabel: string;
  /** Why the last answer wasn't saved; null when there is nothing to say. */
  problemText: string | null;
}

export const USAGE_NOT_SAVED_TEXT = 'The usage choice could not be saved. Try again.';

export class UsageCardModel {
  private readonly listeners = new Set<() => void>();
  private answer: UsageAnswer | null = null;
  private scanFinished = false;
  private busy = false;
  private problem: string | null = null;
  /** Counts reads, so an older read that answers late can't overwrite a newer one. */
  private reads = 0;
  private current: UsageCardView;

  constructor(private readonly deps: UsageCardDeps, private readonly place: UsagePlace = 'setting') {
    this.current = this.view();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): UsageCardView => this.current;

  /** Reads the saved answer. One that can't be read keeps the card hidden (nothing to show it with), and is logged. */
  async load(): Promise<void> {
    const read = ++this.reads;
    let answer: UsageAnswer;
    try {
      answer = await this.deps.read();
    } catch (error) {
      console.warn('Photo Cleaner: could not read the usage choice for its card', error);
      return;
    }
    if (read !== this.reads) return;
    this.answer = answer;
    this.publish();
  }

  /** A message on the pages' changes channel: another page answered, or everything was erased. */
  changed(kind: unknown): void {
    if (kind === 'usage-changed' || kind === 'erased') void this.load();
  }

  /** The saved jobs, read again whenever they change: the popup and Scan tab ask once a scan has finished. */
  jobsChanged(jobs: Job[]): void {
    const finished = anyScanFinished(jobs);
    if (finished === this.scanFinished) return;
    this.scanFinished = finished;
    this.publish();
  }

  /** The checkbox. */
  toggle(checked: boolean): Promise<void> {
    return this.choose(checked ? 'yes' : 'no');
  }

  /** Allow, No thanks, or the checkbox. Resolves once the card shows how it ended. */
  async choose(answer: 'yes' | 'no'): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.publish();
    try {
      const reply = await this.deps.save(answer);
      if (!isRecord(reply) || reply.ok !== true) {
        console.warn('Photo Cleaner: the usage choice was not saved', reply);
        this.problem = USAGE_NOT_SAVED_TEXT;
        return;
      }
      this.reads++; // a read that started before this answer would show the old one
      this.answer = answer;
      this.problem = null;
      await this.deps.refreshConsent();
    } catch (error) {
      console.warn('Photo Cleaner: the usage choice got no answer', error);
      this.problem = USAGE_NOT_SAVED_TEXT;
    } finally {
      this.busy = false;
      this.publish();
    }
  }

  private publish(): void {
    this.current = this.view();
    for (const listener of this.listeners) listener();
  }

  private view(): UsageCardView {
    const texts = usageView(this.answer ?? 'unknown', this.deps.configured, this.place, this.scanFinished);
    return {
      shown: this.answer !== null && texts.shown,
      ask: texts.ask,
      enabled: texts.enabled,
      busy: this.busy,
      label: 'Optional usage statistics',
      title: texts.title,
      description: texts.description,
      allowLabel: 'Allow usage statistics',
      declineLabel: 'No thanks',
      settingLabel: texts.setting,
      statusText: texts.status,
      policyUrl: USAGE_POLICY,
      policyLabel: 'What is sent',
      problemText: this.problem,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
