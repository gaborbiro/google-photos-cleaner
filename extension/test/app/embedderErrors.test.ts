// What the AI runtime throws that is no Error becomes one, so the problem log says what happened.

import { describe, expect, it } from 'vitest';
import { asError } from '../../src/app/shared/errors';

describe('asError', () => {
  it('keeps an Error, and makes one of anything else, saying what it was', () => {
    const real = new Error('boom');
    expect(asError(real)).toBe(real);
    expect(asError(1234567).message).toBe('The AI runtime stopped with a number instead of an error: 1234567');
    expect(asError('went wrong').message).toContain('string instead of an error: went wrong');
    expect(asError({ a: 1 }).message).toContain('[object Object]');
    expect(asError(1234567).cause).toBe(1234567);
  });
});
