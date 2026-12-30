// Reads a ZIP as package.mjs writes it (and the stores accept it), without a program from outside: the start-up test
// unpacks the release ZIPs themselves (browserStartup.mjs). Damage is an error, never a file left out.

import { crc32, inflateRawSync } from 'node:zlib';

/** The files of the ZIP [bytes]: path (with forward slashes) → contents. */
export function unzip(bytes) {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a ZIP: it has no end record.');
  const files = new Map();
  let at = bytes.readUInt32LE(end + 16);
  for (let i = bytes.readUInt16LE(end + 10); i > 0; i--) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged ZIP: its list of files is broken.');
    const method = bytes.readUInt16LE(at + 10);
    const crc = bytes.readUInt32LE(at + 16);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (name.endsWith('/')) continue;
    if (method !== 0 && method !== 8) throw new Error(`${name}: packed in a way (${method}) this can't read.`);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const packed = bytes.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(packed) : packed;
    if (crc32(data) !== crc) throw new Error(`${name}: damaged in the ZIP.`);
    files.set(name, data);
  }
  if (files.size === 0) throw new Error('The ZIP has no files.');
  return files;
}
