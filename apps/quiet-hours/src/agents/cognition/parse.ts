import { CognitiveRevisionSchema, ReducedCognitiveRevisionSchema, extractJsonObject } from '../../simulation/schemas.js';
import type { CognitiveRevision } from '../../simulation/types.js';

export type ParsedRevision = { ok: true; revision: CognitiveRevision } | { ok: false; error: string };

export function parseRevision(text: string, reduced = false): ParsedRevision {
  const object = extractJsonObject(text);
  if (object === null) return { ok: false, error: 'Expected one complete JSON object.' };
  const result = (reduced ? ReducedCognitiveRevisionSchema : CognitiveRevisionSchema).safeParse(object);
  return result.success ? { ok: true, revision: result.data } : { ok: false, error: result.error.issues.map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`).join('; ') };
}
