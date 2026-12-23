// Firefox runs a program for the graphics card up to 19 times slower than Chrome when its work is in short loops of a
// fixed length over small arrays, as in the AI's matrix programs (measured in Firefox 162 on Windows, 2026-12-23:
// docs/firefox.md). Writing such loops out as straight-line code brings them to Chrome's speed: the same arithmetic
// in the same order, so the same fingerprints. Only Firefox's build does this (embedder.ts).

/** GPUDevice.prototype: the call this wraps. */
export interface GpuPrograms { createShaderModule(descriptor: { code: string }): unknown }

/** From now on, every program created gets its fixed loops written out, if it is of the slow kind. */
export function speedUpLoops(device: GpuPrograms): void {
  const { createShaderModule } = device;
  device.createShaderModule = function (descriptor) {
    return createShaderModule.call(this, { ...descriptor, code: faster(descriptor.code) });
  };
}

/** The slow programs all share arrays between threads; the others are left as they are. */
function faster(code: string): string {
  if (!code.includes('var<workgroup>')) return code;
  try {
    return writeOutLoops(code);
  } catch (error) {
    console.warn('Photo Cleaner: a program for the graphics card could not be sped up for Firefox; it runs as it is', error);
    return code;
  }
}

/** The most copies of a loop's innermost body: the AI's largest loop needs 272, and the program must stay quick to compile. */
const MOST_COPIES = 700;

type Constants = ReadonlyMap<string, number>;

/**
 * [code] (WGSL) with every loop whose length it states itself (`for (var i = 0; i < 16; i++)`, or a constant for the
 * 16) written out. Any other loop is left alone, also one that is left early, that changes its own counter, or that
 * waits for other threads.
 */
export function writeOutLoops(code: string): string {
  return written(code, constantsOf(code)).text;
}

/** The program's named whole numbers. A name also used for something else is left out: which one is meant isn't worked out. */
function constantsOf(code: string): Constants {
  const constants = new Map<string, number>();
  for (const [, name, value] of code.matchAll(/\bconst\s+(\w+)\s*(?::\s*\w+\s*)?=\s*([^;]+);/g)) {
    const declared = code.match(new RegExp(`\\b(?:const|let|var)\\s+${name}\\b|\\b${name}\\s*:`, 'g')) ?? [];
    const number = wholeNumber(value, constants);
    if (number !== null && declared.length === 1) constants.set(name, number);
  }
  return constants;
}

const LOOP = /\bfor\s*\(\s*var\s+(\w+)\s*(?::\s*(\w+)\s*)?=\s*(\d+)(u?)\s*;\s*\1\s*<\s*([^;]+);\s*(?:\1\s*\+\+|\1\s*\+=\s*([^;{]+?)|\1\s*=\s*\1\s*\+\s*([^;{]+?))\s*\)\s*\{/g;

function written(code: string, constants: Constants): { text: string; copies: number } {
  const loop = new RegExp(LOOP);
  let text = '';
  let copies = 1;
  let at = 0;
  for (let found = loop.exec(code); found !== null; found = loop.exec(code)) {
    const [head, name, type, first, unsigned, limitText, step1, step2] = found;
    const start = found.index + head.length;
    const end = closingBrace(code, start);
    const body = written(code.slice(start, end), constants);
    const from = Number(first);
    const limit = wholeNumber(limitText, constants);
    const step = step1 ?? step2 ? wholeNumber(step1 ?? step2, constants) : 1;
    const times = limit === null || step === null || step <= 0 ? null : Math.max(0, Math.ceil((limit - from) / step));
    text += code.slice(at, found.index);
    if (times !== null && times * body.copies <= MOST_COPIES && canBeCopied(body.text, name)) {
      const counterType = type ?? (unsigned ? 'u32' : 'i32');
      for (let i = 0; i < times; i++) text += `{ let ${name} : ${counterType} = ${from + i * step!};${body.text}}\n`;
      copies += times * body.copies;
    } else {
      text += `${head}${body.text}}`;
      copies += body.copies;
    }
    at = end + 1;
    loop.lastIndex = at;
  }
  return { text: text + code.slice(at), copies };
}

/** Where the block that starts at [start], just after its "{", ends. */
function closingBrace(code: string, start: number): number {
  let depth = 1;
  for (let i = start; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return i;
  }
  throw new Error('A loop in the program has no end');
}

function canBeCopied(body: string, counter: string): boolean {
  if (/\b(?:break|continue|\w*Barrier|workgroupUniformLoad)\b/.test(body)) return false;
  return !new RegExp(`\\b${counter}\\s*(?:\\+\\+|--|(?:[-+*/%&|^]|<<|>>)?=(?!=))|&\\s*${counter}\\b`).test(body);
}

/** The value of [text] when it is whole numbers and [constants] with + - * / and brackets; null for anything else. */
function wholeNumber(text: string, constants: Constants): number | null {
  const parts = text.match(/\w+|[^\s\w]/g) ?? [];
  let at = 0;
  const single = (): number => {
    const part = parts[at++];
    if (part === '(' || ((part === 'i32' || part === 'u32') && parts[at++] === '(')) {
      const inside = sum();
      return parts[at++] === ')' ? inside : NaN;
    }
    if (part === undefined) return NaN;
    return /^\d+[iu]?$/.test(part) ? parseInt(part, 10) : constants.get(part) ?? NaN;
  };
  const product = (): number => {
    let value = single();
    while (parts[at] === '*' || parts[at] === '/') value = parts[at++] === '*' ? value * single() : Math.trunc(value / single());
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (parts[at] === '+' || parts[at] === '-') value = parts[at++] === '+' ? value + product() : value - product();
    return value;
  };
  const value = sum();
  return at === parts.length && Number.isSafeInteger(value) ? value : null;
}
