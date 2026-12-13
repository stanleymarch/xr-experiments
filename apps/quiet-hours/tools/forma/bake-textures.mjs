import sharp from 'sharp';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** sRGB 0..255 in and out; the hue is kept, so the grain stays where it was. */
function muteWood(red, green, blue) {
  const r = red / 255, g = green / 255, b = blue / 255, top = Math.max(r, g, b), bottom = Math.min(r, g, b), delta = top - bottom;
  let hue = 0;
  if (delta > 0) {
    if (top === r) hue = ((g - b) / delta) % 6;
    else if (top === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
  }
  const saturation = top === 0 ? 0 : delta / top, value = top ** 0.72;
  const chroma = value * saturation * 0.38, x = chroma * (1 - Math.abs((hue % 2) - 1)), m = value - chroma;
  const sector = ((hue % 6) + 6) % 6;
  const [rp, gp, bp] = sector < 1 ? [chroma, x, 0] : sector < 2 ? [x, chroma, 0] : sector < 3 ? [0, chroma, x] : sector < 4 ? [0, x, chroma] : sector < 5 ? [x, 0, chroma] : [chroma, 0, x];
  return [Math.round((rp + m) * 255), Math.round((gp + m) * 255), Math.round((bp + m) * 255)];
}
// Explicit development-only download: node tools/forma/bake-textures.mjs --download
// Without that flag, rebake already staged sources without touching the network.
const sets = ['wood_floor', 'white_plaster_02', 'dark_wood'];
/**
 * The sky stays a Radiance HDR: the scene reads it as its background and as its IBL source, and
 * the SDK only reads HDR as light. A featureless overcast panorama read as a blank panel in the
 * window; this partly cloudy evening sky keeps clouds and a warm horizon. It ships at its 1K
 * size: the window is the room's one wide view, and at half that its clouds read as blur.
 */
const SKY = {
  source: '.tmp/sky/kloppenheim_06_puresky_1k.hdr',
  url: 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloppenheim_06_puresky_1k.hdr',
  factor: 1,
  target: 'public/assets/hdri/kloppenheim_06_puresky_1k.hdr',
};
if (process.argv.includes('--download')) {
  await mkdir('.tmp/textures', { recursive: true }); await mkdir('.tmp/fabric', { recursive: true });
  for (const name of sets) for (const map of ['diff', 'nor_gl', 'rough']) {
    const url = `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/${name}/${name}_${map}_1k.jpg`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Texture download HTTP ${response.status}: ${url}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const metadata = await sharp(bytes).metadata();
    if (metadata.format !== 'jpeg') throw new Error(`Expected JPEG, received ${metadata.format}: ${url}`);
    await writeFile(`.tmp/textures/${name}-${map}_1k.bin`, bytes);
  }
  const zip = await fetch('https://ambientcg.com/get?file=Fabric001_1K-JPG.zip');
  if (!zip.ok) throw new Error(`Fabric ZIP HTTP ${zip.status}`);
  await writeFile('.tmp/fabric/Fabric001_1K-JPG.zip', Buffer.from(await zip.arrayBuffer()));
  await promisify(execFile)('unzip', ['-o', '-q', '.tmp/fabric/Fabric001_1K-JPG.zip', 'Fabric001_1K-JPG_Color.jpg', 'Fabric001_1K-JPG_NormalGL.jpg', 'Fabric001_1K-JPG_Roughness.jpg', '-d', '.tmp/fabric']);
  await mkdir('.tmp/sky', { recursive: true });
  const sky = await fetch(SKY.url);
  if (!sky.ok) throw new Error(`Sky download HTTP ${sky.status}: ${SKY.url}`);
  await writeFile(SKY.source, Buffer.from(await sky.arrayBuffer()));
}

// WebP instead of the sources' JPEG: the same pixels at roughly a fifth of the bytes, which is what
// lets the room arrive on a slow link. Normals get the highest quality; they band first.
const quality = { diff: 82, nor_gl: 90, rough: 80 };
for (const name of sets) {
  const dir = `public/assets/textures/${name}`;
  await mkdir(dir, { recursive: true });
  for (const map of ['diff', 'nor_gl', 'rough']) {
    const source = `.tmp/textures/${name}-${map}_1k.bin`;
    const target = `${dir}/${name}_${map}_1k.webp`;
    if (name === 'white_plaster_02' && map === 'diff') {
      const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      for (let i = 0; i < data.length; i += info.channels) {
        const luma = (data[i] + data[i + 1] + data[i + 2]) / 3;
        const detail = Math.max(-7, Math.min(7, (luma - 134) * 0.075));
        data[i] = 237 + detail;
        data[i + 1] = 235 + detail;
        data[i + 2] = 230 + detail;
      }
      await sharp(data, { raw: info }).webp({ quality: quality[map] }).toFile(target);
    } else if (name === 'dark_wood' && map === 'diff') {
      // A muted domestic wood instead of the source's red mahogany: saturation × 0.38, lightness
      // lifted by a 0.72 gamma. Normal and roughness maps stay as delivered.
      const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      for (let i = 0; i < data.length; i += info.channels) {
        const [r, g, b] = muteWood(data[i], data[i + 1], data[i + 2]);
        data[i] = r; data[i + 1] = g; data[i + 2] = b;
      }
      await sharp(data, { raw: info }).webp({ quality: quality[map] }).toFile(target);
    } else await sharp(source).webp({ quality: quality[map] }).toFile(target);
    console.log(target, (await stat(target)).size);
  }
}
const dir = 'public/assets/textures/fabric';
await mkdir(dir, { recursive: true });
const fabricQuality = { Color: 82, NormalGL: 90, Roughness: 80 };
for (const map of ['Color', 'NormalGL', 'Roughness']) {
  const source = `.tmp/fabric/Fabric001_1K-JPG_${map}.jpg`;
  const target = `${dir}/Fabric001_1K_${map}.webp`;
  if (map === 'Color') {
    const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < data.length; i += info.channels) {
      const detail = Math.max(-10, Math.min(10, ((data[i] + data[i + 1] + data[i + 2]) / 3 - 192) * 0.22));
      data[i] = 225 + detail;
      data[i + 1] = 224 + detail;
      data[i + 2] = 220 + detail;
    }
    await sharp(data, { raw: info }).webp({ quality: fabricQuality[map] }).toFile(target);
  } else await sharp(source).webp({ quality: fabricQuality[map] }).toFile(target);
  console.log(target, (await stat(target)).size);
}

/** Radiance RGBE (new RLE, `-Y h +X w`) as linear RGB; scanline order is kept, bottom row first. */
function readSky(buffer) {
  let offset = 0;
  const line = () => {
    const end = buffer.indexOf(10, offset);
    const text = buffer.subarray(offset, end).toString('latin1');
    offset = end + 1;
    return text;
  };
  let format = '';
  for (let header = line(); header !== ''; header = line()) if (header.startsWith('FORMAT=')) format = header;
  if (format !== 'FORMAT=32-bit_rle_rgbe') throw new Error(`Expected a new-RLE Radiance sky, received "${format}"`);
  const layout = /^([+-])[XY] (\d+) ([+-])[XY] (\d+)$/.exec(line());
  if (!layout || layout[1] !== '-' || layout[3] !== '+') throw new Error(`Unsupported sky orientation: ${layout?.[0]}`);
  const height = Number(layout[2]), width = Number(layout[4]);
  const flat = buffer.subarray(offset);
  if (width < 8 || width > 32767 || flat[0] !== 2 || flat[1] !== 2 || flat[2] & 128) throw new Error('Expected a new-RLE Radiance sky');
  const linear = new Float32Array(width * height * 3);
  let cursor = 0;
  for (let scanline = 0; scanline < height; scanline++) {
    if (flat[cursor] !== 2 || flat[cursor + 1] !== 2 || ((flat[cursor + 2] << 8) | flat[cursor + 3]) !== width) throw new Error(`Sky scanline ${scanline} is not RLE`);
    const row = new Uint8Array(width * 4);
    let p = cursor + 4;
    for (let channel = 0; channel < 4; channel++) {
      let i = channel;
      while (i < row.length) {
        const count = flat[p++];
        if (count > 128) {
          const value = flat[p++];
          for (let k = 0; k < count - 128; k++, i += 4) row[i] = value;
        } else {
          for (let k = 0; k < count; k++, i += 4) row[i] = flat[p++];
        }
      }
    }
    cursor = p;
    for (let x = 0; x < width; x++) {
      const exponent = row[x * 4 + 3];
      const scale = exponent === 0 ? 0 : 2 ** (exponent - 128) / 255;
      for (let channel = 0; channel < 3; channel++) linear[(scanline * width + x) * 3 + channel] = row[x * 4 + channel] * scale;
    }
  }
  return { width, height, linear };
}

/** Box filter by a whole factor, in linear light. */
function resampleSky({ width, height, linear }, factor) {
  const outWidth = width / factor, outHeight = height / factor;
  const out = new Float32Array(outWidth * outHeight * 3);
  for (let y = 0; y < outHeight; y++) for (let x = 0; x < outWidth; x++) {
    for (let dy = 0; dy < factor; dy++) for (let dx = 0; dx < factor; dx++) {
      const source = ((y * factor + dy) * width + x * factor + dx) * 3;
      for (let channel = 0; channel < 3; channel++) out[(y * outWidth + x) * 3 + channel] += linear[source + channel] / (factor * factor);
    }
  }
  return { width: outWidth, height: outHeight, linear: out };
}

/** One channel of one scanline in Radiance new-RLE: runs of four or more equal bytes compress. */
function encodeChannel(bytes) {
  const out = [];
  let i = 0;
  const runStarts = (at) => at + 3 < bytes.length && bytes[at] === bytes[at + 1] && bytes[at] === bytes[at + 2] && bytes[at] === bytes[at + 3];
  while (i < bytes.length) {
    if (runStarts(i)) {
      let run = 4;
      while (i + run < bytes.length && bytes[i + run] === bytes[i] && run < 127) run++;
      out.push(run + 128, bytes[i]);
      i += run;
    } else {
      let literal = 1;
      while (i + literal < bytes.length && literal < 128 && !runStarts(i + literal)) literal++;
      out.push(literal, ...bytes.subarray(i, i + literal));
      i += literal;
    }
  }
  return out;
}

/** Linear RGB back to Radiance new-RLE RGBE: mantissa * 2^(exponent - 128) / 255, as three reads it. */
function encodeSky({ width, height, linear }) {
  const out = [Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`, 'latin1')];
  const channels = [new Uint8Array(width), new Uint8Array(width), new Uint8Array(width), new Uint8Array(width)];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = (y * width + x) * 3;
      const brightest = Math.max(linear[base], linear[base + 1], linear[base + 2]) * 255;
      // A zero exponent means black, so a power of zero is written as exponent 128 like any other.
      const alive = brightest > 1e-32;
      const power = alive ? Math.max(-127, Math.floor(Math.log2(brightest)) - 7) : 0;
      for (let channel = 0; channel < 3; channel++) {
        channels[channel][x] = alive ? Math.min(255, Math.max(1, Math.round(linear[base + channel] * 255 / 2 ** power))) : 0;
      }
      channels[3][x] = alive ? power + 128 : 0;
    }
    out.push(Buffer.from([2, 2, width >> 8, width & 255]));
    for (const channel of channels) out.push(Buffer.from(encodeChannel(channel)));
  }
  return Buffer.concat(out);
}

await mkdir('public/assets/hdri', { recursive: true });
const skySource = await readFile(SKY.source);
const sky = SKY.factor === 1 ? null : resampleSky(readSky(skySource), SKY.factor);
await writeFile(SKY.target, sky ? encodeSky(sky) : skySource);
console.log(SKY.target, (await stat(SKY.target)).size, sky ? `${sky.width}x${sky.height}` : 'as downloaded');
