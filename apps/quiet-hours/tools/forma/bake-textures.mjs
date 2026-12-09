import sharp from 'sharp';
import { mkdir, copyFile, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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

// Keep bounded fine surface detail while removing stains and albedo chroma.
for (const name of sets) {
  const dir = `public/assets/textures/${name}`;
  await mkdir(dir, { recursive: true });
  for (const map of ['diff', 'nor_gl', 'rough']) {
    const source = `.tmp/textures/${name}-${map}_1k.bin`;
    const target = `${dir}/${name}_${map}_1k.jpg`;
    if (name === 'white_plaster_02' && map === 'diff') {
      const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      for (let i = 0; i < data.length; i += info.channels) {
        const luma = (data[i] + data[i + 1] + data[i + 2]) / 3;
        const detail = Math.max(-7, Math.min(7, (luma - 134) * 0.075));
        data[i] = 237 + detail;
        data[i + 1] = 235 + detail;
        data[i + 2] = 230 + detail;
      }
      await sharp(data, { raw: info }).jpeg({ quality: 94 }).toFile(target);
    } else await copyFile(source, target);
    console.log(target, (await stat(target)).size);
  }
}
const dir = 'public/assets/textures/fabric';
await mkdir(dir, { recursive: true });
for (const map of ['Color', 'NormalGL', 'Roughness']) {
  const source = `.tmp/fabric/Fabric001_1K-JPG_${map}.jpg`;
  const target = `${dir}/Fabric001_1K-JPG_${map}.jpg`;
  if (map === 'Color') {
    const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < data.length; i += info.channels) {
      const detail = Math.max(-10, Math.min(10, ((data[i] + data[i + 1] + data[i + 2]) / 3 - 192) * 0.22));
      data[i] = 225 + detail;
      data[i + 1] = 224 + detail;
      data[i + 2] = 220 + detail;
    }
    await sharp(data, { raw: info }).jpeg({ quality: 94 }).toFile(target);
  } else await copyFile(source, target);
  console.log(target, (await stat(target)).size);
}
