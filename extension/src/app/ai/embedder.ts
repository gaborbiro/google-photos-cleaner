// The AI model in the background page: EmbeddingGemma 2 through Transformers.js on the graphics
// card (WebGPU). The model's files are downloaded once and kept by the browser; the runtime is
// packed into the extension (dist-app/ort), because extensions may not load code from the internet.

import { AutoConfig, AutoModel, AutoProcessor, RawImage, env } from '@huggingface/transformers';
import type { Embedder } from './analysis';
import { MODEL_DOWNLOAD_BYTES, MODEL_DTYPE, MODEL_ID, MODEL_REVISION, type Detail } from './model';
import { asError, PlainError } from '../shared/errors';
import { BROWSER } from '../shared/version';
import { currentOs, NoGraphicsError, noGraphicsText, probeGraphics } from './graphics';
import { speedUpLoops, type GpuPrograms } from './fastLoops';
import { hastenResults, workerTicks, type GpuCalls } from './promptResults';
import type { RgbaImage } from './quality';

env.allowLocalModels = false;
const wasm = env.backends.onnx.wasm!;
wasm.wasmPaths = chrome.runtime.getURL('ort/');
// Multi-threaded WebAssembly needs cross-origin isolation; the graphics card does the work anyway.
wasm.numThreads = 1;
// On a laptop with two graphics cards, the browser otherwise gives the AI the built-in one (Firefox on Windows used
// the Intel card at ~1.5 photos a second while the NVIDIA card sat idle). The runtime passes this to
// navigator.gpu.requestAdapter() when it creates its device. It calls this setting deprecated in favour of handing it
// a device of our own, but then the device's limits and features would be ours to get right.
env.backends.onnx.webgpu!.powerPreference = 'high-performance';

/** The model's search-query prompt ("SearchQuery"), as the desktop app uses it; photos get no prompt. */
const QUERY_PREFIX = 'task: search result | query: ';

/** Room needed for the model besides what the browser already holds. */
const SPACE_MARGIN = 1.3;

type Processor = Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
type Model = Awaited<ReturnType<typeof AutoModel.from_pretrained>>;

export class TransformersEmbedder implements Embedder {
  private processor: Processor | null = null;
  private model: Model | null = null;
  /** The graphics card's device the model runs on, kept to give its memory back ([release]). */
  private device: { destroy(): void } | null = null;
  /** Set by [load] before it reads or downloads anything: whether the model's files had to be downloaded. */
  downloaded: boolean | undefined;

  async load(onProgress: (fraction: number) => void): Promise<void> {
    try {
      await this.loadModel(onProgress);
    } catch (error) {
      throw asError(error);
    }
  }

  private async loadModel(onProgress: (fraction: number) => void): Promise<void> {
    if (this.model) return;
    if (BROWSER === 'firefox') hastenFirefox();
    const access = await probeGraphics((navigator as Navigator & { gpu?: Parameters<typeof probeGraphics>[0] }).gpu);
    if (access.kind !== 'card') {
      const os = currentOs();
      throw new NoGraphicsError(access, noGraphicsText(access, os), os);
    }
    // Transformers.js reports progress while it reads its own cache too: only a download is reported on.
    const downloading = !(await modelFilesKept());
    this.downloaded = downloading;
    if (downloading) await checkSpace();
    const loaded = new Map<string, number>();
    // Every file counts, the tokenizer (fetched with the processor) included.
    const options = {
      revision: MODEL_REVISION,
      progress_callback: (p: { status: string; file?: string; loaded?: number }) => {
        if (!downloading || p.status !== 'progress' || !p.file || p.loaded === undefined) return;
        loaded.set(p.file, p.loaded);
        let total = 0;
        for (const bytes of loaded.values()) total += bytes;
        onProgress(Math.min(1, total / MODEL_DOWNLOAD_BYTES));
      },
    };
    const config = await AutoConfig.from_pretrained(MODEL_ID, options);
    (config as unknown as { audio_config: unknown }).audio_config = null; // images only: skips the audio encoder
    this.processor = await AutoProcessor.from_pretrained(MODEL_ID, options);
    this.model = await AutoModel.from_pretrained(MODEL_ID, { ...options, config, device: 'webgpu', dtype: MODEL_DTYPE });
    this.device = (await env.backends.onnx.webgpu!.device) as { destroy(): void };
    if (downloading) onProgress(1);
  }

  async embed(image: RgbaImage, detail: Detail): Promise<Float32Array> {
    if (!this.processor || !this.model) throw new Error('The AI model is not loaded');
    (this.processor as unknown as { image_processor: { max_soft_tokens: number } }).image_processor.max_soft_tokens = detail;
    const raw = new RawImage(image.data, image.width, image.height, 4).rgb();
    const output = (await (this.model as unknown as (inputs: unknown) => Promise<{ sentence_embedding: { data: Float32Array } }>)(
      await (this.processor as unknown as (text: null, image: RawImage) => Promise<unknown>)(null, raw),
    )).sentence_embedding.data;
    return normalise(output);
  }

  /**
   * Gives the graphics memory back before this page goes away. Firefox keeps a closed page's graphics memory (about 0.7 GB
   * for this model) until the browser is restarted, so every page the analysis opened and closed added that much
   * (measured 2026-12-27, Firefox 162: eight page loads, 1.2 GB to 4.7 GB in the graphics process). Destroying the
   * device frees it at once. Safe to call twice, and without a model.
   */
  release(): void {
    const device = this.device;
    this.device = null;
    this.model = null;
    this.processor = null;
    try {
      device?.destroy();
    } catch (error) {
      console.warn('Photo Cleaner: the graphics card could not be released', error);
    }
  }

  /** An L2-normalised fingerprint of a description, comparable with the photos' fingerprints. */
  async embedText(text: string): Promise<Float32Array> {
    if (!this.processor || !this.model) throw new Error('The AI model is not loaded');
    const output = (await (this.model as unknown as (inputs: unknown) => Promise<{ sentence_embedding: { data: Float32Array } }>)(
      await (this.processor as unknown as (texts: string[]) => Promise<unknown>)([QUERY_PREFIX + text]),
    )).sentence_embedding.data;
    return normalise(output);
  }
}

let hastened = false;
/** Firefox: results from the graphics card as soon as they are there (promptResults.ts), and its slow loops written out (fastLoops.ts), once per page. */
function hastenFirefox(): void {
  const { GPUAdapter, GPUBuffer, GPUDevice } = globalThis as unknown as Record<string, { prototype: unknown } | undefined>;
  if (hastened || !GPUAdapter || !GPUBuffer || !GPUDevice) return; // without WebGPU, probeGraphics says so
  hastened = true;
  const worker = new Worker(chrome.runtime.getURL('tick-worker.js'), { type: 'module' });
  worker.onerror = (event) => console.warn('Photo Cleaner: the timer for Firefox did not start; the analysis is slower without it', event.message);
  hastenResults({ adapter: GPUAdapter.prototype, buffer: GPUBuffer.prototype } as GpuCalls, workerTicks(worker));
  speedUpLoops(GPUDevice.prototype as GpuPrograms);
}

/**
 * Whether the model's files were downloaded before and the browser still keeps them (Transformers.js's
 * cache). A download cut short counts as kept: what is left then comes without a percentage.
 */
function modelFilesKept(): Promise<boolean> {
  return caches.has('transformers-cache');
}

/** Refuses to start a download that the disk can't hold, rather than failing half-way. */
async function checkSpace(): Promise<void> {
  const { quota, usage } = await navigator.storage.estimate();
  if (quota !== undefined && usage !== undefined && quota - usage < MODEL_DOWNLOAD_BYTES * SPACE_MARGIN) {
    throw new PlainError(`Not enough free disk space for the AI model: about ${Math.ceil((MODEL_DOWNLOAD_BYTES * SPACE_MARGIN) / 1e6)} MB is needed. Free up some space, then resume.`);
  }
}

function normalise(v: Float32Array): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const norm = Math.sqrt(sum);
  if (norm === 0) throw new Error('The AI model returned an empty fingerprint');
  return Float32Array.from(v, (x) => x / norm);
}

/**
 * A preview's bytes as pixels, decoded by the browser. The canvas stays in ordinary memory
 * (willReadFrequently), not on the graphics card, and is emptied straight away: one canvas per photo
 * left on the card until garbage collection ran is graphics memory the AI model needs (on Linux with
 * NVIDIA, the card ran out of room for one after ~900 photos and the AI runtime failed).
 */
export async function decodePreview(preview: { contentType: string; bytes: Uint8Array }): Promise<RgbaImage> {
  const bitmap = await createImageBitmap(new Blob([preview.bytes as BlobPart], { type: preview.contentType }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('No 2D canvas to read the preview');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return { data: pixels.data, width: pixels.width, height: pixels.height };
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
