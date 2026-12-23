// Firefox runs loops of a fixed length over small arrays many times slower than Chrome, so its build writes them out
// before the graphics card's programs are made. The fingerprints must stay the same: same work, same order.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { speedUpLoops, writeOutLoops } from '../../src/app/ai/fastLoops';

/** Runs a simple program (loops, sums, arrays) as JavaScript, with [length] as a number known only when it runs. */
function run(code: string, length = 3): unknown {
  const js = code.replace(/\b(\d+)u\b/g, '$1').replace(/\b(var|let|const) (\w+)\s*:\s*\w+/g, '$1 $2');
  return Function('length', `const steps = [];\n${js}\nreturn steps;`)(length);
}
const loopsIn = (code: string) => code.match(/\bfor\b/g)?.length ?? 0;

describe('writing out loops', () => {
  it('does the same steps in the same order, whichever way the loop is written', () => {
    for (const [loop, steps] of [
      ['for (var i = 0; i < 4; i++) { steps.push(i); }', [0, 1, 2, 3]],
      ['for (var i = 0u; i < 4u; i++) { steps.push(i); }', [0, 1, 2, 3]],
      ['for (var i : u32 = 1; i < 8; i += 3) { steps.push(i); }', [1, 4, 7]],
      ['for (var i = 0; i < 6; i = i + 2) { steps.push(i); }', [0, 2, 4]],
      ['const N : u32 = 12; const HALF = N / (2u + 2u); for (var i = 0u; i < HALF; i++) { steps.push(i); }', [0, 1, 2]],
      ['for (var i = 5; i < 5; i++) { steps.push(i); }', []],
    ] as const) {
      const out = writeOutLoops(loop);
      expect(loopsIn(out), loop).toBe(0);
      expect(run(out), loop).toEqual(steps);
    }
  });

  it('writes out loops within loops, and those inside a loop whose length is only known when it runs', () => {
    const code = `
      for (var block = 0u; block < length; block++) {
        for (var b = 0u; b < 2u; b++) { if (b < 5) { for (var m = 0u; m < 3u; m++) { steps.push(block * 100 + b * 10 + m); } } }
        steps.push(-1);
      }`;
    const out = writeOutLoops(code);
    expect(loopsIn(out)).toBe(1);
    expect(run(out)).toEqual(run(code));
  });

  it('gives the counter the type it had', () => {
    const typeOf = (loop: string) => /let i : (\w+) = 0;/.exec(writeOutLoops(loop))?.[1];
    expect(typeOf('for (var i = 0; i < 2; i++) { }')).toBe('i32');
    expect(typeOf('for (var i = 0u; i < 2; i++) { }')).toBe('u32');
    expect(typeOf('for (var i : u32 = 0; i < i32(2); i++) { }')).toBe('u32');
  });

  it.each([
    ['its length is not known', 'for (var i = 0u; i < uniforms.n; i++) { work(i); }'],
    ['its step is not known', 'for (var i = 0u; i < 64; i += uniforms.n) { work(i); }'],
    ['it can be left early', 'for (var i = 0; i < 4; i++) { if (done) { break; } work(i); }'],
    ['it can skip a turn', 'for (var i = 0; i < 4; i++) { if (skip) { continue; } work(i); }'],
    ['it changes its own counter', 'for (var i = 0; i < 4; i++) { i += 1; work(i); }'],
    ['it hands its counter to a function that may change it', 'for (var i = 0; i < 4; i++) { work(&i); }'],
    ['it waits for the other threads', 'for (var i = 0; i < 4; i++) { workgroupBarrier(); work(i); }'],
    ['it would get too long', 'for (var i = 0; i < 100; i++) { for (var j = i; j < 100; j++) { work(j); } for (var k = 0; k < 9; k++) { work(k); } }'.replace('var j = i', 'var j = 0')],
    ['its length is a name used for two things', 'const n = 4; fn f(n : u32) { for (var i = 0u; i < n; i++) { work(i); } }'],
  ])('leaves a loop alone when %s', (_, code) => {
    expect(writeOutLoops(code)).toContain(code.slice(code.indexOf('for'), code.indexOf('{', code.indexOf('for'))));
  });
});

describe('the programs Firefox gets', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  /** What the graphics card is given for [code]. */
  function given(code: string): { code: string; label?: string } {
    const createShaderModule = vi.fn((descriptor: { code: string; label?: string }) => descriptor);
    const device = { createShaderModule };
    speedUpLoops(device);
    return device.createShaderModule({ code, label: 'MatMul' });
  }

  it('are rewritten only when threads share an array in them, as in the slow ones', () => {
    const loop = 'for (var i = 0; i < 4; i++) { tile[i] = 0; }';
    expect(given(loop)).toEqual({ code: loop, label: 'MatMul' });
    const slow = given(`var<workgroup> tile : array<f32, 4>; ${loop}`);
    expect(slow.label).toBe('MatMul');
    expect(loopsIn(slow.code)).toBe(0);
  });

  it('are given as they are when one cannot be read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const code = 'var<workgroup> tile : array<f32, 4>; for (var i = 0; i < 4; i++) { // {\n tile[i] = 0; }';
    expect(given(code).code).toBe(code);
    expect(warn).toHaveBeenCalledOnce();
  });
});
