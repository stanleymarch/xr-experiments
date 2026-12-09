/**
 * Pinned model manifests: the single description of which Hub files this app
 * may download, at which revision, with which byte sizes and SHA-256 digests.
 *
 * The JSON files under `public/models/` are the source of truth. They are
 * imported at build time (so the worker and the bench validate the same bytes)
 * and published unchanged next to the app for inspection.
 */
import { z } from 'zod';
import lfmManifestJson from '../../../public/models/lfm2.5-350m-onnx-q4.json';
import qwenManifestJson from '../../../public/models/qwen3-0.6b-onnx-q4f16.json';

export const HUB_ORIGIN = 'https://huggingface.co';
export const MANIFEST_FILE_RULE = '-'.repeat(80);

const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
/** Hub rules for a namespace/name pair: `[\w.-]` segments, no leading/trailing dot or hyphen, no `..`. */
const RepoSegment = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}[A-Za-z0-9]$/;
const RepoId = z.string().refine((id) => {
  const [namespace, name, ...extra] = id.split('/');
  return extra.length === 0 && namespace !== undefined && name !== undefined && !id.includes('..') &&
    RepoSegment.test(namespace) && RepoSegment.test(name);
}, 'invalid Hub repository id');
const Revision = z.string().regex(/^[0-9a-f]{40}$/);
/** Relative repo path: no scheme, no traversal, no empty segments. */
const RepoPath = z.string().min(1).max(200).refine((path) => {
  return !path.startsWith('/') && !path.includes('//') && !path.includes('\\') &&
    !path.includes('?') && !path.includes('#') && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}, 'invalid repository path');

const ManifestFileSchema = z.strictObject({
  path: RepoPath,
  size: z.number().int().positive(),
  sha256: Hex64,
});
const ManifestLicenseSchema = z.strictObject({
  name: z.string().min(1).max(80),
  /** App-relative public path of the local license copy. */
  file: z.string().regex(/^licenses\/[A-Za-z0-9.-]+\.txt$/),
  source: z.string().regex(/^https:\/\/huggingface\.co\/[^\s]+$/),
  /** SHA-256 of the canonical license text as published at `source`. */
  sha256: Hex64,
  licensor: z.string().min(1).max(120),
  attribution: z.string().min(1).max(400),
  notice: z.string().min(1).max(400),
});
const ModelManifestSchema = z.strictObject({
  format: z.literal('quiet-hours/model-manifest'),
  version: z.literal(1),
  key: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  label: z.string().min(1).max(80),
  modelId: RepoId,
  revision: Revision,
  task: z.literal('text-generation'),
  dtype: z.enum(['q4', 'q4f16']),
  requiresShaderF16: z.boolean(),
  chatTemplateKwargs: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.union([z.boolean(), z.number(), z.string().max(64)])),
  license: ManifestLicenseSchema,
  files: z.array(ManifestFileSchema).min(1).max(16),
  totalBytes: z.number().int().positive(),
});

export type ModelManifestKey = 'lfm' | 'qwen';
export interface ModelFileEntry { path: string; size: number; sha256: string }
export interface ModelLicense {
  name: string;
  file: string;
  source: string;
  sha256: string;
  licensor: string;
  attribution: string;
  notice: string;
}
export interface ModelManifest {
  key: string;
  label: string;
  modelId: string;
  revision: string;
  dtype: 'q4' | 'q4f16';
  requiresShaderF16: boolean;
  chatTemplateKwargs: Record<string, boolean | number | string>;
  license: ModelLicense;
  files: readonly ModelFileEntry[];
  totalBytes: number;
  /** Stable digest of the ordered `path/size/sha256` list; part of the cache namespace. */
  fileManifestHash: string;
  byPath: ReadonlyMap<string, ModelFileEntry>;
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

/** Raw bundled manifests, in selection order: primary first, fallback second. */
export const MANIFEST_SOURCES: Record<ModelManifestKey, unknown> = {
  lfm: lfmManifestJson,
  qwen: qwenManifestJson,
};

/** Two seeded FNV-1a passes: enough entropy to detect any edit of the file list. */
function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function fileManifestHash(files: readonly Pick<ModelFileEntry, 'path' | 'size' | 'sha256'>[]): string {
  const canonical = files.map((file) => `${file.path}\n${file.size}\n${file.sha256}\n`).join('');
  return fnv1a(canonical, 0x811c9dc5) + fnv1a(canonical, 0x9dc5811c);
}

/** `modelId/revision/dtype/ortVersion/fileManifestHash`: every input that changes which bytes are valid. */
export function cacheNamespace(manifest: ModelManifest, ortVersion: string): string {
  return `${manifest.modelId}/${manifest.revision}/${manifest.dtype}/${ortVersion}/${manifest.fileManifestHash}`;
}

export function cacheKey(namespace: string, path: string): string {
  return `${namespace}\n${path}`;
}

export function hubFileUrl(modelId: string, revision: string, path: string): string {
  return `${HUB_ORIGIN}/${modelId}/resolve/${revision}/${path}`;
}

export function isHubUrl(url: string): boolean {
  return url === HUB_ORIGIN || url.startsWith(`${HUB_ORIGIN}/`);
}

export interface HubResolveAddress { modelId: string; revision: string; path: string }

/** Parses `https://huggingface.co/<repo>/resolve/<revision>/<path>`; anything else yields null. */
export function parseHubResolveUrl(url: string): HubResolveAddress | null {
  if (!url.startsWith(`${HUB_ORIGIN}/`)) return null;
  const segments = url.slice(HUB_ORIGIN.length + 1).split('/');
  const resolveAt = segments.indexOf('resolve');
  if (resolveAt < 1 || resolveAt + 2 >= segments.length) return null;
  const path = segments.slice(resolveAt + 2).join('/');
  return RepoPath.safeParse(path).success
    ? { modelId: segments.slice(0, resolveAt).join('/'), revision: segments[resolveAt + 1], path }
    : null;
}

/**
 * Maps a cache request to a manifest entry. Transformers.js probes `/resolve/main/`
 * for file discovery even when a pinned revision was requested, so `main` is
 * answered from the pinned revision; no other revision alias is honoured.
 */
export function manifestEntryForUrl(manifest: ModelManifest, url: string): ModelFileEntry | null {
  const address = parseHubResolveUrl(url);
  if (address === null || address.modelId !== manifest.modelId) return null;
  if (address.revision !== manifest.revision && address.revision !== 'main') return null;
  return manifest.byPath.get(address.path) ?? null;
}

function requireFiles(manifest: ModelManifest): void {
  const paths = manifest.byPath;
  for (const required of ['config.json', 'generation_config.json', 'tokenizer.json', 'tokenizer_config.json']) {
    if (!paths.has(required)) throw new ManifestError(`Manifest "${manifest.key}" lacks ${required}.`);
  }
  if (!paths.has(`onnx/model_${manifest.dtype}.onnx`)) {
    throw new ManifestError(`Manifest "${manifest.key}" lacks onnx/model_${manifest.dtype}.onnx.`);
  }
}

/** Validates structure and internal consistency; throws `ManifestError` on any defect. */
export function parseModelManifest(raw: unknown): ModelManifest {
  const parsed = ModelManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ManifestError(`Model manifest is invalid (${issue ? `${issue.path.join('.')}: ${issue.message}` : 'unknown defect'}).`);
  }
  const data = parsed.data;
  const byPath = new Map<string, ModelFileEntry>();
  let total = 0;
  for (const file of data.files) {
    if (byPath.has(file.path)) throw new ManifestError(`Manifest "${data.key}" lists ${file.path} twice.`);
    if (!Number.isSafeInteger(total + file.size)) throw new ManifestError(`Manifest "${data.key}" total exceeds the safe integer range.`);
    byPath.set(file.path, { path: file.path, size: file.size, sha256: file.sha256 });
    total += file.size;
  }
  if (total !== data.totalBytes) {
    throw new ManifestError(`Manifest "${data.key}" totalBytes ${data.totalBytes} differs from the summed file sizes ${total}.`);
  }
  if (data.requiresShaderF16 !== data.dtype.endsWith('f16')) {
    throw new ManifestError(`Manifest "${data.key}" must require shader-f16 exactly for f16 dtypes.`);
  }
  const manifest: ModelManifest = {
    key: data.key,
    label: data.label,
    modelId: data.modelId,
    revision: data.revision,
    dtype: data.dtype,
    requiresShaderF16: data.requiresShaderF16,
    chatTemplateKwargs: { ...data.chatTemplateKwargs },
    license: { ...data.license },
    files: data.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256 })),
    totalBytes: total,
    fileManifestHash: fileManifestHash(data.files),
    byPath,
  };
  requireFiles(manifest);
  return manifest;
}
