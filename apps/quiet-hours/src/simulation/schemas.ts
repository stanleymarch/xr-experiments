/**
 * QUIET//HOURS — strict runtime schemas (Zod 4).
 *
 * Everything that crosses a trust boundary is parsed here before use: model
 * output, imported session files, scripted demo files and wire commands. No
 * eval, URLs, tool calls or free-form targets ever come from a model.
 */
import { z } from 'zod';
import { ZONE_IDS } from '../environment/room-layout.js';
import { LIMITS, PREFERENCE_KEYS } from './types.js';
import { BUNK_VIBRATION } from './sensations.js';

export const ActorIdSchema = z.string().regex(/^(?:RESIDENT\/\/0[0-2]|VISITOR\/\/\d{2,})$/);
export const ZoneIdSchema = z.enum(ZONE_IDS as [string, ...string[]]);
export const IdSchema = z.string().min(1).max(48);
export const Vec3Schema = z.strictObject({ x: z.number(), y: z.number(), z: z.number() });
export const UnitSchema = z.number().min(0).max(1);

export const PreferenceKeySchema = z.enum(PREFERENCE_KEYS);
export const BodyFormSchema = z.enum(['compact', 'extended', 'porous']);
export const SoundPresetSchema = z.enum(['pulse', 'hum', 'rustle']);
export const PropKindSchema = z.enum(['token', 'cloth', 'container']);

const preferencesShape = {
  illumination: UnitSchema.optional(),
  acousticActivity: UnitSchema.optional(),
  density: UnitSchema.optional(),
  space: UnitSchema.optional(),
  stability: UnitSchema.optional(),
  contact: UnitSchema.optional(),
  novelty: UnitSchema.optional(),
  form: UnitSchema.optional(),
};
const PartialPreferencesSchema = z.strictObject(preferencesShape);
export const PreferencesSchema = z.strictObject({
  illumination: UnitSchema,
  acousticActivity: UnitSchema,
  density: UnitSchema,
  space: UnitSchema,
  stability: UnitSchema,
  contact: UnitSchema,
  novelty: UnitSchema,
  form: UnitSchema,
});

// ---------------------------------------------------------------------------
// Declarative profile language
// ---------------------------------------------------------------------------

const RuleActorSchema = z.enum(['human', 'other', 'visitor', 'any']);
const RuleTargetSchema = z.enum([
  'ceiling_light',
  'curtain',
  'window',
  'door',
  'laptop_screen',
  'wardrobe',
  'drawer_a',
  'drawer_b',
  'any',
]);

export const RuleConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('always') }),
  z.strictObject({ kind: z.literal('ceilingLightBelow'), value: UnitSchema }),
  z.strictObject({ kind: z.literal('ceilingLightAbove'), value: UnitSchema }),
  z.strictObject({
    kind: z.literal('changedBy'),
    actor: RuleActorSchema,
    target: RuleTargetSchema,
    withinSec: z.number().min(5).max(600),
  }),
  z.strictObject({ kind: z.literal('actorPresent'), actor: RuleActorSchema }),
  z.strictObject({
    kind: z.literal('actorNear'),
    actor: RuleActorSchema,
    distanceM: z.number().min(0.2).max(3),
  }),
  z.strictObject({ kind: z.literal('soundActive'), actor: z.enum(['self', 'other', 'any']) }),
  z.strictObject({ kind: z.literal('soundHeard'), actor: RuleActorSchema, withinSec: z.number().min(5).max(600) }),
  z.strictObject({
    kind: z.literal('compositionDedicated'),
    from: z.enum(['other', 'any']),
    withinSec: z.number().min(5).max(1800),
  }),
]);

export const RuleEffectSchema = z
  .strictObject({
    preferences: PartialPreferencesSchema.optional(),
    invite: z.boolean().optional(),
  })
  .refine((effect) => effect.preferences !== undefined || effect.invite !== undefined, {
    message: 'rule effect needs preferences or invite',
  });

/** A rule as authored by cognition, a script or the procedural baseline. */
export const RuleInputSchema = z.strictObject({
  when: RuleConditionSchema,
  then: RuleEffectSchema,
});

export const RuleSchema = z.strictObject({
  id: IdSchema,
  when: RuleConditionSchema,
  then: RuleEffectSchema,
  origin: z.enum(['initial', 'cognitive', 'procedural']),
  seq: z.number().int().nonnegative(),
});

export const SpatialCompositionSchema = z.strictObject({
  principle: z.enum(['axis', 'cluster', 'ring', 'scatter', 'edge']),
  anchor: z.union([ZoneIdSchema, z.literal('actor')]),
  count: z.number().int().min(1).max(3),
});
export const LightCompositionSchema = z.strictObject({
  principle: z.enum([
    'steady',
    'pooled',
    'breathing',
    'alternating',
    'dim-fringe',
    'bright-core',
  ]),
  level: UnitSchema,
  periodSec: z.number().min(8).max(90),
  target: z.enum(['ceiling_light', 'own_emitter', 'laptop_screen']),
});
export const AcousticCompositionSchema = z.strictObject({
  principle: z.enum(['hum', 'pulse', 'rustle-drift', 'call-response', 'drone-stack']),
  gain: z.number().min(0).max(LIMITS.soundGainMax),
  frequencyHz: z.number().min(LIMITS.soundFreqMin).max(LIMITS.soundFreqMax),
  periodSec: z.number().min(2).max(60),
});

export const CompositionInputSchema = z.strictObject({
  audience: z.union([z.literal('self'), ActorIdSchema]),
  spatial: SpatialCompositionSchema.nullable().optional(),
  light: LightCompositionSchema.nullable().optional(),
  acoustic: AcousticCompositionSchema.nullable().optional(),
});
export const CompositionSchema = CompositionInputSchema.extend({
  id: IdSchema,
  origin: z.enum(['cognitive', 'procedural', 'initial']),
  seq: z.number().int().nonnegative(),
});

// ---------------------------------------------------------------------------
// Cognitive revision (the model's only output format)
// ---------------------------------------------------------------------------

const TextSchema = (max: number) => z.string().max(max);

export const CognitiveRevisionSchema = z.strictObject({
  preferences: PartialPreferencesSchema.optional(),
  rules: z.array(RuleInputSchema).max(LIMITS.rulesPerRevision).optional(),
  clearRules: z.boolean().optional(),
  composition: CompositionInputSchema.nullable().optional(),
  invite: z.boolean().optional(),
  memory: TextSchema(LIMITS.memoryChars).optional(),
  note: TextSchema(LIMITS.noteChars).optional(),
  waitSec: z.number().min(LIMITS.waitSecMin).max(LIMITS.waitSecMax),
});

/** Reduced schema used after repeated malformed rules/compositions. */
export const ReducedCognitiveRevisionSchema = CognitiveRevisionSchema.omit({
  rules: true,
  clearRules: true,
  composition: true,
}).strict();

export type CognitiveRevisionInput = z.infer<typeof CognitiveRevisionSchema>;
export type RuleInput = z.infer<typeof RuleInputSchema>;
export type CompositionInput = z.infer<typeof CompositionInputSchema>;

/** Extract the first JSON object from model text (tolerates fenced code). */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (character === '\\') index += 1;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1)) as unknown;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Wire commands (human UI, scripted demo, replay fixtures)
// ---------------------------------------------------------------------------

const base = { actorId: ActorIdSchema, baseRevision: z.number().int().nonnegative().optional() };
const SoundValueSchema = z.strictObject({
  preset: SoundPresetSchema,
  gain: z.number().min(0).max(LIMITS.soundGainMax),
  frequencyHz: z.number().min(LIMITS.soundFreqMin).max(LIMITS.soundFreqMax),
  durationSec: z.number().min(LIMITS.soundDurationSecMin).max(LIMITS.soundDurationSecMax),
});

export const ActionCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('WAIT'), waitSec: z.number().min(0).max(LIMITS.waitSecMax) }),
  z.strictObject({ ...base, action: z.literal('MOVE'), target: ZoneIdSchema }),
  z.strictObject({ ...base, action: z.literal('OCCUPY'), target: ZoneIdSchema }),
  z.strictObject({ ...base, action: z.literal('LEAVE') }),
  z.strictObject({
    ...base,
    action: z.literal('RESIZE_BODY'),
    value: z.number().min(LIMITS.bodyScaleMin).max(LIMITS.bodyScaleMax),
  }),
  z.strictObject({ ...base, action: z.literal('RECONFIGURE_BODY'), value: BodyFormSchema }),
  z.strictObject({ ...base, action: z.literal('SET_LIGHT'), target: z.literal('ceiling_light'), value: UnitSchema }),
  z.strictObject({
    ...base,
    action: z.literal('SET_LOCAL_LIGHT'),
    target: z.enum(['own_emitter', 'laptop_screen']),
    value: UnitSchema,
  }),
  z.strictObject({ ...base, action: z.literal('SET_CURTAIN'), target: z.literal('curtain'), value: UnitSchema }),
  z.strictObject({ ...base, action: z.literal('SET_WINDOW'), target: z.literal('window'), value: UnitSchema }),
  z.strictObject({ ...base, action: z.literal('SET_DOOR'), target: z.literal('door'), value: UnitSchema }),
  z.strictObject({ ...base, action: z.literal('SET_LAPTOP'), target: z.literal('laptop'), value: UnitSchema }),
  z.strictObject({ ...base, action: z.literal('SET_STORAGE'), target: z.enum(['wardrobe', 'drawer_a', 'drawer_b']), value: UnitSchema }),
  z.strictObject({ ...base, action: z.literal('PLAY_SOUND'), target: ActorIdSchema, value: SoundValueSchema }),
  z.strictObject({ ...base, action: z.literal('STOP_SOUND'), target: ActorIdSchema }),
  z.strictObject({
    ...base,
    action: z.literal('MODULATE_SOUND'),
    target: ActorIdSchema,
    value: z.strictObject({
      preset: SoundPresetSchema.optional(),
      gain: z.number().min(0).max(LIMITS.soundGainMax),
      frequencyHz: z.number().min(LIMITS.soundFreqMin).max(LIMITS.soundFreqMax),
    }),
  }),
  z.strictObject({ ...base, action: z.literal('PLACE_OBJECT'), target: ZoneIdSchema, value: z.strictObject({ kind: PropKindSchema }) }),
  z.strictObject({ ...base, action: z.literal('MOVE_OBJECT'), target: IdSchema, value: z.strictObject({ position: Vec3Schema }) }),
  z.strictObject({ ...base, action: z.literal('REMOVE_OWN_OBJECT'), target: IdSchema }),
  z.strictObject({ ...base, action: z.literal('INVITE_VISITOR') }),
  z.strictObject({ ...base, action: z.literal('INVITE_INTENT') }),
  z.strictObject({ ...base, action: z.literal('REQUEST_VISITOR_LEAVE'), target: ActorIdSchema }),
  z.strictObject({ ...base, action: z.literal('UPDATE_PREFERENCE'), target: PreferenceKeySchema, value: UnitSchema }),
  z.strictObject({ ...base, action: z.literal('UPDATE_MEMORY'), value: TextSchema(LIMITS.memoryChars) }),
  z.strictObject({
    ...base,
    action: z.literal('SET_RULES'),
    value: z.strictObject({ rules: z.array(RuleInputSchema).max(LIMITS.rulesPerRevision), clear: z.boolean() }),
  }),
  z.strictObject({ ...base, action: z.literal('SET_COMPOSITION'), value: CompositionInputSchema.nullable() }),
  z.strictObject({ ...base, action: z.literal('BEGIN_COHABITATION') }),
]);

// ---------------------------------------------------------------------------
// State and event schemas (import validation, never trusted JSON patches)
// ---------------------------------------------------------------------------

export const BodyStateSchema = z.strictObject({
  scale: z.number().min(LIMITS.bodyScaleMin).max(LIMITS.bodyScaleMax),
  form: BodyFormSchema,
  extents: Vec3Schema,
});
export const SoundStateSchema = z.strictObject({
  preset: SoundPresetSchema,
  gain: z.number().min(0).max(LIMITS.soundGainMax),
  frequencyHz: z.number().min(LIMITS.soundFreqMin).max(LIMITS.soundFreqMax),
  startedAtMs: z.number().nonnegative(),
  endsAtMs: z.number().nonnegative(),
  durationSec: z.number().positive(),
});
export const MotionStateSchema = z.strictObject({
  path: z.array(Vec3Schema).min(2),
  startTimeMs: z.number().nonnegative(),
  durationMs: z.number().positive(),
  from: Vec3Schema,
  to: Vec3Schema,
  reservedZone: z.union([ZoneIdSchema, z.literal('outside')]),
  cumulative: z.array(z.number().nonnegative()),
  eventSeq: z.number().int().nonnegative(),
  kind: z.enum(['MOVE', 'OCCUPY', 'LEAVE', 'INVITE_VISITOR']),
});
export const IntentionSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['drive', 'composition', 'rule', 'invite', 'recovery']),
  motive: z.string().max(160),
  ruleId: IdSchema.optional(),
  compositionId: IdSchema.optional(),
  attempts: z.number().int().nonnegative(),
});
export const MemoryNoteSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  simulationTimeMs: z.number().nonnegative(),
  text: TextSchema(LIMITS.memoryChars),
});
export const AgentProfileSchema = z.strictObject({
  preferences: PreferencesSchema,
  rules: z.array(RuleSchema).max(LIMITS.rules),
  composition: CompositionSchema.nullable(),
  memory: z.array(MemoryNoteSchema).max(LIMITS.memoryNotes),
  inviteIntent: z.boolean(),
});
export const OutcomeSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  simulationTimeMs: z.number().nonnegative(),
  action: z.string().min(1).max(32),
  status: z.enum(['accepted', 'rejected']),
  reasonCode: z.string().min(1).max(32).optional(),
  layer: z.enum(['human', 'behaviour', 'cognitive', 'system', 'scripted', 'replay']),
});
export const AgentStateSchema = z.strictObject({
  actorId: ActorIdSchema,
  kind: z.enum(['resident', 'visitor']),
  present: z.boolean(),
  zoneId: z.union([ZoneIdSchema, z.literal('outside')]),
  position: Vec3Schema,
  body: BodyStateSchema,
  motion: MotionStateSchema.nullable(),
  reservation: z.union([ZoneIdSchema, z.literal('outside')]).nullable(),
  emitter: z.number().min(0).max(1),
  sound: SoundStateSchema.nullable(),
  profile: AgentProfileSchema,
  perception: z.enum(['spatial-fine', 'spectral-fine', 'neutral']),
  visualSeed: z.number().int().nonnegative(),
  recentOutcomes: z.array(OutcomeSchema).max(LIMITS.recentOutcomes),
  nextDueMs: z.number().nonnegative(),
  intention: IntentionSchema.nullable(),
  invitedBy: ActorIdSchema.optional(),
  leaveRequestedBy: ActorIdSchema.nullable(),
  exiting: z.boolean(),
});
export const PropStateSchema = z.strictObject({
  id: IdSchema,
  kind: PropKindSchema,
  ownerId: ActorIdSchema,
  position: Vec3Schema,
  size: z.number().positive().max(LIMITS.propFootprint),
  visualSeed: z.number().int().nonnegative(),
  createdSeq: z.number().int().nonnegative(),
});
export const HumanStateSchema = z.strictObject({
  actorId: z.literal('RESIDENT//00'),
  position: Vec3Schema,
  zoneId: ZoneIdSchema.nullable(),
  stance: z.enum(['floor', 'lower_bed', 'upper_bed']),
  eyesY: z.number().nonnegative(),
  yaw: z.number(),
});
export const SharedControlSchema = z.enum([
  'ceiling_light',
  'curtain',
  'window',
  'door',
  'laptop_lid',
  'laptop_screen',
  'wardrobe',
  'drawer_a',
  'drawer_b',
]);
export const WorldStateSchema = z.strictObject({
  layoutVersion: z.number().int().positive(),
  // A recording or stored session made before bodies grew has no model recorded: it keeps the one it was made with.
  bodyModel: z.enum(['legacy', 'posture']).default('legacy'),
  revision: z.number().int().nonnegative(),
  simulationTimeMs: z.number().nonnegative(),
  nextSeq: z.number().int().nonnegative(),
  phase: z.enum(['alone', 'cohabitation']),
  controls: z.strictObject({
    ceiling_light: UnitSchema,
    curtain: UnitSchema,
    window: UnitSchema,
    door: UnitSchema,
    laptop_lid: UnitSchema,
    laptop_screen: UnitSchema,
    // Storage came after the first recordings: a state saved without it still validates.
    wardrobe: UnitSchema.optional(),
    drawer_a: UnitSchema.optional(),
    drawer_b: UnitSchema.optional(),
  }),
  lastLightChangeMs: z.number(),
  agents: z.record(ActorIdSchema, AgentStateSchema),
  props: z.record(IdSchema, PropStateSchema),
  human: HumanStateSchema,
  counters: z.strictObject({
    prop: z.number().int().nonnegative(),
    visitor: z.number().int().nonnegative(),
    composition: z.number().int().nonnegative(),
    rule: z.number().int().nonnegative(),
  }),
  acceptedOperations: z.number().int().nonnegative(),
  controlHistory: z.array(
    z.strictObject({
      seq: z.number().int().nonnegative(),
      simulationTimeMs: z.number().nonnegative(),
      actorId: ActorIdSchema,
      target: SharedControlSchema,
      delta: z.number(),
      // Recordings made before the door's contact model keep entries without it.
      after: z.number().optional(),
    }),
  ),
});

const ReasonCodeSchema = z.enum([
  'UNKNOWN_ACTION', 'UNKNOWN_TARGET', 'UNKNOWN_ACTOR', 'NOT_PRESENT', 'NOT_SELF',
  'MALFORMED_VALUE', 'OUT_OF_BOUNDS', 'OUT_OF_REACH', 'WALL_BLOCKED', 'PATH_BLOCKED',
  'OCCUPIED', 'CAPACITY', 'LIMIT_PROPS', 'LIMIT_VISITORS', 'LIMIT_RULES', 'NOT_OWNER',
  'DOOR_CLOSED', 'BLOCKED', 'RATE_LIMITED', 'NO_CHANGE', 'HUMAN_INTERVENTION_DISABLED',
  'BUSY', 'INVALID_POSITION', 'INVALID_DECISION', 'PROVIDER_STOPPED', 'BUDGET_EXHAUSTED',
  'TIMEOUT', 'ABORTED',
]);
const LayerSchema = z.enum(['human', 'behaviour', 'cognitive', 'system', 'scripted', 'replay']);
const ActionTypeSchema = z.enum([
  'WAIT', 'MOVE', 'OCCUPY', 'LEAVE', 'RESIZE_BODY', 'RECONFIGURE_BODY', 'SET_LIGHT',
  'SET_LOCAL_LIGHT', 'SET_CURTAIN', 'SET_WINDOW', 'SET_DOOR', 'SET_LAPTOP', 'PLAY_SOUND',
  'STOP_SOUND', 'MODULATE_SOUND', 'PLACE_OBJECT', 'MOVE_OBJECT', 'REMOVE_OWN_OBJECT',
  'INVITE_VISITOR', 'INVITE_INTENT', 'REQUEST_VISITOR_LEAVE', 'UPDATE_PREFERENCE',
  'UPDATE_MEMORY', 'SET_RULES', 'SET_COMPOSITION', 'BEGIN_COHABITATION',
]);

/** Commands added after the first recordings, and the room's derived consequences: valid event names. */
const LaterActionSchema = z.enum(['SET_STORAGE']);
export const ConsequenceActionSchema = z.enum(['BUNK_CONTACT', 'BED_VIBRATION', 'ACOUSTIC_EVENT']);

export const ChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('control'), target: SharedControlSchema, before: z.number(), after: z.number() }),
  z.strictObject({ kind: z.literal('phase'), before: z.enum(['alone', 'cohabitation']), after: z.enum(['alone', 'cohabitation']) }),
  z.strictObject({ kind: z.literal('actorSpawn'), actor: AgentStateSchema }),
  z.strictObject({ kind: z.literal('actorRemove'), actorId: ActorIdSchema }),
  z.strictObject({ kind: z.literal('actorBody'), actorId: ActorIdSchema, before: BodyStateSchema, after: BodyStateSchema }),
  z.strictObject({ kind: z.literal('actorMotion'), actorId: ActorIdSchema, motion: MotionStateSchema.nullable() }),
  z.strictObject({ kind: z.literal('actorZone'), actorId: ActorIdSchema, before: z.string().max(48), after: z.string().max(48), position: Vec3Schema }),
  z.strictObject({ kind: z.literal('actorEmitter'), actorId: ActorIdSchema, before: z.number(), after: z.number() }),
  z.strictObject({ kind: z.literal('actorSound'), actorId: ActorIdSchema, sound: SoundStateSchema.nullable() }),
  z.strictObject({ kind: z.literal('preference'), actorId: ActorIdSchema, key: PreferenceKeySchema, before: z.number(), after: z.number() }),
  z.strictObject({ kind: z.literal('rules'), actorId: ActorIdSchema, before: z.array(RuleSchema), after: z.array(RuleSchema) }),
  z.strictObject({ kind: z.literal('composition'), actorId: ActorIdSchema, before: CompositionSchema.nullable(), after: CompositionSchema.nullable() }),
  z.strictObject({ kind: z.literal('memory'), actorId: ActorIdSchema, added: MemoryNoteSchema, evicted: MemoryNoteSchema.nullable() }),
  z.strictObject({ kind: z.literal('intent'), actorId: ActorIdSchema, invite: z.boolean() }),
  z.strictObject({ kind: z.literal('intention'), actorId: ActorIdSchema, before: IntentionSchema.nullable(), after: IntentionSchema.nullable() }),
  z.strictObject({ kind: z.literal('propAdd'), prop: PropStateSchema }),
  z.strictObject({ kind: z.literal('propMove'), propId: IdSchema, before: Vec3Schema, after: Vec3Schema }),
  z.strictObject({ kind: z.literal('propRemove'), propId: IdSchema }),
  z.strictObject({ kind: z.literal('leaveRequest'), visitorId: ActorIdSchema, by: ActorIdSchema.nullable() }),
  z.strictObject({ kind: z.literal('nextDue'), actorId: ActorIdSchema, before: z.number(), after: z.number() }),
  z.strictObject({ kind: z.literal('outcome'), actorId: ActorIdSchema, outcome: OutcomeSchema }),
]);

export const ProvenanceInfoSchema = z.strictObject({
  provider: z.string().max(64).optional(),
  modelId: z.string().max(200).optional(),
  modelRevision: z.string().max(64).optional(),
  inferenceMs: z.number().nonnegative().optional(),
  repairUsed: z.boolean().optional(),
  attemptsUsed: z.number().int().nonnegative().optional(),
});

const AggSchema = z.number().nonnegative();
const ZoneRefSchema = z.string().min(1).max(48);
const ObservationOtherSchema = z.strictObject({
  actorId: ActorIdSchema,
  kind: z.enum(['human', 'resident', 'visitor']),
  zone: ZoneRefSchema,
  distanceM: AggSchema.optional(),
  bodyScale: z.number().positive(),
  bodyForm: BodyFormSchema,
  sound: SoundPresetSchema.nullable(),
  soundBand: z.enum(['low', 'mid', 'high']).nullable(),
  emitter: z.union([z.number(), z.boolean()]),
  moving: z.boolean(),
});
const AffordanceSchema = z.strictObject({
  action: z.string().min(1).max(32),
  targets: z.array(ZoneRefSchema).max(64).optional(),
  values: z.array(z.string().max(48)).max(64).optional(),
  status: z.enum(['available', 'unavailable']),
  reason: z.string().min(1).max(32).optional(),
});

/** One derived bodily stimulus; optional, so observations recorded without any still validate. */
export const SensationSchema = z.strictObject({
  kind: z.literal('vibration'),
  source: z.enum(['door', 'body']),
  level: z.number().min(0).max(BUNK_VIBRATION.upperBerth),
  ageSec: AggSchema,
  seq: z.number().int().nonnegative(),
  by: ActorIdSchema,
});
export const HeardSoundSchema = z.strictObject({
  kind: z.string().min(1).max(16),
  by: ActorIdSchema,
  level: AggSchema,
  distanceM: AggSchema.optional(),
  ageSec: AggSchema,
  seq: z.number().int().nonnegative(),
  causeSeq: z.number().int().nonnegative(),
});

/**
 * Observation persisted with a cognitive decision. Physical sensor features
 * are never persisted with events: `physical` must be `disabled` here.
 */
export const PersistedObservationSchema = z.strictObject({
  actorId: ActorIdSchema,
  revision: z.number().int().nonnegative(),
  simTimeSec: AggSchema,
  mode: z.enum(['A', 'B', 'C']),
  self: z.strictObject({
    zone: ZoneRefSchema,
    scale: z.number().positive(),
    form: BodyFormSchema,
    emitter: UnitSchema,
    sound: z.strictObject({ preset: SoundPresetSchema, gain: AggSchema, frequencyHz: AggSchema }).nullable(),
    moving: z.boolean(),
    reservedZone: ZoneRefSchema.nullable(),
  }),
  profile: z.strictObject({
    preferences: PreferencesSchema,
    rules: z.array(RuleSchema).max(LIMITS.rules),
    composition: CompositionSchema.nullable(),
    memory: z.array(TextSchema(LIMITS.memoryChars)).max(LIMITS.memoryNotes),
  }),
  world: z.strictObject({
    ceilingLight: UnitSchema,
    curtain: UnitSchema,
    window: UnitSchema,
    door: UnitSchema,
    laptop: z.strictObject({ lid: UnitSchema, screen: UnitSchema }).nullable(),
    localEmitters: AggSchema,
    looseProps: z.number().int().nonnegative(),
    // Both fields came after the first recordings; an observation saved without them still validates.
    storage: z.strictObject({ wardrobe: UnitSchema, drawer_a: UnitSchema, drawer_b: UnitSchema }).optional(),
    props: z.array(z.strictObject({ id: IdSchema, by: ActorIdSchema, zone: ZoneRefSchema })).max(LIMITS.looseProps).optional(),
  }),
  others: z.array(ObservationOtherSchema).max(8),
  // Raised voices came after the first recordings; an observation saved without them still validates.
  waiting: z.array(ActorIdSchema).max(LIMITS.residents + LIMITS.visitors).optional(),
  visitorsPresent: z.number().int().nonnegative(),
  changes: z.array(
    z.strictObject({
      seq: z.number().int().nonnegative(),
      by: ActorIdSchema,
      target: ZoneRefSchema,
      before: z.number(),
      after: z.number(),
      agoSec: AggSchema,
    }),
  ).max(24),
  sensations: z.array(SensationSchema).max(LIMITS.sensations).optional(),
  heard: z.array(HeardSoundSchema).max(LIMITS.heard).optional(),
  dedications: z.array(
    z.strictObject({ from: ActorIdSchema, summary: z.string().max(160), agoSec: AggSchema }),
  ).max(8),
  leaveRequestedBy: ActorIdSchema.nullable(),
  affordances: z.array(AffordanceSchema).max(64),
  recentOutcomes: z.array(
    z.strictObject({
      action: z.string().min(1).max(32),
      status: z.enum(['accepted', 'rejected']),
      reason: z.string().min(1).max(32).optional(),
      layer: z.enum(['human', 'behaviour', 'cognitive', 'system', 'scripted', 'replay']),
      agoSec: AggSchema,
    }),
  ).max(LIMITS.recentOutcomes),
  physical: z.strictObject({ status: z.literal('disabled'), reason: z.string().max(160) }),
});

export const WorldEventSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  simulationTimeMs: z.number().nonnegative(),
  actorId: ActorIdSchema,
  layer: LayerSchema,
  action: z.string().min(1).max(32),
  target: z.string().max(48).optional(),
  value: z.unknown().optional(),
  status: z.enum(['accepted', 'rejected']),
  reasonCode: ReasonCodeSchema.optional(),
  reasonDetail: z.string().max(400).optional(),
  waitSec: z.number().nonnegative().optional(),
  nextDueMs: z.number().nonnegative().optional(),
  baseRevision: z.number().int().nonnegative().optional(),
  decisionId: z.string().max(64).optional(),
  causeSeq: z.number().int().nonnegative().optional(),
  addressee: ActorIdSchema.optional(),
  motive: z.string().max(160).optional(),
  derived: z.boolean().optional(),
  provenance: ProvenanceInfoSchema.optional(),
  changes: z.array(ChangeSchema),
  raw: z.string().max(8000).optional(),
  note: z.string().max(LIMITS.noteChars).optional(),
  observation: z.unknown().optional(),
}).refine(
  (event) => ActionTypeSchema.safeParse(event.action).success ||
    LaterActionSchema.safeParse(event.action).success ||
    ConsequenceActionSchema.safeParse(event.action).success ||
    (event.status === 'rejected' && event.reasonCode === 'UNKNOWN_ACTION'),
  { message: 'Unknown action names are allowed only as rejected attempts.' },
);

export const SessionMetadataSchema = z.strictObject({
  id: IdSchema,
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
  mode: z.enum(['A', 'B', 'C']),
  provenance: z.enum([
    'procedural-baseline',
    'scripted-demo',
    'recorded-model',
    'live-local',
    'live-remote',
  ]),
  provider: z.string().max(64).optional(),
  modelId: z.string().max(200).optional(),
  modelRevision: z.string().max(64).optional(),
  params: z.record(z.string().max(48), z.union([z.string().max(120), z.number(), z.boolean()])).optional(),
  seed: z.number().int().nonnegative(),
  layoutVersion: z.number().int().positive(),
  remoteAttemptsUsed: z.number().int().nonnegative(),
  remoteSessionCap: z.number().int().min(1).max(LIMITS.remoteSessionCapMax),
  consents: z.strictObject({ remoteSignals: z.boolean(), persistPhysical: z.boolean() }),
  language: z.enum(['ru', 'en']),
  paused: z.boolean(),
  label: z.string().max(80).optional(),
});

export const CheckpointSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  simulationTimeMs: z.number().nonnegative(),
  state: WorldStateSchema,
});

export const SurveySchema = z.strictObject({
  comfort: z.number().int().min(1).max(5),
  privacy: z.number().int().min(1).max(5),
  predictability: z.number().int().min(1).max(5),
  control: z.number().int().min(1).max(5),
  crampedness: z.number().int().min(1).max(5),
  presence: z.number().int().min(1).max(5),
  note: z.string().max(400).optional(),
  submittedAt: z.string().max(40),
});

export const PhysicalSummarySchema = z.strictObject({
  movementSec: z.strictObject({ still: AggSchema, small: AggSchema, large: AggSchema }),
  mic: z
    .strictObject({ meanRms: UnitSchema, maxRms: UnitSchema, samples: z.number().int().nonnegative() })
    .nullable(),
  source: z.enum(['xr-tracking', 'desktop-simulated', 'synthetic-demo']),
});

export const SessionEnvelopeSchema = z.strictObject({
  format: z.literal('quiet-hours/session'),
  version: z.literal(1),
  session: SessionMetadataSchema,
  initialState: WorldStateSchema,
  events: z.array(WorldEventSchema).max(LIMITS.maxEvents),
  checkpoints: z.array(CheckpointSchema),
  survey: SurveySchema.optional(),
  physicalSummary: PhysicalSummarySchema.optional(),
});
