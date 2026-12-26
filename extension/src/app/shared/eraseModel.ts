// Settings' Erase card: two choices, each in two clicks, then the erase itself, which the background page carries
// out (eraseAll and eraseAi in background/main.ts):
// - everything, as uninstalling would (shared/erase.ts eraseAllData);
// - the AI data only, keeping the user's choices (shared/erase.ts eraseAiData), once the cleaning is done.
// Every way it can end is shown: on success every open page starts over (useStartOverWhenErased), and on a failure,
// or when the background page doesn't answer (it was restarted or reloaded meanwhile), the card says so and the erase
// can be tried again, never left "Erasing…" for good. Every text the card shows is here.

import { TRASH_DAYS } from './constants';
import type { AppRequest } from './messages';
import { BROWSER, BROWSER_NAME } from './version';

/** all: everything Photo Cleaner saved; ai: what the AI worked out from the photos and the scan, keeping the choices. */
export type EraseChoice = 'all' | 'ai';

/** Part of an explanation; [strong] parts are shown in bold. */
export interface TextPart {
  text: string;
  strong: boolean;
}

export interface EraseDeps {
  /** Asks the background page to erase [choice]: its answer, `{ ok: true }` or `{ error }`; it may also reject. */
  erase: (choice: EraseChoice) => Promise<unknown>;
}

export interface EraseView {
  /** Always shown, above the buttons: where the data lives, and what uninstalling does to it. */
  noteText: string;
  /** button: only the first buttons; confirm: [choice]'s explanation with Confirm and Cancel. */
  step: 'button' | 'confirm';
  /** The choice being confirmed; null on the first step. */
  choice: EraseChoice | null;
  /** The first buttons, one per choice, in order (shown on the first step). */
  buttons: readonly { choice: EraseChoice; label: string }[];
  /** What [choice] removes and keeps; empty on the first step. */
  explanation: readonly TextPart[];
  confirmLabel: string;
  /** While erasing, and once erased until the page starts over: Confirm and Cancel can't be pressed. */
  busy: boolean;
  /** Why the last try didn't erase; null when there is nothing to say. */
  problemText: string | null;
  /** Once erased, until this page starts over (it does at once, told by the background page). */
  doneText: string | null;
}

export const ERASE_NOTE_TEXT =
  "Everything Photo Cleaner saves (the scan, the analysis, your choices) is kept only in this browser, on this computer. " +
  "Uninstalling Photo Cleaner deletes it, and starting again means scanning (minutes) and analysing (about an hour) again; " +
  `turning Photo Cleaner off in ${BROWSER_NAME}'s ${BROWSER === 'firefox' ? 'add-ons' : 'extensions'} page keeps it.`;

export const ERASE_ALL_LABEL = "Erase Photo Cleaner's data from this computer";
export const ERASE_AI_LABEL = 'Erase the AI data, keep my choices';

const BUTTONS: readonly { choice: EraseChoice; label: string }[] = [
  { choice: 'ai', label: ERASE_AI_LABEL },
  { choice: 'all', label: ERASE_ALL_LABEL },
];

const NOT_TOUCHED = 'Your photos in Google Photos are not touched';

const EXPLANATIONS: Record<EraseChoice, readonly TextPart[]> = {
  all: [
    { text: "Removes the library scan, the AI fingerprints and your review progress (which groups you've already gone through), as uninstalling would. ", strong: false },
    { text: NOT_TOUCHED, strong: true },
    { text: `: photos you already trashed stay in Google Photos' trash (kept there for ${TRASH_DAYS} days), and Photo Cleaner can no longer undo them.`, strong: false },
  ],
  ai: [
    {
      text:
        'Removes what the AI worked out from your photos (their fingerprints, the faces found in them and the Clutter scores), and the library scan with ' +
        'its preview addresses of your photos and your album names. A scan or analysis under way stops. ' +
        "Keeps your choices: the photos you kept, what you protect, the duplicate groups you've gone through, your settings, " +
        'and the trash history, so Photo Cleaner can still undo what it trashed (photos approved for the trash but not yet trashed wait for the new scan, and are checked again). ',
      strong: false,
    },
    { text: `${NOT_TOUCHED}.`, strong: true },
    { text: ' Duplicates and Clutter show nothing until you scan your library again and the analysis has run (about an hour).', strong: false },
  ],
};

export const ERASE_FAILED_TEXT = 'The data could not be erased.';
export const ERASE_NO_ANSWER_TEXT =
  "The data could not be erased: Photo Cleaner's background page didn't answer (it may have been restarted). Try again.";
export const ERASED_TEXT = "Photo Cleaner's data has been erased. This page starts over in a moment.";
export const AI_ERASED_TEXT = 'The AI data has been erased. This page starts over in a moment.';

const DONE_TEXTS: Record<EraseChoice, string> = { all: ERASED_TEXT, ai: AI_ERASED_TEXT };

/** What the background page is asked for [choice]. */
export function eraseRequest(choice: EraseChoice): AppRequest {
  return choice === 'all' ? { kind: 'app-erase-all' } : { kind: 'app-erase-ai' };
}

type State = 'button' | 'confirm' | 'erasing' | 'erased';

export class EraseModel {
  private readonly listeners = new Set<() => void>();
  private state: State = 'button';
  private choice: EraseChoice | null = null;
  private problem: string | null = null;
  private current: EraseView;

  constructor(private readonly deps: EraseDeps) {
    this.current = this.view();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): EraseView => this.current;

  /** The first click on [choice]'s button: its explanation and the confirmation come up. */
  ask(choice: EraseChoice): void {
    if (this.state !== 'button') return;
    this.problem = null;
    this.choice = choice;
    this.set('confirm');
  }

  cancel(): void {
    if (this.state !== 'confirm') return;
    this.problem = null;
    this.choice = null;
    this.set('button');
  }

  /** The second click. Resolves once the card shows how it ended. */
  async confirm(): Promise<void> {
    const choice = this.choice;
    if (this.state !== 'confirm' || choice === null) return;
    this.problem = null;
    this.set('erasing');
    let answer: unknown;
    try {
      answer = await this.deps.erase(choice);
    } catch (error) {
      console.warn("Photo Cleaner: erasing the data got no answer", error);
      this.problem = ERASE_NO_ANSWER_TEXT;
      this.set('confirm');
      return;
    }
    if (isRecord(answer) && answer.ok === true) {
      this.set('erased');
      return;
    }
    const error = isRecord(answer) && typeof answer.error === 'string' ? answer.error : null;
    console.warn('Photo Cleaner: the data could not be erased', error ?? answer);
    this.problem = error ?? (answer === undefined ? ERASE_NO_ANSWER_TEXT : ERASE_FAILED_TEXT);
    this.set('confirm');
  }

  private set(state: State): void {
    this.state = state;
    this.current = this.view();
    for (const listener of this.listeners) listener();
  }

  private view(): EraseView {
    return {
      noteText: ERASE_NOTE_TEXT,
      step: this.state === 'button' ? 'button' : 'confirm',
      choice: this.choice,
      buttons: BUTTONS,
      explanation: this.choice === null ? [] : EXPLANATIONS[this.choice],
      confirmLabel: this.state === 'erasing' ? 'Erasing…' : this.state === 'erased' ? 'Erased' : 'Confirm to erase',
      busy: this.state === 'erasing' || this.state === 'erased',
      problemText: this.problem,
      doneText: this.state === 'erased' && this.choice !== null ? DONE_TEXTS[this.choice] : null,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
