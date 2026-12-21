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
