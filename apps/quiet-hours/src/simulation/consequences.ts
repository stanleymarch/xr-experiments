/**
 * QUIET//HOURS — what the room does with what happened in it.
 *
 * Every accepted command that touches something makes the room answer: a
 * sound where it happened, a shake of the bunk frame when the leaf meets it
 * or a body settles on a berth. The answer is a list of derived events
 * (`BUNK_CONTACT`, `BED_VIBRATION`, `ACOUSTIC_EVENT`) stamped right after
 * their cause and linked to it by `causeSeq`, so the journal reads as a
 * chain, and the audio, the bodies and the agents all work from one record.
 * Nothing here reads a clock or a random number.
 */
import { ANCHORS } from '../environment/room-layout.js';
import { newDerivedEvent } from './state.js';
import { BUNK_ZONES, bunkFrameContact, doorContact } from './sensations.js';
import type { ConsequenceAction, MotionState, Vec3, WorldEvent, WorldState } from './types.js';

export interface ConsequenceSpec {
  action: ConsequenceAction;
  /** Sound kind for `ACOUSTIC_EVENT`; `bunk` for the two frame events. */
  target: string;
  value: {
    by: string;
    level: number;
    /** Where it happened, layout metres; absent for a frame-wide event. */
    position?: Vec3;
    [key: string]: unknown;
  };
}

const anchorOf = (control: string): Vec3 | undefined => ANCHORS.find((anchor) => anchor.control === control)?.position;

/** What an accepted command makes the room do, in the order it happens. */
export function consequenceSpecs(event: WorldEvent, state: WorldState): ConsequenceSpec[] {
  if (event.status !== 'accepted' || event.derived) return [];
  const by = event.actorId, specs: ConsequenceSpec[] = [];
  const sound = (kind: string, level: number, position: Vec3 | undefined, of: string): void => {
    specs.push({ action: 'ACOUSTIC_EVENT', target: kind, value: { by, level, position, of } });
  };
  for (const change of event.changes) {
    if (change.kind === 'control') {
      const position = anchorOf(change.target);
      switch (change.target) {
        case 'ceiling_light': sound('click', 0.5, position, change.target); break;
        case 'laptop_lid': sound('click', 0.35, position, change.target); break;
        case 'window': sound('creak', 0.35, position, change.target); break;
        case 'curtain': sound('rustle', 0.3, position, change.target); break;
        case 'wardrobe': sound('creak', 0.4, position, change.target); break;
        case 'drawer_a': case 'drawer_b': sound('drawer', 0.45, position, change.target); break;
        case 'door': {
          // The hinges first, whatever the swing; the frame only where the leaf reaches it.
          sound('creak', 0.3, position, change.target);
          const contact = doorContact(change.before, change.after);
          if (contact.contact) {
            const at = bunkFrameContact();
            specs.push(
              { action: 'BUNK_CONTACT', target: 'bunk', value: { by, level: contact.level, at, before: change.before, after: change.after } },
              { action: 'BED_VIBRATION', target: 'bunk', value: { by, source: 'door', level: contact.level } },
            );
            sound('knock', contact.level, at, 'door');
          }
          break;
        }
      }
      continue;
    }
    const actor = 'actorId' in change ? state.agents[change.actorId] : undefined;
    const onBunk = actor !== undefined && (BUNK_ZONES as readonly string[]).includes(actor.zoneId);
    if (!onBunk) continue;
    // A berth is part of the one frame: a body that changes shape on it, or pushes off it, is felt on both.
    if (change.kind === 'actorBody') {
      const level = Math.round((0.2 + 0.2 * Math.abs(change.after.scale - change.before.scale)) * 1000) / 1000;
      specs.push({ action: 'BED_VIBRATION', target: 'bunk', value: { by, source: 'body', level } });
      sound('creak', 0.3, { ...actor.position }, 'berth');
    } else if (change.kind === 'actorMotion' && (event.action === 'MOVE' || event.action === 'OCCUPY' || event.action === 'LEAVE')) {
      specs.push({ action: 'BED_VIBRATION', target: 'bunk', value: { by, source: 'body', level: 0.25 } });
      sound('creak', 0.3, { ...actor.position }, 'berth');
    }
  }
  return specs;
}

/** What a body arriving at the end of a route does to the room. */
export function arrivalSpecs(actorId: string, to: Vec3, zoneId: string, kind: MotionState['kind']): ConsequenceSpec[] {
  const specs: ConsequenceSpec[] = [{ action: 'ACOUSTIC_EVENT', target: 'step', value: { by: actorId, level: 0.25, position: { ...to }, of: 'arrival' } }];
  if ((BUNK_ZONES as readonly string[]).includes(zoneId) && kind !== 'LEAVE') {
    specs.push(
      { action: 'BED_VIBRATION', target: 'bunk', value: { by: actorId, source: 'body', level: kind === 'OCCUPY' ? 0.3 : 0.25 } },
      { action: 'ACOUSTIC_EVENT', target: 'creak', value: { by: actorId, level: 0.3, position: { ...to }, of: 'berth' } },
    );
  }
  return specs;
}

/** Records the answer to `cause` in the world log, each event linked to it; returns them in order. */
export function consequenceEvents<T extends Pick<WorldEvent, 'seq' | 'simulationTimeMs' | 'actorId' | 'decisionId'>>(
  state: WorldState,
  cause: T,
  specs: readonly ConsequenceSpec[],
): WorldEvent[] {
  const link = { seq: cause.seq, decisionId: cause.decisionId };
  return specs.map((spec) => {
    const event = newDerivedEvent(state, cause.actorId, spec.action, cause.simulationTimeMs, [], spec.target, link);
    event.value = spec.value;
    return event;
  });
}

/**
 * The same answer without touching the world: for a recording made before
 * the room answered out loud, so that playing it back sounds like the room.
 */
export function echoedConsequence<T extends Pick<WorldEvent, 'seq' | 'simulationTimeMs' | 'actorId' | 'decisionId'>>(
  cause: T,
  spec: ConsequenceSpec,
): WorldEvent {
  return {
    seq: cause.seq, causeSeq: cause.seq, simulationTimeMs: cause.simulationTimeMs, actorId: cause.actorId, layer: 'system',
    action: spec.action, target: spec.target, value: spec.value, status: 'accepted', derived: true, changes: [],
  };
}
