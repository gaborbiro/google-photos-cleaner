import { afterEach, describe, expect, it, vi } from 'vitest';
import { failureReason, googleFailureReason, modelFailureReason, reportedFailureReason, reportFailure, reportModelFailure } from '../../src/app/shared/failureReason';
import { PlainError } from '../../src/app/shared/errors';
import { NoGraphicsError } from '../../src/app/ai/graphics';
import { FAILURE_REASONS, type FailureReason } from '../../src/app/shared/usage';
import { keepProblems, problemsSaved, type ProblemEntry } from '../../src/app/shared/problemLog';
import * as usage from '../../src/app/shared/usageClient';
import { SourceError } from '../../src/app/scan/source';
import { ERROR_KINDS } from '../../src/shared/protocol';
import { NO_SITE_ACCESS } from '../../src/app/shared/siteAccess';

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

/**
 * One real-looking error for every reason. A reason added to FAILURE_REASONS without a way to reach it, or a
 * failure that stops reaching its reason, fails here (docs/usage-events.md, "Failure reasons").
 */
const EXAMPLES: Record<FailureReason, unknown[]> = {
  photos_closed: [new SourceError('NO_PHOTOS_TAB', 'no tab'), { kind: 'NO_PHOTOS_TAB', message: 'no tab' }],
  signed_out: [new SourceError('SESSION', 'signed out')],
  // The browser's Site access for Photo Cleaner turned off, or "On click" (shared/siteAccess.ts).
  no_site_access: [new SourceError(NO_SITE_ACCESS.kind, NO_SITE_ACCESS.message), { ...NO_SITE_ACCESS }],
  unclear_sign_in: [new SourceError('SESSION', 'no tokens', null, null, null, null, true)],
  rate_limit: [new SourceError('RATE_LIMIT', '429', 429)],
  google_error: [new SourceError('RPC_ERROR', 'error code 3', null, 3)],
  google_changed: [new SourceError('PROTOCOL', 'shape changed'), new SourceError('BAD_REQUEST', '400', 400)],
  preview_unavailable: [new SourceError('PREVIEW_UNAVAILABLE', '404', 404)],
  network: [new SourceError('TRANSIENT', 'offline'), new TypeError('Failed to fetch')],
  timeout: [named('TimeoutError', 'signal timed out')],
  storage: [named('TransactionInactiveError', 'The transaction is not active'), named('VersionError', 'v'), new Error('database blocked')],
  storage_full: [named('QuotaExceededError', 'The quota has been exceeded.'), new PlainError('Not enough free disk space for the AI model: about 368 MB is needed. Free up some space, then resume.')],
  out_of_memory: [new RangeError('Array buffer allocation failed'), new Error('out of memory')],
  too_big: [new RangeError('Maximum call stack size exceeded'), new RangeError('Invalid array length')],
  extension_updated: [new Error('Extension context invalidated.')],
  messaging: [new Error('Could not establish connection. Receiving end does not exist.')],
  aborted: [named('AbortError', 'The user aborted a request.')],
  model: [new Error('Failed to create WebGPU adapter'), new Error('no available backend found. ERR: [webgpu] onnx')],
  // The browser has no WebGPU, or has it but offers no graphics card (ai/graphics.ts; Chrome on Linux, mostly).
  no_webgpu: [new NoGraphicsError({ kind: 'no-webgpu' }, 'This browser cannot use the graphics card (WebGPU).', 'linux')],
  no_graphics_card: [new NoGraphicsError({ kind: 'no-card' }, 'Chrome on Linux uses the graphics card (WebGPU) only with some cards.', 'linux')],
  // As the Clutter tab's sorting did on 2026-12-10, when it gave the sharpness check no quality.
  check_failed: [new Error('The sharpness check needs the quality the scan measured of every photo')],
  code_error: [new TypeError("Cannot read properties of undefined (reading 'score')"), new ReferenceError('x is not defined')],
  not_started: [], // the background page's own report: see below
  other: [null, 'a string', 42, { message: 'not an error' }, named('NotSupportedError', 'nope')],
};

afterEach(() => {
  keepProblems({ add: async () => { throw new Error('a test recorded into a log it did not set up'); } }, 'none');
  vi.restoreAllMocks();
});

describe('failure reasons', () => {
  for (const [reason, errors] of Object.entries(EXAMPLES)) {
    for (const error of errors) {
      it(`${reason}: ${error instanceof Error ? `${error.name}: ${error.message}` : JSON.stringify(error)}`, () => {
        expect(failureReason(error)).toBe(reason);
      });
    }
  }

  it('every reason on the list is reached by some failure, and every one of Google\'s error kinds has a reason', () => {
    expect(Object.keys(EXAMPLES).sort()).toEqual([...FAILURE_REASONS].sort());
    for (const reason of FAILURE_REASONS) {
      if (reason !== 'not_started') expect(EXAMPLES[reason].length, reason).toBeGreaterThan(0);
    }
    for (const kind of ERROR_KINDS) expect(FAILURE_REASONS).toContain(googleFailureReason({ kind }));
  });

  it('reads another page\'s report ("<name>: <message>") the same way, and anything else as other', () => {
    expect(reportedFailureReason("TypeError: Cannot read properties of undefined (reading 'x')")).toBe('code_error');
    expect(reportedFailureReason('QuotaExceededError: The quota has been exceeded.')).toBe('storage_full');
    expect(reportedFailureReason('Error: The sharpness check needs the quality the scan measured of every photo')).toBe('check_failed');
    expect(reportedFailureReason('Not an Error: string')).toBe('other');
    expect(reportedFailureReason('NoWebGpuError: This browser cannot use the graphics card (WebGPU).')).toBe('no_webgpu');
    expect(reportedFailureReason('NoGraphicsCardError: Chrome on Linux uses the graphics card (WebGPU) only with some cards.')).toBe('no_graphics_card');
  });

  it('no graphics card is not the model: it keeps its own reason as a model failure, with the system it happened on', async () => {
    keepProblems({ add: async () => {} }, '1.0.0');
    const events: unknown[] = [];
    vi.spyOn(usage, 'emitUsage').mockImplementation((event) => void events.push(event));
    const none = new NoGraphicsError({ kind: 'no-card' }, 'Chrome on Linux…', 'linux');
    expect(modelFailureReason(none)).toBe('no_graphics_card');
    expect(reportModelFailure('analysis', 'analysis: loading the AI model', none)).toBe('no_graphics_card');
    expect(reportModelFailure('search', 'search: loading the AI model', new NoGraphicsError({ kind: 'no-webgpu' }, 'No WebGPU.', null))).toBe('no_webgpu');
    expect(reportModelFailure('analysis', 'analysis: loading the AI model', new NoGraphicsError({ kind: 'no-card' }, 'Chrome…', 'Plan9'))).toBe('no_graphics_card');
    await problemsSaved();
    expect(events).toEqual([
      { name: 'feature_failed', params: { feature: 'analysis', reason: 'no_graphics_card' } },
      { name: 'graphics_unavailable', params: { feature: 'analysis', reason: 'no_graphics_card', os: 'linux' } },
      { name: 'feature_failed', params: { feature: 'search', reason: 'no_webgpu' } },
      { name: 'graphics_unavailable', params: { feature: 'search', reason: 'no_webgpu', os: 'unknown' } },
      { name: 'feature_failed', params: { feature: 'analysis', reason: 'no_graphics_card' } },
      { name: 'graphics_unavailable', params: { feature: 'analysis', reason: 'no_graphics_card', os: 'other' } },
    ]);
  });

  it('a failure is counted with its reason, and its scrubbed message and stack go to the problem log for Copy diagnostics', async () => {
    const saved: ProblemEntry[] = [];
    keepProblems({ add: async (entry) => void saved.push(entry) }, '1.0.0');
    const events: unknown[] = [];
    vi.spyOn(usage, 'emitUsage').mockImplementation((event) => void events.push(event));
    reportFailure('clutter', 'clutter: sorting', new TypeError("Cannot read properties of undefined (reading 'score')"));
    await problemsSaved();
    expect(events).toEqual([{ name: 'feature_failed', params: { feature: 'clutter', reason: 'code_error' } }]);
    expect(saved).toEqual([expect.objectContaining({ where: 'clutter: sorting', kind: 'UNEXPECTED', message: expect.stringContaining('TypeError'), stack: expect.any(String) })]);
  });

  it('the AI model\'s failures are the model, unless they point elsewhere: the download, the disk, memory', () => {
    // Six "model" failures in a row from one user (2026-12-11), then a load that worked: GA couldn't say whether the
    // download broke off or the graphics card refused.
    expect(modelFailureReason(new TypeError('Failed to fetch'))).toBe('network');
    expect(modelFailureReason(named('TimeoutError', 'signal timed out'))).toBe('timeout');
    expect(modelFailureReason(new PlainError('Not enough free disk space for the AI model: about 368 MB is needed.'))).toBe('storage_full');
    expect(modelFailureReason(named('QuotaExceededError', 'The quota has been exceeded.'))).toBe('storage_full');
    expect(modelFailureReason(new RangeError('Array buffer allocation failed'))).toBe('out_of_memory');
    // What would otherwise be Photo Cleaner's own check or a bug is, inside the model or its runtime, the model.
    expect(modelFailureReason(new PlainError('This computer’s graphics card can’t be used by Chrome.'))).toBe('model');
    expect(modelFailureReason(new Error('Could not locate file: "onnx/model.onnx".'))).toBe('model');
    expect(modelFailureReason(new TypeError("Cannot read properties of undefined (reading 'destroy')"))).toBe('model');
    expect(modelFailureReason(new Error('Failed to create WebGPU adapter'))).toBe('model');
    expect(modelFailureReason('a string')).toBe('model');
  });

  it('a model failure is counted with its reason, and the error goes to the problem log', async () => {
    const saved: ProblemEntry[] = [];
    keepProblems({ add: async (entry) => void saved.push(entry) }, '1.0.0');
    const events: unknown[] = [];
    vi.spyOn(usage, 'emitUsage').mockImplementation((event) => void events.push(event));
    expect(reportModelFailure('analysis', 'analysis: loading the AI model', new TypeError('Failed to fetch'))).toBe('network');
    await problemsSaved();
    expect(events).toEqual([{ name: 'feature_failed', params: { feature: 'analysis', reason: 'network' } }]);
    expect(saved).toEqual([expect.objectContaining({ where: 'analysis: loading the AI model', kind: 'UNEXPECTED', message: expect.stringContaining('Failed to fetch') })]);
  });
});
