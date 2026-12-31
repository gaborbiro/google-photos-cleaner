// What each photo costs the processor, measured for real: the CI's guard against a step that gets much
// heavier (a larger face model or input, a slower quality measure). Run on their own, after the other tests
// (npm run test:cpu, part of npm run full), so nothing else competes for the processor. The limits are about
// 2.5 times what they take here, so a slower CI machine passes; smaller drifts show in docs/speed-log.md.
// See "Speed" in AGENTS.md; simulated, the whole pipeline is in test/app/analysisSpeed.test.ts.

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FACE_INPUT } from '../../src/app/ai/faces';
import { PREVIEW_SIZE_PX } from '../../src/app/ai/model';
import { measureQuality } from '../../src/app/ai/quality';

const require = createRequire(import.meta.url);

/** The median of [runs] timings of [work], after [warmUps] that don't count. */
async function median(runs: number, work: () => Promise<unknown> | unknown, warmUps = 1): Promise<number> {
  for (let i = 0; i < warmUps; i++) await work();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await work();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)]!;
}

describe('what a photo costs the processor', () => {
  it('the face model: one look at a photo', async () => {
    const ort = require('onnxruntime-web') as typeof import('onnxruntime-web');
    ort.env.wasm.numThreads = 1; // as in the extension
    // fileURLToPath, not the URL's pathname: on Windows that is "/C:/…", which reads as C:\C:\….
    const session = await ort.InferenceSession.create(fileURLToPath(new URL('../../static-app/face/face_detection_yunet_2023mar.onnx', import.meta.url)), { executionProviders: ['wasm'] });
    const input = new ort.Tensor('float32', new Float32Array(3 * FACE_INPUT * FACE_INPUT).fill(128), [1, 3, FACE_INPUT, FACE_INPUT]);
    const ms = await median(5, () => session.run({ [session.inputNames[0]!]: input }));
    console.info(`face model: ${ms.toFixed(0)} ms per look`);
    expect(ms).toBeLessThan(130); // 51 ms measured (2026-12-07); twice per photo, in the face worker
  }, 60_000);

  it('the quality measure, on the background page\'s own thread', async () => {
    const data = new Uint8ClampedArray(PREVIEW_SIZE_PX * 384 * 4).map((_, i) => (i * 7919) % 256);
    // Its first runs take up to five times as long, until the JavaScript engine has optimised it: with one warm-up,
    // the median was sometimes one of those (3.0 to 7.9 ms on CI for the same code). A library is thousands of photos.
    const ms = await median(5, () => measureQuality({ data, width: PREVIEW_SIZE_PX, height: 384 }), 20);
    console.info(`quality: ${ms.toFixed(1)} ms per photo`);
    expect(ms).toBeLessThan(7); // 2.5 ms measured (2026-12-07)
  });
});
