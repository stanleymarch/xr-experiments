import { RemoteProviderError } from './errors.js';

export const MODELS_URL = 'https://openrouter.ai/api/v1/models';
/** OpenRouter's automatic free router: it picks an available free model that supports what a request needs. */
export const FREE_ROUTER_ID = 'openrouter/free';
export const CATALOG_TTL_MS = 60_000;

export interface RemoteModel {
  readonly id: string;
  readonly name: string;
  readonly structuredOutputs: boolean;
  readonly responseFormat: boolean;
}

export interface RemoteCatalogSnapshot {
  readonly models: readonly RemoteModel[];
  /** Null before a successful fetch or after a failed refresh. */
  readonly ageMs: number | null;
}

/** Decimal zero only: do not round underflowing non-zero prices down to zero. */
export function isZeroPrice(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value === 0 && !Object.is(value, -0);
  return typeof value === 'string' && /^0+(?:\.0+)?$/.test(value);
}

export function filterFreeModels(payload: unknown): RemoteModel[] {
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) {
    throw new RemoteProviderError('catalog-unavailable', 'OpenRouter returned an invalid model catalog.');
  }
  const models = new Map<string, RemoteModel>();
  for (const candidate of payload.data) {
    if (!candidate || typeof candidate !== 'object') continue;
    const { id, name, architecture, pricing, supported_parameters: parameters, reasoning } = candidate;
    if (typeof id !== 'string' || id.length > 200 ||
      !(id.endsWith(':free') || id === FREE_ROUTER_ID) ||
      !architecture || !Array.isArray(architecture.input_modalities) ||
      !architecture.input_modalities.includes('text') || !Array.isArray(architecture.output_modalities) ||
      !architecture.output_modalities.includes('text') || !pricing || typeof pricing !== 'object' ||
      !isZeroPrice(pricing.prompt) || !isZeroPrice(pricing.completion) ||
      !Object.values(pricing).every(isZeroPrice)) continue;
    // A revision must fit its completion budget. A route that has to reason
    // first spends the budget on reasoning and returns no content, and it
    // refuses `reasoning.effort: "none"` (measured live against the service).
    if (reasoning?.mandatory === true) continue;
    models.set(id, Object.freeze({
      id,
      name: typeof name === 'string' ? name : id,
      structuredOutputs: Array.isArray(parameters) && parameters.includes('structured_outputs'),
      responseFormat: Array.isArray(parameters) && parameters.includes('response_format'),
    }));
  }
  // The documented free router is an explicitly allowed endpoint, not an auto/paid fallback.
  // Do not override an explicitly priced/invalid router entry in the server catalog.
  if (!payload.data.some((model) => model?.id === FREE_ROUTER_ID)) {
    models.set(FREE_ROUTER_ID, Object.freeze({
      id: FREE_ROUTER_ID, name: 'OpenRouter Free Router', structuredOutputs: false, responseFormat: false,
    }));
  }
  // The router leads the picker; specific free models follow in the catalog's own order.
  const ordered = [...models.values()];
  const router = ordered.find((model) => model.id === FREE_ROUTER_ID);
  return router ? [router, ...ordered.filter((model) => model !== router)] : ordered;
}

/** Construction and cached reads are network-free. Fetch only after selecting REMOTE. */
export class RemoteCatalog {
  #models: readonly RemoteModel[] = [];
  #fetchedAt = -Infinity;

  getModels(): readonly RemoteModel[] { return this.#models; }

  getSnapshot(): RemoteCatalogSnapshot {
    return { models: this.#models, ageMs: Number.isFinite(this.#fetchedAt) ? Math.max(0, Date.now() - this.#fetchedAt) : null };
  }

  async refresh(signal?: AbortSignal): Promise<readonly RemoteModel[]> {
    try {
      const response = await fetch(MODELS_URL, {
        method: 'GET', signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
      });
      signal?.throwIfAborted();
      if (!response.ok) throw new RemoteProviderError('catalog-unavailable', `OpenRouter catalog HTTP ${response.status}.`, response.status);
      const payload: unknown = await response.json();
      signal?.throwIfAborted();
      this.#models = Object.freeze(filterFreeModels(payload));
      this.#fetchedAt = Date.now();
      return this.#models;
    } catch (error) {
      this.#fetchedAt = -Infinity;
      if (signal?.aborted) throw new RemoteProviderError('aborted', 'Catalog request cancelled.');
      if (error instanceof RemoteProviderError) throw error;
      throw new RemoteProviderError('catalog-unavailable', 'OpenRouter catalog could not be fetched or decoded.');
    }
  }

  async requireFreeModel(id: string, signal?: AbortSignal): Promise<RemoteModel> {
    if (Date.now() - this.#fetchedAt >= CATALOG_TTL_MS) await this.refresh(signal);
    const model = this.#models.find((entry) => entry.id === id);
    if (!model) throw new RemoteProviderError('model-not-free', 'Selected model is not in the current zero-price text catalog.');
    return model;
  }
}
