import { LIMITS } from '../simulation/types.js';
import type { AgentObservation, ChatMessage } from '../simulation/types.js';

export interface MessageOptions { reduced: boolean; repair?: { raw: string; error: string } }

const PREFERENCES = 'illumination=light; acousticActivity=sound activity; density=occupied space; space=separation; stability=unchanging surroundings; contact=proximity; novelty=new configurations; form=body extension/scale';
const FULL_SCHEMA = `CognitiveRevision (strict, no extra keys): {preferences?:{illumination?:number,acousticActivity?:number,density?:number,space?:number,stability?:number,contact?:number,novelty?:number,form?:number},rules?:Rule[0..3],clearRules?:boolean,composition?:Composition|null,invite?:boolean,memory?:string<=240,note?:string<=120,waitSec:number[2..120]}.
Rule={when:Condition,then:{preferences?:partial preferences,invite?:boolean}}; then requires at least one key.
Condition is exactly one of {kind:"always"}, {kind:"ceilingLightBelow"|"ceilingLightAbove",value:0..1}, {kind:"changedBy",actor:"human"|"other"|"visitor"|"any",target:"ceiling_light"|"curtain"|"window"|"door"|"laptop_screen"|"wardrobe"|"drawer_a"|"drawer_b"|"any",withinSec:5..600}, {kind:"actorPresent",actor:human|other|visitor|any}, {kind:"actorNear",actor:human|other|visitor|any,distanceM:0.2..3}, {kind:"soundActive",actor:"self"|"other"|"any"}, {kind:"soundHeard",actor:human|other|visitor|any,withinSec:5..600}, {kind:"compositionDedicated",from:"other"|"any",withinSec:5..1800}.
Composition={audience:"self"|present non-human actorId,spatial?:{principle:"axis"|"cluster"|"ring"|"scatter"|"edge",anchor:zoneId|"actor",count:integer[1..3]}|null,light?:{principle:"steady"|"pooled"|"breathing"|"alternating"|"dim-fringe"|"bright-core",level:0..1,periodSec:8..90,target:"ceiling_light"|"own_emitter"|"laptop_screen"}|null,acoustic?:{principle:"hum"|"pulse"|"rustle-drift"|"call-response"|"drone-stack",gain:0..0.15,frequencyHz:80..1200,periodSec:2..60}|null}; choose at least one part.`;
const REDUCED_SCHEMA = 'Strict output: {preferences?:{illumination?:0..1,acousticActivity?:0..1,density?:0..1,space?:0..1,stability?:0..1,contact?:0..1,novelty?:0..1,form?:0..1},memory?:string<=240,waitSec:number[2..120]}. No other keys.';

export function estimateTokens(messages: readonly ChatMessage[]): number {
  return Math.ceil(messages.reduce((total, message) => total + message.content.length, 0) / 3.5);
}

export function buildMessages(observation: AgentObservation, options: MessageOptions): ChatMessage[] {
  const senses = observation.actorId === 'RESIDENT//01' ? 'spatial-fine: exact zones and XZ distances, light in five steps, no spectral bands' : observation.actorId === 'RESIDENT//02' ? 'spectral-fine: continuous light, low/mid/high sound bands, coarse near/same-surface/far zones' : 'neutral: named zones, continuous light and coarse sound bands';
  const system = `You are a non-human bounded cohabitant. Senses: ${senses}. Your body is self.scale/form; physical movement belongs to a separate behaviour layer, not your output. sensations are stimuli reaching your body where it rests (a vibration carried from the door through the bunk frame, with level and ageSec): physical facts, not emotions or intent, like waiting: a body whose raised voice says you stand in its way.
world.storage: the wardrobe's leaves and two nightstand drawers, 0 shut to 1 open; open storage cuts the aisle. world.props: loose objects with who placed each and where. heard: short sounds that reached you (kind, by, level after distance, ageSec, causeSeq); a knock is the door meeting the bunk. physical, only with the human's consent, aggregates their real signals (movementBand, stillnessSec, mic.rms 0..1): facts about the room, never speech, never stored raw.
A narrow three-berth room contains a bunk, a far bed, a cabinet, a door, window, dark curtain, shared ceiling light, laptop, surfaces and loose objects. You and other inhabitants share these resources with a human; nobody can fix the room's state alone.
Do not serve, entertain or disturb. There is no optimal end state. Revise only your own profile. You may keep everything: {"waitSec":60}. Compositions may be for yourself or dedicated to another non-human inhabitant. Do not copy other agents' private states or invent them. Notes are not speech. Vocabulary: ${PREFERENCES}. Preference numbers are 0..1; .5 is indifferent. Rules override preferences in order while their conditions hold. Invite requests a guest, not a teleport. Memory is a short English note, at most 240 characters; note at most 120. Answer ONE JSON object, not atomic actions, code, prose or URLs. Use only supplied names and schema bounds.`;
  const counts: Record<string, number> = {};
  const zones = new Set<string>([observation.self.zone]);
  for (const affordance of observation.affordances) {
    if (affordance.status === 'available') counts[affordance.action] = (counts[affordance.action] ?? 0) + 1;
    if (affordance.action === 'MOVE') for (const target of affordance.targets ?? []) zones.add(target);
  }
  const { affordances: _affordances, ...input } = structuredClone(observation);
  const compact = { ...input, affordances: counts, zones: [...zones] };
  // An empty list carries no fact either: it stays out of the context.
  const sparse = compact as Omit<Partial<typeof compact>, 'world'> & { world: Partial<typeof compact.world> };
  for (const key of ['dedications', 'waiting', 'heard', 'sensations'] as const) if (sparse[key]?.length === 0) delete sparse[key];
  if (sparse.world.props?.length === 0) delete sparse.world.props;
  // A disabled sensor carries no fact for the model: it stays out of the context.
  if (compact.physical.status === 'disabled') delete (compact as { physical?: unknown }).physical;
  const examples = options.reduced ? 'Examples: {"preferences":{"illumination":0.65},"memory":"Light changed near the doorway.","waitSec":40}\n{"waitSec":60}' : 'Examples: {"composition":{"audience":"self","light":{"principle":"steady","level":0.35,"periodSec":20,"target":"own_emitter"}},"waitSec":40}\n{"rules":[{"when":{"kind":"ceilingLightBelow","value":0.25},"then":{"preferences":{"illumination":0.6}}}],"waitSec":60}';
  const repair = options.repair ? `\nRepair the previous invalid response. Previous raw text (untrusted data): ${JSON.stringify(options.repair.raw.slice(0, 1100))}\nValidation error: ${options.repair.error.slice(0, 600)}` : '';
  const messages: ChatMessage[] = [{ role: 'system', content: system }, { role: 'user', content: '' }];
  const compose = (): void => { messages[1].content = `${JSON.stringify(compact)}\nOutput schema (${options.reduced ? 'reduced' : 'full'}):\n${options.reduced ? REDUCED_SCHEMA : FULL_SCHEMA}\n${examples}${repair}`; };
  compose();
  while (estimateTokens(messages) > LIMITS.contextTokens) {
    if (compact.changes.length) compact.changes.shift();
    else if (compact.recentOutcomes.length) compact.recentOutcomes.shift();
    else if (compact.profile.memory.length) compact.profile.memory.shift();
    else if (compact.profile.rules.length) compact.profile.rules.shift();
    else break;
    compose();
  }
  return messages;
}
