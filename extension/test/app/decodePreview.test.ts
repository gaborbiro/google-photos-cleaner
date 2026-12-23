// A preview is decoded through a canvas. On the graphics card, one canvas per photo, left there until
// garbage collection ran, took memory the AI model needed: on Linux with NVIDIA, Chrome could no
// longer create one after ~900 photos and the AI runtime failed in the same second.

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@huggingface/transformers', () => ({ env: { backends: { onnx: { wasm: {}, webgpu: {} } } } }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('decoding a preview', () => {
  it('reads the pixels through a canvas kept in ordinary memory, emptied straight away', async () => {
    const canvases: { width: number; height: number; options: unknown }[] = [];
    let closed = 0;
    vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => `chrome-extension://x/${path}` } });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 1, close: () => void closed++ }));
    vi.stubGlobal('OffscreenCanvas', class {
      options: unknown;
      constructor(public width: number, public height: number) {
        canvases.push(this as unknown as { width: number; height: number; options: unknown });
      }
      getContext(_kind: string, options?: unknown) {
        this.options = options;
        return {
          drawImage: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(9), width: w, height: h }),
        };
      }
    });
    const { decodePreview } = await import('../../src/app/ai/embedder');

    const image = await decodePreview({ contentType: 'image/jpeg', bytes: new Uint8Array([1, 2]) });

    expect(image).toMatchObject({ width: 2, height: 1 });
    expect(image.data).toHaveLength(8);
    expect(canvases).toHaveLength(1);
    expect(canvases[0]!.options).toEqual({ willReadFrequently: true });
    expect(canvases[0]).toMatchObject({ width: 0, height: 0 });
    expect(closed).toBe(1);
  });
});
