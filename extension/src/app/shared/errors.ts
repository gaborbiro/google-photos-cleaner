// Errors whose message is written for the user, as opposed to everything else (bugs, browser and
// library errors), whose text is technical: that goes to the log, and the user reads a plain fallback.

/** An error whose message can be shown as it is: plain words, saying what to do. */
export class PlainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlainError';
  }
}

/** What to show for [error]: its own message when written for the user, otherwise [fallback] (and the details go to the log). */
export function plainMessage(error: unknown, fallback: string): string {
  if (error instanceof PlainError) return error.message;
  console.warn(`Photo Cleaner: ${fallback}`, error);
  return fallback;
}

/**
 * The AI runtime sometimes throws something that is no Error (a number, once its WebAssembly gave up), which the problem log can
 * only call "Not an Error": it is made one, saying what was thrown (2026-12-27, a graphics connection gone bad).
 */
export function asError(thrown: unknown): Error {
  if (thrown instanceof Error) return thrown;
  const text = typeof thrown === 'object' ? Object.prototype.toString.call(thrown) : String(thrown);
  return new Error(`The AI runtime stopped with a ${typeof thrown} instead of an error: ${text.slice(0, 200)}`, { cause: thrown });
}
