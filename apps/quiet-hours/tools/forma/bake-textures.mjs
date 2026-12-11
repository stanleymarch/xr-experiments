import sharp from 'sharp';
import { mkdir, stat, writeFile } from 'node:fs/promises';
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
