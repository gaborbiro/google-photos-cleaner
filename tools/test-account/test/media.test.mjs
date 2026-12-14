import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { exifTime, HEIGHT, photoJpeg, WIDTH, writeVideo } from '../media.mjs';
import { makePlan } from '../plan.mjs';

const plan = makePlan();
const first = (variant) => plan.items.find((i) => i.variant === variant);

test('EXIF times are written in EXIF\'s own form', () => {
  assert.equal(exifTime(Date.UTC(2019, 6, 4, 13, 5, 9)), '2019:07:04 13:05:09');
});

test('a photo is a JPEG of the full size with its taken time in the EXIF', async () => {
  const item = first('original');
  const bytes = await photoJpeg(item);
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.width, WIDTH);
  assert.equal(meta.height, HEIGHT);
  assert.ok(meta.exif.includes(Buffer.from(exifTime(item.takenAtMs))), 'the taken time is in the EXIF');
});

test('each variant draws, and a resaved copy has the same size but other bytes', async () => {
  for (const variant of ['resaved', 'cropped', 'brighter', 'smaller', 'shifted']) {
    const copy = first(variant);
    const bytes = await photoJpeg(copy);
    assert.ok(bytes.length > 10_000, `${variant} is drawn`);
    if (variant === 'resaved') {
      const original = await photoJpeg(plan.items.find((i) => i.id === copy.of));
      assert.notDeepEqual(bytes, original, 'Google would keep only one of two identical files');
      assert.equal((await sharp(bytes).metadata()).width, WIDTH);
    }
    if (variant === 'smaller') assert.equal((await sharp(bytes).metadata()).width, Math.round(WIDTH * 0.6));
  }
});

test('different scenes draw different pictures', async () => {
  const [a, b] = plan.items.filter((i) => i.variant === 'original').slice(0, 2);
  const small = async (item) => sharp(await photoJpeg(item)).resize(16, 12).raw().toBuffer();
  assert.notDeepEqual(await small(a), await small(b));
});

test('a video is an MP4 file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-test-video-'));
  try {
    const path = join(dir, 'v.mp4');
    await writeVideo(plan.items.find((i) => i.kind === 'video'), path);
    assert.ok(statSync(path).size > 10_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
