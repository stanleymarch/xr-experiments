import { z } from 'zod';
import type { StoredSession } from '../runtime/contracts.js';
import { SessionEnvelopeSchema } from '../simulation/schemas.js';

export const MAX_SESSION_BYTES = 10 * 1024 * 1024;

/** Project trusted runtime data through the schema's whitelist, then validate it.
 * Imports do not use this projection: unknown imported keys are rejected.
 */
export function whitelist(schema: z.core.$ZodType, value: unknown): unknown {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return value == null ? value : whitelist(schema.unwrap(), value);
  }
  if (schema instanceof z.ZodObject && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(schema.shape).filter(([key]) => Object.prototype.hasOwnProperty.call(source, key))
      .map(([key, child]) => [key, whitelist(child as z.ZodType, source[key])]));
  }
  if (schema instanceof z.ZodArray && Array.isArray(value)) {
    return value.map((item) => whitelist(schema.element, item));
  }
  if (schema instanceof z.ZodRecord && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, whitelist(schema.valueType, item)]));
  }
  if (schema instanceof z.ZodUnion) {
    for (const option of schema.options) {
      const projected = whitelist(option as z.ZodType, value);
      if ((option as z.ZodType).safeParse(projected).success) return projected;
    }
  }
  return value;
}

export function exportSession(stored: StoredSession, options: { includePhysical: boolean }): Blob {
  const envelope = SessionEnvelopeSchema.parse(whitelist(SessionEnvelopeSchema, {
    format: 'quiet-hours/session',
    version: 1,
    session: stored.metadata,
    initialState: stored.initialState,
    events: stored.events,
    checkpoints: stored.checkpoints,
    ...(stored.survey ? { survey: stored.survey } : {}),
    ...(options.includePhysical && stored.physicalSummary ? { physicalSummary: stored.physicalSummary } : {}),
  }));
  return new Blob([JSON.stringify(envelope)], { type: 'application/json' });
}
