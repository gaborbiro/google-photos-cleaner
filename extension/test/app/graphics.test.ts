import { describe, expect, it, vi } from 'vitest';
import { currentOs, graphicsText, NoGraphicsError, noGraphicsText, osCode, osFromPlatform, probeGraphics } from '../../src/app/ai/graphics';

describe('graphics card access (WebGPU)', () => {
  it('tells a browser without WebGPU from one that offers no graphics card', async () => {
    expect(await probeGraphics(undefined)).toEqual({ kind: 'no-webgpu' });
    expect(await probeGraphics({ requestAdapter: async () => null })).toEqual({ kind: 'no-card' });
    expect(await probeGraphics({ requestAdapter: async () => ({ info: { vendor: 'Intel', architecture: 'gen-12lp' } }) }))
      .toEqual({ kind: 'card', name: 'intel / gen-12lp' });
    expect(await probeGraphics({ requestAdapter: async () => ({}) })).toEqual({ kind: 'card', name: null });
  });

  it('asks for the stronger graphics card when there are two', async () => {
    let asked: unknown;
    await probeGraphics({ requestAdapter: async (options) => { asked = options; return null; } });
    expect(asked).toEqual({ powerPreference: 'high-performance' });
  });

  it('a browser without WebGPU is told to update or switch browser', () => {
    expect(noGraphicsText({ kind: 'no-webgpu' }, 'linux')).toBe(
      'This browser cannot use the graphics card (WebGPU), which the AI analysis needs. Update the browser, or try Chrome or Edge.');
  });

  it('on Linux, no graphics card is explained as Chrome\'s Linux limit, not an old browser', () => {
    const text = noGraphicsText({ kind: 'no-card' }, 'linux');
    expect(text).toContain('Chrome on Linux');
    expect(text).toContain('chrome://gpu');
    expect(text).not.toContain('try Chrome');
  });

  it('on Linux, no graphics card comes with the Chrome start-up options that have made WebGPU work', () => {
    const text = noGraphicsText({ kind: 'no-card' }, 'linux');
    expect(text).toContain('--ozone-platform=x11 --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE');
    expect(noGraphicsText({ kind: 'no-card' }, 'win')).not.toContain('--use-angle');
  });

  it('elsewhere, no graphics card points to Chrome and the graphics driver', () => {
    for (const os of ['win', 'mac', null]) {
      const text = noGraphicsText({ kind: 'no-card' }, os);
      expect(text).toContain('Update Chrome and the graphics driver');
      expect(text).not.toContain('Linux');
    }
  });

  it('Copy diagnostics says which card, or why there is none, and on which system', () => {
    expect(graphicsText({ kind: 'card', name: 'intel / gen-12lp' }, 'win')).toBe('intel / gen-12lp · win');
    expect(graphicsText({ kind: 'card', name: null }, null)).toBe('unknown card');
    expect(graphicsText({ kind: 'no-card' }, 'linux')).toBe('none, WebGPU offers no graphics card · linux');
    expect(graphicsText({ kind: 'no-webgpu' }, 'linux')).toBe('none, no WebGPU in this browser · linux');
    expect(graphicsText(null, 'linux')).toBe('unknown · linux');
  });
});

describe('the system code in usage statistics', () => {
  it('names the system family, other for one not listed, unknown when the browser did not say', () => {
    expect(['linux', 'win', 'mac', 'cros', 'android'].map(osCode)).toEqual(['linux', 'win', 'mac', 'cros', 'android']);
    expect(osCode('other')).toBe('other');
    expect(osCode('freebsd')).toBe('other');
    expect(osCode(null)).toBe('unknown');
  });

  it('an error for no graphics card says which kind by its name and keeps the system', () => {
    const none = new NoGraphicsError({ kind: 'no-card' }, 'text', 'linux');
    expect(none).toMatchObject({ name: 'NoGraphicsCardError', reason: 'no_graphics_card', os: 'linux', message: 'text' });
    expect(new NoGraphicsError({ kind: 'no-webgpu' }, 'text', null)).toMatchObject({ name: 'NoWebGpuError', reason: 'no_webgpu', os: null });
  });
});

describe('the operating system', () => {
  it('is read from what the browser says its platform is', () => {
    expect(osFromPlatform('Linux')).toBe('linux');
    expect(osFromPlatform('Linux x86_64')).toBe('linux');
    expect(osFromPlatform('Windows')).toBe('win');
    expect(osFromPlatform('Win32')).toBe('win');
    expect(osFromPlatform('macOS')).toBe('mac');
    expect(osFromPlatform('MacIntel')).toBe('mac');
    expect(osFromPlatform('Chrome OS')).toBe('cros');
    expect(osFromPlatform('CrOS')).toBe('cros');
    expect(osFromPlatform('')).toBeNull();
    expect(osFromPlatform(undefined)).toBeNull();
  });

  it('needs nothing but the browser, so it works in the background page (an offscreen document)', () => {
    vi.stubGlobal('chrome', new Proxy({}, { get: () => { throw new TypeError('not available in an offscreen document'); } }));
    vi.stubGlobal('navigator', { userAgentData: { platform: 'Linux' }, platform: 'Linux x86_64' });
    try {
      expect(currentOs()).toBe('linux');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
