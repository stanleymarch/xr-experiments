/**
 * QUIET//HOURS — bounded agent memory.
 *
 * A note is short plain text the cognitive layer writes about its own
 * context. Capacity is FIFO by sequence: the oldest note leaves when a new
 * one is committed to a full memory. Live apply and replay share
 * `writeMemory`, so a recorded `memory` change reproduces the live list.
 */
import type { AgentState, MemoryNote } from './types.js';
import { LIMITS } from './types.js';

export interface MemoryCommit {
  added: MemoryNote;
  evicted: MemoryNote | null;
}

/** Pure: the note `text` becomes and the note it displaces. */
export function planMemory(
  notes: readonly MemoryNote[],
  text: string,
  seq: number,
  simulationTimeMs: number,
): MemoryCommit {
  const oldest = notes.reduce<MemoryNote | null>(
    (oldest, note) => (!oldest || note.seq < oldest.seq ? note : oldest),
    null,
  );
  return {
    added: { seq, simulationTimeMs, text },
    evicted: notes.length >= LIMITS.memoryNotes ? oldest : null,
  };
}

/** Writes a planned commit into the note list (the only memory setter). */
export function writeMemory(notes: MemoryNote[], commit: MemoryCommit): void {
  if (commit.evicted) {
    const index = notes.findIndex((note) => note.seq === commit.evicted?.seq);
    if (index >= 0) notes.splice(index, 1);
  }
  notes.push({ ...commit.added });
}

/** Commits one note to an agent's memory: plan, write, report. */
export function commitMemory(
  agent: AgentState,
  text: string,
  seq: number,
  simulationTimeMs: number,
): MemoryCommit {
  const commit = planMemory(agent.profile.memory, text, seq, simulationTimeMs);
  writeMemory(agent.profile.memory, commit);
  return commit;
}
