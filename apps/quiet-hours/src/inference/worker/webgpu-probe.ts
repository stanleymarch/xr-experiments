/**
 * WebGPU capability probe. It reports what the browser actually offers and
 * never forces a software or "unsafe" adapter: those would make an unsupported
 * device look supported. Values are narrowed at run time because the DOM lib
 * of the installed TypeScript carries no WebGPU declarations.
 */
import { z } from 'zod';
import { describeError } from './failure.js';

export interface AdapterInfo {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  /** True for a known software renderer, false for hardware, null when the adapter does not say. */
  software: boolean | null;
}

export interface WebGpuReport {
  available: boolean;
  reason?: string;
  adapter: AdapterInfo | null;
  shaderF16: boolean | null;
}

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render/i;

function unavailable(reason: string): WebGpuReport {
  return { available: false, adapter: null, shaderF16: null, reason };
}

/** `GPUAdapterInfo` as browsers expose it; every field is optional in practice. */
const AdapterInfoRawSchema = z.object({
  vendor: z.string().optional(),
  architecture: z.string().optional(),
  device: z.string().optional(),
  description: z.string().optional(),
});

export async function probeWebGpu(navigatorValue: unknown): Promise<WebGpuReport> {
  if (typeof navigatorValue !== 'object' || navigatorValue === null || !('gpu' in navigatorValue)) {
    return unavailable('navigator.gpu is not exposed in this context: WebGPU is disabled or unsupported by this browser.');
  }
  const gpu: unknown = navigatorValue.gpu;
  if (typeof gpu !== 'object' || gpu === null || !('requestAdapter' in gpu) || typeof gpu.requestAdapter !== 'function') {
    return unavailable('navigator.gpu does not expose requestAdapter(): WebGPU is unavailable in this browser.');
  }
  let adapter: unknown;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (error) {
    return unavailable(`requestAdapter() failed: ${describeError(error)}`);
  }
  if (adapter === null || adapter === undefined) {
    return unavailable('requestAdapter() returned null: no usable GPU adapter (WebGPU may be disabled by policy or the hardware is unsupported).');
  }
  if (typeof adapter !== 'object') return unavailable('requestAdapter() returned a value that is not a GPUAdapter.');

  let raw: unknown = {};
  if ('requestAdapterInfo' in adapter && typeof adapter.requestAdapterInfo === 'function') {
    try {
      raw = await adapter.requestAdapterInfo();
    } catch {
      raw = {};
    }
  }
  const rawInfo = AdapterInfoRawSchema.safeParse(raw);
  const described = rawInfo.success ? rawInfo.data : {};
  const info: AdapterInfo = {
    vendor: described.vendor ?? '',
    architecture: described.architecture ?? '',
    device: described.device ?? '',
    description: described.description ?? '',
    software: null,
  };
  const summary = `${info.vendor} ${info.architecture} ${info.device} ${info.description}`.trim();
  if (summary.length > 0) info.software = SOFTWARE_RENDERER.test(summary);

  let shaderF16: boolean | null = null;
  const features: unknown = 'features' in adapter ? adapter.features : undefined;
  if (typeof features === 'object' && features !== null && 'forEach' in features && typeof features.forEach === 'function') {
    let supported = false;
    features.forEach((feature: unknown) => { if (feature === 'shader-f16') supported = true; });
    shaderF16 = supported;
  }
  return { available: true, adapter: info, shaderF16 };
}
