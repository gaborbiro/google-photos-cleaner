// Whether the browser lets the AI model use the graphics card (WebGPU), and what to tell the user
// when it doesn't. Two different failures: a browser without WebGPU at all (too old, or not
// Chrome), and one that has WebGPU but offers no graphics card. The second is the usual case on
// Linux, where Chrome turns WebGPU on only for some graphics cards and drivers.

import { PlainError } from '../shared/errors';
import { OS_CODES, type FailureReason, type OsCode } from '../shared/usage';
import { BROWSER } from '../shared/version';

/** What the browser offers: no WebGPU, WebGPU without a graphics card, or a card (named when it says). */
export type GraphicsAccess =
  | { kind: 'no-webgpu' }
  | { kind: 'no-card' }
  | { kind: 'card'; name: string | null };

/** The operating system as Chrome names it ("linux", "win", "mac", "cros"…); null when unknown. */
export type Os = string | null;

interface GpuLike {
  requestAdapter(options?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<{ info?: { vendor?: string; architecture?: string } } | null>;
}

/** Asks [gpu] (navigator.gpu, absent without WebGPU) for a graphics card. */
export async function probeGraphics(gpu: GpuLike | undefined): Promise<GraphicsAccess> {
  if (!gpu) return { kind: 'no-webgpu' };
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { kind: 'no-card' };
  const clean = (part: string | undefined) => (part ?? '').toLowerCase().replace(/[^a-z0-9 ._-]/g, '').slice(0, 40);
  const name = [clean(adapter.info?.vendor), clean(adapter.info?.architecture)].filter((part) => part !== '').join(' / ');
  return { kind: 'card', name: name || null };
}

/** Start-up options that gave Chrome on Linux WebGPU where it was off (Fedora, NVIDIA RTX 2070; docs/speed-log.md). */
export const LINUX_CHROME_OPTIONS = '--ozone-platform=x11 --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE';

/** The terminal command that starts Chrome with [LINUX_CHROME_OPTIONS] (what "Copy Chrome command" copies). */
export const LINUX_CHROME_COMMAND = `google-chrome ${LINUX_CHROME_OPTIONS}`;

/** The command to offer beside [notice], when it is the Linux message that carries those options; otherwise null. */
export function chromeCommandFor(notice: string | null): string | null {
  return notice !== null && notice.includes(LINUX_CHROME_OPTIONS) ? LINUX_CHROME_COMMAND : null;
}

/** Why the AI analysis can't start, for the user: what to do on this computer. */
export function noGraphicsText(access: Exclude<GraphicsAccess, { kind: 'card' }>, os: Os): string {
  if (access.kind === 'no-webgpu') {
    return 'This browser cannot use the graphics card (WebGPU), which the AI analysis needs. Update the browser, or try Chrome or Edge.';
  }
  if (BROWSER === 'firefox') {
    return 'Firefox could not use this computer\'s graphics card (WebGPU), which the AI analysis needs. Firefox has WebGPU on Windows and on Macs with Apple chips. '
      + 'There, update Firefox and the graphics driver. The page about:support shows whether WebGPU is available, under Graphics.';
  }
  if (os === 'linux') {
    return 'Chrome on Linux uses the graphics card (WebGPU), which the AI analysis needs, only with some graphics cards and drivers, and not with this one. '
      + 'Updating Chrome and the graphics driver may help. Starting Chrome with these options has made it work on other Linux computers: '
      + LINUX_CHROME_OPTIONS + ' '
      + '(close every Chrome window first, then paste the command that "Copy Chrome command" copies into a terminal). '
      + 'The page chrome://gpu shows whether WebGPU is available.';
  }
  return 'Chrome could not use this computer\'s graphics card (WebGPU), which the AI analysis needs. '
    + 'Update Chrome and the graphics driver. The page chrome://gpu shows whether WebGPU is available.';
}

/** The error names of [NoGraphicsError], by reason. */
export const NO_GRAPHICS_ERROR_NAMES = { no_webgpu: 'NoWebGpuError', no_graphics_card: 'NoGraphicsCardError' } as const;

/**
 * The AI can't start for want of a graphics card. Its name tells the two kinds apart by the error's name alone
 * (shared/failureReason.ts), also when another page reports it; [os] goes into usage statistics (graphics_unavailable).
 */
export class NoGraphicsError extends PlainError {
  readonly reason: keyof typeof NO_GRAPHICS_ERROR_NAMES;
  constructor(access: Exclude<GraphicsAccess, { kind: 'card' }>, message: string, readonly os: Os) {
    super(message);
    this.reason = access.kind === 'no-webgpu' ? 'no_webgpu' : 'no_graphics_card';
    this.name = NO_GRAPHICS_ERROR_NAMES[this.reason];
  }
}

/** [os] as usage statistics' fixed code: the system family, `other` for one not listed, `unknown` when the browser didn't say. */
export function osCode(os: Os): OsCode {
  if (os === null) return 'unknown';
  const listed = (OS_CODES as readonly string[]).includes(os) && os !== 'other' && os !== 'unknown';
  return listed ? os as OsCode : 'other';
}

/** "intel / gen-12lp · linux": the graphics line of Copy diagnostics. */
export function graphicsText(access: GraphicsAccess | null, os: Os): string {
  const card = access === null ? 'unknown'
    : access.kind === 'no-webgpu' ? 'none, no WebGPU in this browser'
    : access.kind === 'no-card' ? 'none, WebGPU offers no graphics card'
    : access.name ?? 'unknown card';
  return os === null ? card : `${card} · ${os}`;
}

/** "linux", "win", "mac", "cros" from what the browser says its platform is ("Linux x86_64", "Windows", "macOS"…). */
export function osFromPlatform(platform: string | undefined): Os {
  const p = (platform ?? '').toLowerCase();
  if (p === '') return null;
  if (p.includes('cros') || p.includes('chrome os') || p.includes('chromeos')) return 'cros';
  if (p.includes('android')) return 'android';
  if (p.includes('linux')) return 'linux';
  if (p.includes('win')) return 'win';
  if (p.includes('mac')) return 'mac';
  return 'other';
}

/**
 * This computer's operating system; null when the browser can't say. Read from the browser, not
 * chrome.runtime.getPlatformInfo: the background page (an offscreen document) has only runtime messaging.
 */
export function currentOs(): Os {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return osFromPlatform(nav.userAgentData?.platform || nav.platform);
}
