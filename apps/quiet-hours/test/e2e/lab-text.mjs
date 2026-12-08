/**
 * Reader for the LAB's formatted "Cognitive revisions" record. The record is
 * one text block per decision, not JSON:
 *
 *   #<seq> <m:ss> <actorId> <decisionId> <status>
 *   <inference label>: <ms> · <repair label>: true|false · <reduced label>: true|false
 *   <reason code> <reason>
 *   <raw label>:
 *   <raw model answer>
 *   <validated label>:
 *   <validated revision, pretty-printed JSON>
 *
 * Labels are translated, so the block is read by its shape. Shared by the
 * end-to-end specs and the managed-runtime steps.
 */
const LABEL = /^[^\s:][^:]*:$/u;
const EMPTY = /^(?:Записей пока нет\.|No records yet\.)$/u;

export function parseDecisions(text) {
  const trimmed = (text ?? '').trim();
  if (trimmed === '' || EMPTY.test(trimmed)) return [];
  return trimmed.split('\n\n').map((block) => {
    const lines = block.split('\n');
    const head = /^#(\d+) (\S+) (\S+) (\S+) (\S+)$/u.exec(lines[0] ?? '') ?? [];
    const facts = lines[1] ?? '';
    const milliseconds = /(\d+)/u.exec(facts) ?? [];
    const parts = facts.split('·').map((part) => part.trim());
    const rawAt = lines.findIndex((line, index) => index >= 2 && LABEL.test(line));
    const validatedAt = lines.findIndex((line, index) => index > rawAt && LABEL.test(line));
    const raw = rawAt >= 0 ? lines.slice(rawAt + 1, validatedAt >= 0 ? validatedAt : undefined).join('\n') : undefined;
    const validated = validatedAt >= 0 ? lines.slice(validatedAt + 1).join('\n') : '';
    let revision = null;
    if (validated.trim() !== '') {
      try { revision = JSON.parse(validated); } catch { revision = null; }
    }
    const time = /^(\d+):(\d{2})$/u.exec(head[2] ?? '') ?? [];
    return {
      seq: Number(head[1]),
      simulationTimeMs: time.length ? Number(time[1]) * 60_000 + Number(time[2]) * 1000 : null,
      actorId: head[3],
      id: head[4],
      status: head[5],
      inferenceMs: milliseconds[1] !== undefined ? Number(milliseconds[1]) : null,
      repairUsed: parts[1]?.endsWith('true') ?? false,
      reducedSchema: parts[2]?.endsWith('true') ?? false,
      reason: (lines[2] ?? '').trim() || undefined,
      raw,
      revision,
    };
  });
}
