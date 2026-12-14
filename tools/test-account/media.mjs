// The test account's photos and videos, drawn on this computer: made-up pictures (shapes, gradients, texture) from a
// plan item's scene seed, as JPEGs with the time they were "taken" in their EXIF, and short videos made with
// ffmpeg from such a picture. Nothing is downloaded and nothing personal goes in.

import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { randomFrom } from './plan.mjs';

export const WIDTH = 1600;
export const HEIGHT = 1200;

const hsl = (h, s, l) => `hsl(${h % 360},${s}%,${l}%)`;

/**
 * The picture of [scene] as SVG. Layouts differ (a horizon, stripes, a grid, scattered shapes, rings) so the
 * pictures don't all look alike to the AI model.
 */
export function sceneSvg(scene, width = WIDTH, height = HEIGHT) {
  const r = randomFrom(scene);
  const hue = r.int(0, 359);
  const parts = [];
  const shape = (h) => {
    const x = r.int(0, width), y = r.int(0, height), s = r.int(40, 420), fill = hsl(h, r.int(30, 95), r.int(15, 85)), o = (r.int(45, 100) / 100).toFixed(2);
    switch (r.int(0, 3)) {
      case 0: return `<circle cx="${x}" cy="${y}" r="${s / 2}" fill="${fill}" opacity="${o}"/>`;
      case 1: return `<rect x="${x - s / 2}" y="${y - s / 3}" width="${s}" height="${(s * 2) / 3}" fill="${fill}" opacity="${o}" transform="rotate(${r.int(0, 89)} ${x} ${y})"/>`;
      case 2: return `<ellipse cx="${x}" cy="${y}" rx="${s / 2}" ry="${s / 4}" fill="${fill}" opacity="${o}" transform="rotate(${r.int(0, 179)} ${x} ${y})"/>`;
      default: return `<polygon points="${x},${y - s / 2} ${x + s / 2},${y + s / 2} ${x - s / 2},${y + s / 2}" fill="${fill}" opacity="${o}"/>`;
    }
  };
  const layout = r.int(0, 4);
  if (layout === 0) {
    // A horizon: sky, sun, hills, ground.
    const horizon = r.int(height * 0.4, height * 0.7);
    parts.push(`<rect width="${width}" height="${horizon}" fill="url(#bg)"/>`);
    parts.push(`<circle cx="${r.int(100, width - 100)}" cy="${r.int(80, horizon - 80)}" r="${r.int(40, 140)}" fill="${hsl(r.int(30, 60), 90, 70)}"/>`);
    for (let i = 0; i < r.int(2, 5); i++) {
      const peak = r.int(0, width), top = r.int(horizon - 300, horizon - 40);
      parts.push(`<polygon points="${peak - r.int(200, 700)},${horizon} ${peak},${top} ${peak + r.int(200, 700)},${horizon}" fill="${hsl(hue + 120 + r.int(0, 60), 30, r.int(20, 45))}"/>`);
    }
    parts.push(`<rect y="${horizon}" width="${width}" height="${height - horizon}" fill="${hsl(hue + 90 + r.int(0, 60), 40, r.int(20, 50))}"/>`);
  } else if (layout === 1) {
    // Stripes at an angle.
    parts.push(`<rect width="${width}" height="${height}" fill="url(#bg)"/>`);
    const w = r.int(40, 200);
    const g = [];
    for (let x = -height; x < width + height; x += w * 2) g.push(`<rect x="${x}" y="${-height}" width="${w}" height="${height * 3}" fill="${hsl(hue + r.int(0, 180), 60, r.int(30, 70))}"/>`);
    parts.push(`<g transform="rotate(${r.int(-60, 60)} ${width / 2} ${height / 2})">${g.join('')}</g>`);
  } else if (layout === 2) {
    // A grid of tiles.
    const n = r.int(3, 9), tw = width / n, th = height / Math.max(2, Math.round(n * 0.75));
    for (let x = 0; x < width; x += tw) for (let y = 0; y < height; y += th) parts.push(`<rect x="${x}" y="${y}" width="${tw}" height="${th}" fill="${hsl(hue + r.int(0, 90), r.int(20, 90), r.int(15, 85))}"/>`);
  } else if (layout === 3) {
    // Rings around a point.
    parts.push(`<rect width="${width}" height="${height}" fill="url(#bg)"/>`);
    const cx = r.int(0, width), cy = r.int(0, height);
    for (let s = r.int(900, 1600); s > 20; s -= r.int(30, 140)) parts.push(`<circle cx="${cx}" cy="${cy}" r="${s}" fill="${hsl(hue + s / 7, 70, r.int(25, 75))}"/>`);
  } else {
    parts.push(`<rect width="${width}" height="${height}" fill="url(#bg)"/>`);
  }
  for (let i = 0; i < r.int(4, 24); i++) parts.push(shape(hue + r.int(0, 200)));
  const texture = (r.int(2, 30) / 1000).toFixed(3);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<defs><linearGradient id="bg" x1="0" y1="0" x2="${r.int(0, 1)}" y2="1"><stop offset="0" stop-color="${hsl(hue, 70, r.int(40, 80))}"/><stop offset="1" stop-color="${hsl(hue + r.int(20, 160), 60, r.int(15, 60))}"/></linearGradient>
<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="${texture}" numOctaves="2" seed="${r.int(1, 999)}"/><feColorMatrix type="saturate" values="0"/><feBlend in="SourceGraphic" mode="multiply"/></filter></defs>
<g filter="url(#grain)">${parts.join('')}</g></svg>`;
}

/** EXIF's way of writing a time: "YYYY:MM:DD HH:MM:SS", here the plan's UTC clock (the photo's own local time). */
export function exifTime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':');
}

/** A plan photo as JPEG bytes: its scene, changed as its [variant] says, with its time and id in the EXIF. */
export async function photoJpeg(item) {
  if (item.kind !== 'photo') throw new Error(`${item.id} is not a photo`);
  let image = sharp(Buffer.from(sceneSvg(item.scene)));
  let quality = 90;
  switch (item.variant) {
    case 'original': break;
    case 'resaved': quality = 82; break;
    case 'cropped': image = sharp(await image.png().toBuffer()).extract({ left: 96, top: 72, width: WIDTH - 192, height: HEIGHT - 144 }); break;
    case 'brighter': image = image.modulate({ brightness: 1.12 }); break;
    case 'smaller': image = image.resize(Math.round(WIDTH * 0.6)); break;
    case 'shifted': image = sharp(await image.png().toBuffer()).extract({ left: 160, top: 0, width: WIDTH - 160, height: HEIGHT - 60 }).modulate({ brightness: 0.94, hue: 8 }); break;
    default: throw new Error(`Unknown variant ${item.variant} of ${item.id}`);
  }
  const time = exifTime(item.takenAtMs);
  return image
    .jpeg({ quality })
    .withExif({ IFD0: { ImageDescription: `Photo Cleaner test ${item.id}`, DateTime: time, Make: 'Photo Cleaner', Model: 'Test account filler' }, IFD2: { DateTimeOriginal: time, DateTimeDigitized: time } })
    .toBuffer();
}

/** The ffmpeg found on this computer's PATH, or an error saying it is needed. */
export function ffmpegPath() {
  const found = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { encoding: 'utf8' });
  const path = found.status === 0 ? found.stdout.split(/\r?\n/)[0].trim() : '';
  if (!path) throw new Error('ffmpeg is needed for the videos: install it (winget install Gyan.FFmpeg) so it is on the PATH.');
  return path;
}

/** A plan video as an MP4 file at [outPath]: 4 seconds slowly zooming into its scene, with its time as creation time. */
export async function writeVideo(item, outPath, ffmpeg = ffmpegPath()) {
  if (item.kind !== 'video') throw new Error(`${item.id} is not a video`);
  const still = await sharp(Buffer.from(sceneSvg(item.scene, 1280, 720))).png().toBuffer();
  const run = spawnSync(ffmpeg, [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-i', 'pipe:0',
    '-vf', "zoompan=z='min(zoom+0.0015,1.2)':d=120:s=1280x720:fps=30", '-t', '4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    '-metadata', `creation_time=${new Date(item.takenAtMs).toISOString()}`,
    outPath,
  ], { input: still });
  if (run.status !== 0) throw new Error(`ffmpeg failed for ${item.id}: ${run.stderr?.toString().trim() || run.error?.message}`);
}
