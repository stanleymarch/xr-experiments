import type { AppSnapshot, LabView, Language } from '../runtime/contracts.js';
import type { AgentObservation, Composition, Rule } from '../simulation/types.js';
import { PREFERENCE_KEYS } from '../simulation/types.js';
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

export function formatLab(snapshot: AppSnapshot, lab: LabView | null): LabSection[] {
  const t = (key: TranslationKey) => translate(snapshot.language, key);
  const text = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (!lab) return [{ id: 'empty', title: t('labTitle'), text: t('empty') }];
  const sections: LabSection[] = [
    { id: 'state', title: t('state'), text: text({ session: snapshot.session, world: snapshot.world }) },
    { id: 'provider', title: t('provider'), text: text({ ...snapshot.provider, actualModel: snapshot.remote?.lastResponseModel ?? snapshot.session?.modelId, attemptsUsed: snapshot.session?.attemptsUsed, attemptsCap: snapshot.session?.attemptsCap }) },
    { id: 'scheduler', title: t('scheduler'), text: text(lab.scheduler) },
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
    sections.push({ id: `agent-${agent.actorId}`, title: agent.actorId, text: [
      `${t('preferences')}\n${PREFERENCE_KEYS.map((key) => `${t(key)}: ${agent.preferences[key].toFixed(3)}`).join('\n')}`,
      `${t('rules')}\n${text(rules)}`,
      `${t('composition')}\n${text(composition)}\n${t('audience')}: ${agent.compositionAudience}`,
      `${t('memory')}\n${t('labDisclaimer')}\n${memory.join('\n') || t('empty')}`,
      `${t('observation')}\n${observed ? text(observed.observation) : t('noObservation')}`,
    ].join('\n\n') });
  }
  sections.push(
    { id: 'decisions', title: t('decisions'), text: lab.decisions.map((decision) => [
      `#${decision.seq} ${formatTime(decision.simulationTimeMs)} ${decision.actorId} ${decision.id} ${decision.status}`,
      `${t('inference')}: ${decision.inferenceMs ?? t('unknown')} · ${t('repair')}: ${decision.repairUsed} · ${t('reduced')}: ${decision.reducedSchema}`,
      `${decision.reasonCode ?? ''} ${decision.reason ?? ''}`,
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
