export interface AssetCredit {
  name: string;
  source: string;
  author: string;
  license: string;
  licenseUrl: string;
  files: { path: string; bytes: number; width?: number; height?: number }[];
  modifications: string;
}

/** Actual delivered file sizes, not repository/ZIP estimates. All maps are WebP re-encoded from the sources' JPEG. */
export const ASSET_CREDITS: readonly AssetCredit[] = [
  {
    name: 'Wood Floor', source: 'https://polyhaven.com/a/wood_floor', author: 'Dimitrios Savva', license: 'CC0-1.0', licenseUrl: 'https://polyhaven.com/license',
    files: [
      { path: 'assets/textures/wood_floor/wood_floor_diff_1k.webp', bytes: 129764, width: 1024, height: 1024 },
      { path: 'assets/textures/wood_floor/wood_floor_nor_gl_1k.webp', bytes: 28414, width: 1024, height: 1024 },
      { path: 'assets/textures/wood_floor/wood_floor_rough_1k.webp', bytes: 70126, width: 1024, height: 1024 },
    ], modifications: 'Unmodified 1K maps, NormalGL; UV tile 1.7 m. Re-encoded from JPEG to WebP (albedo 82, normal 90, roughness 80) to cut the download.',
  },
  {
    name: 'White Plaster 02', source: 'https://polyhaven.com/a/white_plaster_02', author: 'Rob Tuytel', license: 'CC0-1.0', licenseUrl: 'https://polyhaven.com/license',
    files: [
      { path: 'assets/textures/white_plaster_02/white_plaster_02_diff_1k.webp', bytes: 2604, width: 1024, height: 1024 },
      { path: 'assets/textures/white_plaster_02/white_plaster_02_nor_gl_1k.webp', bytes: 258624, width: 1024, height: 1024 },
      { path: 'assets/textures/white_plaster_02/white_plaster_02_rough_1k.webp', bytes: 63734, width: 1024, height: 1024 },
    ], modifications: 'Albedo rebaked to warm-neutral RGB 237/235/230 with bounded fine tonal detail, removing dark stains. NormalGL and roughness unchanged. Source albedo was 527219 bytes; reproducible bake in tools/forma/bake-textures.mjs. All maps encoded as WebP (albedo 82, normal 90, roughness 80) to cut the download.',
  },
  {
    name: 'Dark Wood', source: 'https://polyhaven.com/a/dark_wood', author: 'Dario Barresi (baking), Dimitrios Savva (photography), Rico Cilliers (tiling)', license: 'CC0-1.0', licenseUrl: 'https://polyhaven.com/license',
    files: [
      { path: 'assets/textures/dark_wood/dark_wood_diff_1k.webp', bytes: 129982, width: 1024, height: 1024 },
      { path: 'assets/textures/dark_wood/dark_wood_nor_gl_1k.webp', bytes: 25582, width: 1024, height: 1024 },
      { path: 'assets/textures/dark_wood/dark_wood_rough_1k.webp', bytes: 94094, width: 1024, height: 1024 },
    ], modifications: 'Albedo rebaked from the source red mahogany to a muted wood: saturation x0.38, lightness lifted by a 0.72 gamma, hue and grain unchanged; source albedo was 754754 bytes; reproducible bake in tools/forma/bake-textures.mjs. NormalGL and roughness unchanged. Metre-projected UV tile 2 m. Encoded as WebP (albedo 82, normal 90, roughness 80) to cut the download.',
  },
  {
    name: 'Fabric 001', source: 'https://ambientcg.com/a/Fabric001', author: 'ambientCG (individual author not stated on the source page)', license: 'CC0-1.0', licenseUrl: 'https://docs.ambientcg.com/license/',
    files: [
      { path: 'assets/textures/fabric/Fabric001_1K_Color.webp', bytes: 9070, width: 724, height: 1024 },
      { path: 'assets/textures/fabric/Fabric001_1K_NormalGL.webp', bytes: 269816, width: 724, height: 1024 },
      { path: 'assets/textures/fabric/Fabric001_1K_Roughness.webp', bytes: 16440, width: 724, height: 1024 },
    ], modifications: 'Color rebaked to neutral RGB 225/224/220 with bounded weave detail and no dark dirt; source color was 1010706 bytes. NormalGL and roughness unchanged. Selected three files from the 6297718-byte ZIP; actual source maps are 724 by 1024, not square. Encoded as WebP (color 82, normal 90, roughness 80) to cut the download.',
  },
  {
    name: 'QUIET//HOURS authored hard props', source: 'tools/forma/', author: 'QUIET//HOURS project; authored parametrically with Forma 0.4.5', license: 'Project-authored artwork; no third-party model assets', licenseUrl: 'https://github.com/wrong-nebula/forma',
    files: [
      { path: 'assets/models/laptop.glb', bytes: 10360 },
      { path: 'assets/models/bottle.glb', bytes: 11176 },
      { path: 'assets/models/cup.glb', bytes: 16916 },
      { path: 'assets/models/lamp-cage.glb', bytes: 36268 },
      { path: 'assets/models/charger.glb', bytes: 7364 },
    ], modifications: 'Original Forma-Pipe sources exported with --strict --scene; metres, GLB Y-up. All parts reported WT=ok, NM=0. Forma is a development tool licensed GPL-3.0-or-later, not a runtime dependency. Laptop lid articulation, keyboard, screen and cable are assembled in TypeScript.',
  },
  {
    name: 'Kloppenheim 06 (Pure Sky)', source: 'https://polyhaven.com/a/kloppenheim_06_puresky', author: 'Greg Zaal (original HDRI), Jarod Guest (sky edits)', license: 'CC0-1.0', licenseUrl: 'https://polyhaven.com/license',
    files: [{ path: 'assets/hdri/kloppenheim_06_puresky_1k.hdr', bytes: 1173154, width: 1024, height: 512 }],
    modifications: 'Shipped as downloaded, the 1K Radiance HDR (1024x512, 32-bit RLE RGBE; values above 1 are kept): the window is the room\'s one wide view, and at half this size its clouds read as blur. A partly cloudy evening sky (sunrise-sunset, low contrast): clouds and a warm horizon stay readable in the window where a featureless overcast panorama read as a blank panel. Applied as the scene background at intensity 0.22 and as the SDK environment IBL at intensity 0.06; both components are added by the app after the room\'s load, by manifest key, and rotated a quarter turn so the window faces the cloud band and not the sun. Reproducible in tools/forma/bake-textures.mjs.',
  },
];
