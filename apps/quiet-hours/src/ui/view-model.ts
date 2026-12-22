import type { AppSnapshot, LabView, Language } from '../runtime/contracts.js';
import type { AgentObservation, Composition, Rule, Sensation, WorldEvent } from '../simulation/types.js';
import { HUMAN_ACTOR_ID, PREFERENCE_KEYS } from '../simulation/types.js';
import { translate } from './i18n/index.js';
import type { TranslationKey } from './i18n/index.js';

/** Model/import strings remain literal text, never markup or a URL. */
export function writeText(target: { textContent: string | null }, value: unknown): void {
  target.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
}

export function formatBytes(bytes: number | 'unknown', language: Language): string {
  if (bytes === 'unknown') return translate(language, 'unknown');
  return `${(bytes / (1024 * 1024)).toLocaleString(language, { maximumFractionDigits: 2 })} MiB (${bytes.toLocaleString(language)} B)`;
}

export function formatTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function selectUiView(snapshot: AppSnapshot) {
  const session = snapshot.session;
  return {
    start: snapshot.screen === 'start', session: snapshot.screen === 'session',
    replay: snapshot.screen === 'session' && session?.replay === true,
    veil: snapshot.screen === 'session' && snapshot.veilActive,
    lab: snapshot.labOpen,
    survey: snapshot.screen === 'start' && snapshot.lastEnded !== null && !snapshot.lastEnded.surveySubmitted,
    canExport: snapshot.session !== null || snapshot.lastEnded !== null,
    status: session ? translate(snapshot.language, 'status', {
      mode: session.mode,
      provenance: translate(snapshot.language, `provenance.${session.provenance}`),
      provider: [session.provider, session.modelId].filter(Boolean).join(' / ') || translate(snapshot.language, 'noProvider'),
      revision: session.revision, time: formatTime(session.simulationTimeMs),
    }) : '',
    pauseKey: (session?.paused ? 'resume' : 'pause') as TranslationKey,
    muteKey: (snapshot.muted ? 'unmute' : 'mute') as TranslationKey,
  };
}

/**
 * World-space panel visibility. Safety UI exists only inside a live XR
 * session; the upper berth is offered only until the visitor sits there, so
 * entering it always takes a deliberate press.
 */
export function selectXrView(snapshot: AppSnapshot) {
  const inSession = snapshot.xrActive && snapshot.screen === 'session';
  return {
    safety: inSession,
    lab: inSession && snapshot.labOpen,
    upper: inSession && !snapshot.seatedUpper,
    reseat: inSession && snapshot.veilActive,
    cohabitation: inSession && snapshot.session?.phase === 'alone' && snapshot.session.replay !== true,
  };
}

export interface LabSection { id: string; title: string; text: string }

export function latestObservation(lab: LabView, actorId: string): { observation: AgentObservation; index: number } | null {
  for (let index = lab.events.length - 1; index >= 0; index--) {
    const event = lab.events[index];
    if (event.actorId === actorId && event.observation) return { observation: event.observation, index };
  }
  return null;
}

/** One felt stimulus as a bodily fact: what reaches the body, how strongly, how long ago. */
export function sensationText(language: Language, sensation: Sensation): string {
  return translate(language, 'sensationEntry', { name: translate(language, `sensation.${sensation.kind}.${sensation.source}`), level: sensation.level.toFixed(3), age: sensation.ageSec.toFixed(1) });
}

/** Every door vibration a body in the room takes right now, one line per body and change; the visitor is RESIDENT//00. */
export function activeSensations(snapshot: AppSnapshot): string[] {
  const world = snapshot.world;
  return [
    ...(world?.agents ?? []).flatMap((agent) => (agent.sensations ?? []).map((sensation) => `${agent.actorId}: ${sensationText(snapshot.language, sensation)}`)),
    ...(world?.human.sensations ?? []).map((sensation) => `${HUMAN_ACTOR_ID}: ${sensationText(snapshot.language, sensation)}`),
  ];
}

const trim = (value: number): string => String(Math.round(value * 1000) / 1000);

/**
 * Who or what produced an event: the visitor, a named model, the procedural
 * cycle, the behaviour layer carrying a decision out, a script, a replay, or
 * the room itself. A generated note is never presented as a mind at work.
 */
export function decisionSource(event: Pick<WorldEvent, 'layer' | 'derived' | 'provenance'>): string {
  if (event.derived) return 'room';
  const provider = event.provenance?.provider, model = event.provenance?.modelId;
  if (provider === 'procedural-baseline') return 'procedural cycle';
  if (provider === 'scripted-demo') return 'scripted demo';
  if (model) return `model ${model}`;
  if (provider) return provider;
  const layers = { human: 'visitor', behaviour: 'behaviour layer', cognitive: 'cognition', system: 'system', scripted: 'scripted', replay: 'replay' } as const;
  return layers[event.layer];
}

/** What an event did, read off its own record: the resource and its before and after. */
function eventDetail(event: WorldEvent): string {
  const parts: string[] = [];
  for (const change of event.changes) {
    switch (change.kind) {
      case 'control': parts.push(`${change.target} ${trim(change.before)}→${trim(change.after)}`); break;
      case 'preference': parts.push(`${change.key} ${trim(change.before)}→${trim(change.after)}`); break;
      case 'phase': parts.push(`${change.before}→${change.after}`); break;
      case 'actorZone': parts.push(`${change.before}→${change.after}`); break;
      case 'actorMotion': parts.push(change.motion ? `heading ${change.motion.reservedZone}` : event.motive === 'interrupted' ? 'stopped on the way' : 'arrived'); break;
      case 'actorSound': parts.push(change.sound ? `sound ${change.sound.preset}` : 'sound off'); break;
      case 'actorEmitter': parts.push(`emitter ${trim(change.after)}`); break;
      case 'actorBody': parts.push(`scale ${trim(change.after.scale)}, ${change.after.form}`); break;
      case 'actorSpawn': parts.push(`${change.actor.actorId} appears`); break;
      case 'actorRemove': parts.push(`${change.actorId} gone`); break;
      case 'propAdd': parts.push(`${change.prop.kind} placed`); break;
      case 'propMove': parts.push('object moved'); break;
      case 'propRemove': parts.push('object removed'); break;
      case 'composition': parts.push(change.after ? `composition for ${change.after.audience}` : 'composition cleared'); break;
      case 'rules': parts.push(`${change.after.length} rules`); break;
      case 'memory': parts.push('memory note'); break;
      case 'intent': parts.push(change.invite ? 'wants a guest' : 'invitation dropped'); break;
      case 'leaveRequest': parts.push(`asks ${change.visitorId} to leave`); break;
      case 'intention': parts.push(change.after?.motive ?? 'no intention'); break;
      case 'outcome': case 'nextDue': break;
    }
  }
  const value = event.value as { level?: number; source?: string } | undefined;
  if (event.action === 'ACOUSTIC_EVENT') parts.push(`sound ${event.target}, level ${value?.level ?? '?'}`);
  if (event.action === 'BUNK_CONTACT' || event.action === 'BED_VIBRATION') parts.push(`${value?.source ?? 'door'} vibration, level ${value?.level ?? '?'}`);
  if (event.status === 'rejected') parts.push(`refused: ${event.reasonCode ?? '?'}`);
  return parts.join(', ');
}

/**
 * The causal journal, one line per event: who acted and how, what the room
 * did about it, and which event that answers. A consequence names the act
 * it follows and an arrival the move that started it; nothing is linked by
 * time alone.
 */
export function journalLines(events: readonly WorldEvent[], limit = 80): string[] {
  const lines: string[] = [], observed = new Set<string>();
  for (const event of events.slice(-limit)) {
    const stamp = `#${event.seq} ${formatTime(event.simulationTimeMs)}`, cause = event.causeSeq !== undefined ? ` ← #${event.causeSeq}` : '';
    const detail = eventDetail(event);
    if (event.action === 'ACOUSTIC_EVENT' || event.action === 'BUNK_CONTACT' || event.action === 'BED_VIBRATION') {
      lines.push(`${stamp}   WORLD → ${event.action} ${detail}${cause}`);
      continue;
    }
    const source = `[${decisionSource(event)}]`;
    if (event.derived) {
      lines.push(`${stamp} ${event.actorId} ⇒ ${event.action} ${detail}${cause}`);
      continue;
    }
    if (event.observation) {
      // A decision's events all carry its observation: it is read once, at the first of them.
      const decision = event.decisionId ?? String(event.seq);
      if (!observed.has(decision)) {
        observed.add(decision);
        lines.push(`${stamp} ${event.actorId} OBSERVATION_UPDATED revision ${event.observation.revision} ${source}`);
      }
    }
    const motive = event.layer === 'behaviour' && event.motive ? ` (${event.motive})` : '';
    // The target already names the resource: the detail then gives only its change.
    const named = event.target !== undefined && detail.startsWith(`${event.target} `) ? detail.slice(event.target.length + 1) : detail;
    lines.push(`${stamp} ${event.actorId} → ${event.action}${event.target ? ` ${event.target}` : ''} ${named}${motive} ${source}`);
  }
  return lines;
}

export function formatLab(snapshot: AppSnapshot, lab: LabView | null): LabSection[] {
  const t = (key: TranslationKey) => translate(snapshot.language, key);
  const text = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (!lab) return [{ id: 'empty', title: t('labTitle'), text: t('empty') }];
  const sections: LabSection[] = [
    { id: 'state', title: t('state'), text: text({ session: snapshot.session, world: snapshot.world }) },
    { id: 'provider', title: t('provider'), text: text({ ...snapshot.provider, actualModel: snapshot.remote?.lastResponseModel ?? snapshot.session?.modelId, attemptsUsed: snapshot.session?.attemptsUsed, attemptsCap: snapshot.session?.attemptsCap }) },
    { id: 'scheduler', title: t('scheduler'), text: text(lab.scheduler) },
    { id: 'sensations', title: t('sensations'), text: activeSensations(snapshot).join('\n') || t('empty') },
    { id: 'journal', title: t('journal'), text: journalLines(lab.events).join('\n') || t('empty') },
  ];
  for (const agent of snapshot.world?.agents ?? []) {
    const observed = latestObservation(lab, agent.actorId);
    let rules: Rule[] = observed?.observation.profile.rules ?? [];
    let composition: Composition | null = observed?.observation.profile.composition ?? null;
    const memory = [...(observed?.observation.profile.memory ?? [])];
    for (let i = observed?.index ?? 0; i < lab.events.length; i++) {
      for (const change of lab.events[i].changes) {
        if ('actorId' in change && change.actorId === agent.actorId) {
          if (change.kind === 'rules') rules = change.after;
          if (change.kind === 'composition') composition = change.after;
          if (change.kind === 'memory') {
            if (change.evicted) {
              const index = memory.indexOf(change.evicted.text);
              if (index >= 0) memory.splice(index, 1);
            }
            memory.push(change.added.text);
          }
        }
      }
    }
    const heard = observed?.observation.heard ?? [];
    const lastDecision = lab.decisions.find((decision) => decision.actorId === agent.actorId);
    sections.push({ id: `agent-${agent.actorId}`, title: agent.actorId, text: [
      `${t('position')}: x ${agent.position.x.toFixed(2)}, y ${agent.position.y.toFixed(2)}, z ${agent.position.z.toFixed(2)} · ${agent.zoneId}${agent.moving ? ` · ${t('onTheWay')}` : ''}`,
      `${t('intention')}: ${agent.intention ?? t('none')}\n${t('source')}: ${lastDecision ? decisionSource({ layer: 'cognitive', provenance: { provider: lastDecision.provider, modelId: lastDecision.modelId } }) : t('noObservation')}`,
      `${t('preferences')}\n${PREFERENCE_KEYS.map((key) => `${t(key)}: ${agent.preferences[key].toFixed(3)}`).join('\n')}`,
      `${t('rules')}\n${text(rules)}`,
      `${t('composition')}\n${text(composition)}\n${t('audience')}: ${agent.compositionAudience}`,
      `${t('memory')}\n${t('labDisclaimer')}\n${memory.join('\n') || t('empty')}`,
      `${t('heard')}\n${heard.map((sound) => `${sound.kind} by ${sound.by} · level ${sound.level.toFixed(2)} · ${sound.ageSec.toFixed(1)} s · ← #${sound.causeSeq}`).join('\n') || t('empty')}`,
      `${t('observation')}\n${observed ? text(observed.observation) : t('noObservation')}`,
    ].join('\n\n') });
  }
  sections.push(
    { id: 'decisions', title: t('decisions'), text: lab.decisions.map((decision) => [
      `#${decision.seq} ${formatTime(decision.simulationTimeMs)} ${decision.actorId} ${decision.id} ${decision.status} · ${t('source')}: ${decisionSource({ layer: 'cognitive', provenance: { provider: decision.provider, modelId: decision.modelId } })}`,
      `${t('inference')}: ${decision.inferenceMs ?? t('unknown')} · ${t('repair')}: ${decision.repairUsed} · ${t('reduced')}: ${decision.reducedSchema}`,
      `${decision.reasonCode ?? ''} ${decision.reason ?? ''}`,
      ...(decision.sensations ? [`${t('sensations')}: ${decision.sensations.map((sensation) => sensationText(snapshot.language, sensation)).join('; ')}`] : []),
      `${t('raw')}:\n${decision.raw ?? ''}`,
      `${t('validated')}:\n${text(decision.revision ?? null)}`,
    ].join('\n')).join('\n\n') || t('empty') },
    { id: 'behaviour', title: t('behaviour'), text: text(lab.behaviour) },
    { id: 'history', title: t('history'), text: text(lab.events.flatMap((event) => event.changes.filter((change) => ['preference', 'rules', 'composition'].includes(change.kind)).map((change) => ({ seq: event.seq, simulationTimeMs: event.simulationTimeMs, decisionId: event.decisionId, ...change })))) },
    { id: 'events', title: t('events'), text: text(lab.events) },
    { id: 'metrics', title: t('metrics'), text: `${text(lab.metrics)}\n\n${t('conflicts')}` },
  );
  return sections;
}
