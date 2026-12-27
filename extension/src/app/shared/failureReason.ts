// What kind of failure an error is, as one of usage's fixed reasons (shared/usage.ts, FAILURE_REASONS), for
// feature_failed. Worked out from the error's type and, on this computer only, its message: the message itself is
// never sent. 'other' is what fits none of them; when one keeps coming up in GA, find out what it is (Copy
// diagnostics) and give it a reason of its own here (docs/usage-events.md, "Failure reasons").
import { ERROR_KINDS, type ErrorKind } from '../../shared/protocol';
import { NO_GRAPHICS_ERROR_NAMES, NoGraphicsError, osCode } from '../ai/graphics';
import { recordUnexpected } from './problemLog';
import { isNoSiteAccess } from './siteAccess';
import type { FailureReason, UsageFeature } from './usage';
import { emitUsage } from './usageClient';

const GOOGLE_REASONS: Record<ErrorKind, FailureReason> = {
  NO_PHOTOS_TAB: 'photos_closed',
  SESSION: 'signed_out',
  RATE_LIMIT: 'rate_limit',
  TRANSIENT: 'network',
  RPC_ERROR: 'google_error',
  PROTOCOL: 'google_changed',
  PREVIEW_UNAVAILABLE: 'preview_unavailable',
  BAD_REQUEST: 'google_changed',
};

/** What Google Photos' page script said went wrong (shared/protocol.ts' ErrorKind). */
export function googleFailureReason(error: { kind: ErrorKind; message?: string; maybeGoogleChange?: boolean }): FailureReason {
  if (typeof error.message === 'string' && isNoSiteAccess({ kind: error.kind, message: error.message })) return 'no_site_access';
  return error.kind === 'SESSION' && error.maybeGoogleChange ? 'unclear_sign_in' : GOOGLE_REASONS[error.kind];
}

/** The names IndexedDB gives its own failures (besides QuotaExceededError, which is storage_full). */
const STORAGE_ERRORS = new Set(['TransactionInactiveError', 'VersionError', 'ReadOnlyError', 'ConstraintError', 'DataError', 'DataCloneError', 'InvalidStateError', 'UnknownError', 'NotFoundError']);
/** JavaScript's own errors: a mistake in Photo Cleaner's code, or in a library it uses. */
const CODE_ERRORS = new Set(['TypeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError']);

function isGoogleError(error: object): error is { kind: ErrorKind; message?: string; maybeGoogleChange?: boolean } {
  return 'kind' in error && (ERROR_KINDS as readonly unknown[]).includes(error.kind);
}

/**
 * An error stopped [feature]: usage gets its fixed reason, and the problem log (Copy diagnostics) its scrubbed
 * message and stack, as [where] ("clutter: sorting"), so the developer can find out what it was.
 */
export function reportFailure(feature: UsageFeature, where: string, error: unknown): void {
  emitUsage({ name: 'feature_failed', params: { feature, reason: failureReason(error) } });
  recordUnexpected(where, error);
}

/**
 * The AI model's failures (loading it, or running it on the graphics card) that point somewhere else: the download's
 * connection, the disk, memory, the extension's own pages, or the missing graphics card (which has reasons of its own).
 * Anything else the model or its runtime throws, its own checks and bugs included, is 'model'.
 */
const NOT_THE_MODEL = new Set<FailureReason>(['network', 'timeout', 'storage', 'storage_full', 'out_of_memory', 'aborted', 'extension_updated', 'messaging', 'no_webgpu', 'no_graphics_card']);

/** The fixed reason for an error the AI model threw, while loading or running: 'model' unless it points elsewhere. */
export function modelFailureReason(error: unknown): FailureReason {
  const reason = failureReason(error);
  return NOT_THE_MODEL.has(reason) ? reason : 'model';
}

/** As reportFailure, for an error the AI model threw (modelFailureReason). Returns the reason it was counted with. */
export function reportModelFailure(feature: UsageFeature, where: string, error: unknown): FailureReason {
  const reason = modelFailureReason(error);
  emitUsage({ name: 'feature_failed', params: { feature, reason } });
  // Without a graphics card: also on which system, the number that shows how many people this keeps out (docs/usage-events.md).
  if (error instanceof NoGraphicsError && (feature === 'analysis' || feature === 'search')) {
    emitUsage({ name: 'graphics_unavailable', params: { feature, reason: error.reason, os: osCode(error.os) } });
  }
  recordUnexpected(where, error);
  return reason;
}

/** The fixed reason for an error that stopped a feature. */
export function failureReason(error: unknown): FailureReason {
  if (typeof error !== 'object' || error === null) return 'other';
  if (isGoogleError(error)) return googleFailureReason(error);
  if (!(error instanceof Error) && !(typeof DOMException !== 'undefined' && error instanceof DOMException)) return 'other';
  return reasonOf(error.name, error.message);
}

/** The fixed reason for an error another page reported as "<name>: <message>" (engine/guard.ts). */
export function reportedFailureReason(report: string): FailureReason {
  const match = /^([A-Za-z]+): ([\s\S]*)$/.exec(report);
  return match ? reasonOf(match[1], match[2]) : 'other';
}

function reasonOf(name: string, message: string): FailureReason {
  // No WebGPU, or no graphics card (ai/graphics.ts' NoGraphicsError): told by name, whichever page reports it.
  if (name === NO_GRAPHICS_ERROR_NAMES.no_webgpu) return 'no_webgpu';
  if (name === NO_GRAPHICS_ERROR_NAMES.no_graphics_card) return 'no_graphics_card';
  // Chrome's own messages when the extension was updated or reloaded under a page, or the page it talks to has gone.
  if (/Extension context invalidated/i.test(message)) return 'extension_updated';
  if (/Could not establish connection|Receiving end does not exist|message port closed/i.test(message)) return 'messaging';
  // (The disk space check before the AI model's download: ai/embedder.ts.)
  if (name === 'QuotaExceededError' || /quota|disk space/i.test(message)) return 'storage_full';
  if (STORAGE_ERRORS.has(name) || /IndexedDB|IDBDatabase|database|object store|transaction/i.test(message)) return 'storage';
  if (/out of memory|allocation failed|Array buffer allocation/i.test(message)) return 'out_of_memory';
  if (name === 'TimeoutError' || /timed out|timeout/i.test(message)) return 'timeout';
  if (/Failed to fetch|NetworkError|network error|ERR_INTERNET|ERR_NETWORK/i.test(message)) return 'network';
  if (/WebGPU|GPUDevice|GPU device|adapter|onnx|ort-wasm|wasm/i.test(message)) return 'model';
  if (name === 'AbortError') return 'aborted';
  // "Maximum call stack size exceeded", "Invalid array length", "Invalid string length": more than JavaScript can hold.
  if (name === 'RangeError') return 'too_big';
  if (CODE_ERRORS.has(name)) return 'code_error';
  // A plain Error: one of Photo Cleaner's own checks (or the shared rules') refusing the data it was given, as the
  // sharpness check did when the Clutter tab gave it no quality (2026-12-10).
  if (name === 'Error' || name === 'PlainError') return 'check_failed';
  return 'other';
}
