import { describe, expect, it } from 'vitest';
import {
  MANIFEST_SOURCES, ManifestError, cacheKey, cacheNamespace, fileManifestHash, hubFileUrl,
  manifestEntryForUrl, parseModelManifest,
} from '../../../src/inference/local/model-manifest.js';
import lfm from '../../../public/models/lfm2.5-350m-onnx-q4.json';
import qwen from '../../../public/models/qwen3-0.6b-onnx-q4f16.json';

type RawFile = { path: string; size: number; sha256: string };

const LFM_REVISION = '7dd4999565b0342c381ba90a3d8fc467d6df19c4';

/** Deep copy with per-file overrides, used to build invalid variants for the negative cases. */
function variant(source: unknown, files?: RawFile[], extra: Record<string, unknown> = {}): unknown {
  const base = JSON.parse(JSON.stringify(source)) as Record<string, unknown>;
  const nextFiles = files ?? (base.files as RawFile[]);
  const totalBytes = nextFiles.reduce((sum, file) => sum + file.size, 0);
  return { ...base, files: nextFiles, totalBytes, ...extra };
}

function entry(manifest: ReturnType<typeof parseModelManifest>, path: string): RawFile {
  const file = manifest.byPath.get(path);
  if (file === undefined) throw new Error(`missing ${path}`);
  return file;
}

describe('bundled LFM manifest', () => {
  it('is internally consistent: sizes, hashes and totals', () => {
    const manifest = parseModelManifest(lfm);
    const sum = manifest.files.reduce((total, file) => total + file.size, 0);
    expect(sum).toBe(manifest.totalBytes);
    expect(manifest.totalBytes).toBe(297116591);
    for (const file of manifest.files) expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('pins the exact files the plan verified against the Hub', () => {
    const manifest = parseModelManifest(lfm);
    expect(manifest.modelId).toBe('onnx-community/LFM2.5-350M-ONNX');
    expect(manifest.revision).toBe(LFM_REVISION);
    expect(manifest.dtype).toBe('q4');
    expect(entry(manifest, 'tokenizer.json').size).toBe(3297793);
    expect(entry(manifest, 'onnx/model_q4.onnx').size).toBe(183442);
    expect(entry(manifest, 'onnx/model_q4.onnx_data').size).toBe(293629952);
    expect(entry(manifest, 'onnx/model_q4.onnx').size + entry(manifest, 'onnx/model_q4.onnx_data').size)
      .toBe(293813394);
    expect(manifest.license.name).toBe('LFM Open License v1.0');
    expect(manifest.license.notice).toMatch(/not unconditional|Commercial Use/i);
  });
});

describe('bundled Qwen fallback manifest', () => {
  it('pins the q4f16 export and demands shader-f16', () => {
    const manifest = parseModelManifest(qwen);
    expect(manifest.modelId).toBe('onnx-community/Qwen3-0.6B-ONNX');
    expect(manifest.dtype).toBe('q4f16');
    expect(manifest.requiresShaderF16).toBe(true);
    expect(manifest.totalBytes).toBe(578918290);
    expect(entry(manifest, 'onnx/model_q4f16.onnx').size).toBe(569789750);
    expect(manifest.chatTemplateKwargs).toEqual({ enable_thinking: false });
  });

  it('exposes both pinned manifests through the source table the provider reads', () => {
    expect(parseModelManifest(MANIFEST_SOURCES.lfm).key).toBe('lfm');
    expect(parseModelManifest(MANIFEST_SOURCES.qwen).key).toBe('qwen');
  });
});

describe('manifest validation', () => {
  it('rejects a totalBytes that disagrees with the summed file sizes', () => {
    const bad = variant(lfm, undefined, { totalBytes: 1 });
    expect(() => parseModelManifest(bad)).toThrow(ManifestError);
  });

  it('rejects duplicate paths, traversal and non-hex digests', () => {
    const files = parseModelManifest(lfm).files.map((file) => ({ ...file }));
    expect(() => parseModelManifest(variant(lfm, [...files, { ...files[0] }]))).toThrow(ManifestError);
    expect(() => parseModelManifest(variant(lfm, [{ path: '../../etc/passwd', size: 10, sha256: 'a'.repeat(64) }]))).toThrow(ManifestError);
    expect(() => parseModelManifest(variant(lfm, [{ path: 'config.json', size: 10, sha256: 'xyz' }]))).toThrow(ManifestError);
  });

  it('requires the dtype session file and a matching shader-f16 flag', () => {
    expect(() => parseModelManifest(variant(lfm, parseModelManifest(lfm).files.filter((file) => file.path !== 'onnx/model_q4.onnx').map((file) => ({ ...file })))))
      .toThrow(/model_q4/);
    expect(() => parseModelManifest(variant(lfm, undefined, { requiresShaderF16: true }))).toThrow(ManifestError);
  });
});

describe('cache namespace', () => {
  it('changes with revision, dtype and any file digest', () => {
    const base = parseModelManifest(lfm);
    const otherRevision = variant(lfm, undefined, { revision: 'f'.repeat(40) });
    const otherDtype = variant(lfm, [
      ...parseModelManifest(lfm).files.filter((file) => !file.path.startsWith('onnx/')).map((file) => ({ ...file })),
      { path: 'onnx/model_q4f16.onnx', size: 100, sha256: 'b'.repeat(64) },
    ], { dtype: 'q4f16', requiresShaderF16: true });
    const editedDigest = variant(lfm, parseModelManifest(lfm).files.map((file, index) =>
      index === 0 ? { ...file, sha256: 'c'.repeat(64) } : { ...file }));

    const namespace = cacheNamespace(base, '1.31.0-test');
    expect(cacheNamespace(parseModelManifest(lfm), '1.31.0-test')).toBe(namespace);
    expect(cacheNamespace(parseModelManifest(otherRevision), '1.31.0-test')).not.toBe(namespace);
    expect(cacheNamespace(parseModelManifest(otherDtype), '1.31.0-test')).not.toBe(namespace);
    expect(cacheNamespace(parseModelManifest(editedDigest), '1.31.0-test')).not.toBe(namespace);
    expect(cacheNamespace(base, '1.31.0-other')).not.toBe(namespace);
    expect(cacheKey(namespace, 'config.json')).toBe(`${namespace}\nconfig.json`);
  });

  it('hashes the ordered file list deterministically', () => {
    const files = parseModelManifest(lfm).files.map((file) => ({ ...file }));
    expect(fileManifestHash(files)).toBe(fileManifestHash(files));
    expect(fileManifestHash(files)).not.toBe(fileManifestHash([...files].reverse()));
  });
});

describe('Hub URL handling', () => {
  it('maps pinned and main-revision resolve URLs to manifest entries', () => {
    const manifest = parseModelManifest(lfm);
    const pinned = hubFileUrl(manifest.modelId, manifest.revision, 'config.json');
    const main = `https://huggingface.co/${manifest.modelId}/resolve/main/config.json`;
    expect(manifestEntryForUrl(manifest, pinned)?.path).toBe('config.json');
    expect(manifestEntryForUrl(manifest, main)?.path).toBe('config.json');
    expect(manifestEntryForUrl(manifest, hubFileUrl(manifest.modelId, 'a'.repeat(40), 'config.json'))).toBeNull();
    expect(manifestEntryForUrl(manifest, hubFileUrl('someone/else', manifest.revision, 'config.json'))).toBeNull();
    expect(manifestEntryForUrl(manifest, 'https://example.com/config.json')).toBeNull();
    expect(manifestEntryForUrl(manifest, `https://huggingface.co/${manifest.modelId}/resolve/${manifest.revision}/../secrets`)).toBeNull();
  });
});
