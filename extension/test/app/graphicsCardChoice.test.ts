// On a laptop with a built-in and a separate graphics card, the AI must ask for the fast one: left to choose, Firefox
// on Windows ran it on the built-in Intel card at ~1.5 photos a second while the NVIDIA card sat idle.

import { expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ backends: { onnx: { wasm: {} as Record<string, unknown>, webgpu: {} as Record<string, unknown> } } }));
vi.mock('@huggingface/transformers', () => ({ env }));

it('asks the AI runtime for the high-performance graphics card', async () => {
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => `chrome-extension://x/${path}` } });

  await import('../../src/app/ai/embedder');

  expect(env.backends.onnx.webgpu.powerPreference).toBe('high-performance');
  vi.unstubAllGlobals();
});

it('in Firefox only, results are awaited with a timer from a worker and slow loops are written out, set up once per page', async () => {
  for (const [browser, workers] of [['chrome', 0], ['firefox', 1]] as const) {
    vi.resetModules();
    vi.doMock('../../src/app/shared/version', async (actual) => ({ ...(await actual<object>()), BROWSER: browser }));
    const started: string[] = [];
    vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => `moz-extension://x/${path}` } });
    vi.stubGlobal('Worker', class { constructor(url: string) { started.push(url); } });
    const mapAsync = () => Promise.resolve();
    const GPUBuffer = class { declare mapAsync: () => Promise<void>; };
    GPUBuffer.prototype.mapAsync = mapAsync;
    const GPUAdapter = class { requestDevice() { return Promise.resolve(); } };
    const createShaderModule = () => {};
    const GPUDevice = class { declare createShaderModule: () => void; };
    GPUDevice.prototype.createShaderModule = createShaderModule;
    vi.stubGlobal('GPUDevice', GPUDevice);
    vi.stubGlobal('GPUBuffer', GPUBuffer);
    vi.stubGlobal('GPUAdapter', GPUAdapter);
    const { TransformersEmbedder } = await import('../../src/app/ai/embedder');

    // No graphics card here, so loading stops there, after the set-up.
    await expect(new TransformersEmbedder().load(() => {})).rejects.toThrow('graphics card');
    await expect(new TransformersEmbedder().load(() => {})).rejects.toThrow('graphics card');

    expect(started).toEqual(Array(workers).fill('moz-extension://x/tick-worker.js'));
    expect(GPUBuffer.prototype.mapAsync === mapAsync).toBe(browser === 'chrome');
    expect(GPUDevice.prototype.createShaderModule === createShaderModule).toBe(browser === 'chrome');
  }
  vi.doUnmock('../../src/app/shared/version');
  vi.unstubAllGlobals();
});
