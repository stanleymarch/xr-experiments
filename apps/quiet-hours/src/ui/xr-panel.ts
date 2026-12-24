import { UIKit, Vector3 } from '@iwsdk/core';
import type { UIKitMLAsset, World } from '@iwsdk/core';
import type { AppBridge, AppSnapshot } from '../runtime/contracts.js';
import type { UiBinding } from './binding.js';
import { noticeText, translate } from './i18n/index.js';
import type { TranslationKey } from './i18n/index.js';
import { activeSensations, formatTime, journalLines, selectUiView, selectXrView } from './view-model.js';

/** Scene-authored, world-space UI. Safety never goes through the world command bus. */
export function createXrSafetyPanel(world: World, bridge: AppBridge): UiBinding {
  const safety = world.requireSceneObject<UIKitMLAsset>('safety-panel');
  const lab = world.requireSceneObject<UIKitMLAsset>('lab-panel');
  /**
   * A hidden panel leaves the room. An invisible one keeps its place among the pointers' targets:
   * on the flat page a press meant for the light switch pressed the safety panel's LAB button where
   * the panel would have stood, and the LAB opened instead of the lamp going out.
   */
  const home = new Map<UIKitMLAsset, Vector3>([[safety, safety.position.clone()], [lab, lab.position.clone()]]);
  const parked = new Vector3(0, -1000, 0);
  const park = (panel: UIKitMLAsset, shown: boolean): void => {
    panel.visible = shown;
    panel.position.copy(shown ? home.get(panel)! : parked);
  };
  const cleanups: (() => void)[] = [];
  let snapshot = bridge.getSnapshot();
  let destroyed = false;

  /** Addressable control whose click listener is released on destroy. */
  function bind<T extends UIKit.Component<any>>(panel: UIKitMLAsset, id: string, onClick: () => void): T {
    const control = panel.requireElementById<T>(id);
    control.name = id;
    control.addEventListener('click', onClick);
    cleanups.push(() => control.removeEventListener('click', onClick));
    return control;
  }

  bind(safety, 'pause-button', () => (snapshot.session?.paused ? bridge.resume() : bridge.pause()));
  bind(safety, 'mute-button', () => bridge.setMuted(!snapshot.muted));
  bind(safety, 'exit-button', () => { void bridge.exit(); });
  bind(safety, 'lab-button', () => bridge.setLabOpen(!snapshot.labOpen));
  const cohabitation = bind(safety, 'cohabitation-button', () => bridge.beginCohabitation());
  // Deliberate upper-berth entry: an aimed press on a labelled control, never a default.
  const upper = bind(safety, 'upper-button', () => bridge.enterUpperBerth());
  bind(safety, 'window-bed-button', () => bridge.setViewpoint('window_bed'));
  bind(safety, 'floor-return-button', () => bridge.returnToFloor());
  const reseat = bind(safety, 'reseat-button', () => bridge.enterUpperBerth());
  bind(lab, 'lab-close-button', () => bridge.setLabOpen(false));

  const pause = safety.requireElementById<UIKit.Text>('pause-label');
  const mute = safety.requireElementById<UIKit.Text>('mute-label');
  const status = safety.requireElementById<UIKit.Text>('safety-status');
  const latestNotice = safety.requireElementById<UIKit.Text>('safety-notice');
  const veil = safety.requireElementById<UIKit.Text>('veil-text');
  const labText = lab.requireElementById<UIKit.Text>('lab-text');
  const labJournal = lab.requireElementById<UIKit.Text>('lab-journal');
  /**
   * Each element's text is drawn by a UIKit Text component under it, and white-space is not an
   * inherited property: pre-line declared on the element in the markup never reaches that
   * component, so line breaks written here were collapsed into spaces. Set on the component.
   */
  const keepLineBreaks = (element: UIKit.Component<any>): void => {
    element.children.find((child): child is UIKit.Text => child instanceof UIKit.Text)?.setProperties({ whiteSpace: 'pre-line' });
  };
  for (const element of [status, latestNotice, veil, labText, labJournal]) keepLineBreaks(element);
  /** Labels that change only with the language. */
  const labels = [
    [safety.requireElementById<UIKit.Text>('exit-label'), 'exit'],
    [safety.requireElementById<UIKit.Text>('lab-label'), 'lab'],
    [safety.requireElementById<UIKit.Text>('floor-return-label'), 'xrFloor'],
    [safety.requireElementById<UIKit.Text>('upper-label'), 'xrUpper'],
    [safety.requireElementById<UIKit.Text>('window-bed-label'), 'xrWindowBed'],
    [safety.requireElementById<UIKit.Text>('reseat-label'), 'xrReseat'],
    [safety.requireElementById<UIKit.Text>('cohabitation-label'), 'cohabitation'],
    [lab.requireElementById<UIKit.Text>('lab-close-label'), 'close'],
  ] as const satisfies readonly (readonly [UIKit.Text, TranslationKey])[];
  let previousLanguage = '';

  function update(next: AppSnapshot): void {
    if (destroyed) return;
    snapshot = next;
    const view = selectUiView(snapshot);
    const xr = selectXrView(snapshot);
    park(safety, xr.safety);
    park(lab, xr.lab);
    const t = (key: TranslationKey) => translate(snapshot.language, key);
    if (snapshot.language !== previousLanguage) {
      for (const [label, key] of labels) label.setProperties({ text: t(key) });
      previousLanguage = snapshot.language;
    }
    pause.setProperties({ text: t(view.pauseKey) });
    mute.setProperties({ text: t(view.muteKey === 'unmute' ? 'xrSoundOn' : 'xrSoundOff') });
    status.setProperties({ text: `${snapshot.session?.mode ?? ''} / ${snapshot.session?.provenance ?? ''}\nr${snapshot.session?.revision ?? 0} / ${formatTime(snapshot.session?.simulationTimeMs ?? 0)}` });
    const notice = snapshot.notices[snapshot.notices.length - 1];
    latestNotice.setProperties({ text: notice ? noticeText(snapshot.language, notice) : '', display: notice ? 'flex' : 'none' });
    upper.setProperties({ display: xr.upper ? 'flex' : 'none' });
    reseat.setProperties({ display: xr.reseat ? 'flex' : 'none' });
    cohabitation.setProperties({ display: xr.cohabitation ? 'flex' : 'none' });
    veil.setProperties({ text: xr.reseat ? t('veil') : '', display: xr.reseat ? 'flex' : 'none' });
    if (xr.lab) {
      const records = bridge.getLab();
      labText.setProperties({ text: [
        `${t('revision')}: ${snapshot.session?.revision ?? 0}`,
        `${t('provider')}: ${snapshot.provider ? t(`provider.${snapshot.provider.state}`) : t('noProvider')}`,
        translate(snapshot.language, 'attempts', { used: snapshot.session?.attemptsUsed ?? 0, cap: snapshot.session?.attemptsCap ?? 0 }),
        `${t('scheduler')}: ${records?.scheduler.inFlight ? records.scheduler.activeActor ?? '' : '-'}`,
        ...Object.entries(records?.scheduler.nextDueSec ?? {}).map(([actor, due]) => `${actor}: ${due.toFixed(1)} s`),
        `${t('agents')}: ${snapshot.world?.agents.filter((agent) => agent.present).length ?? 0}`,
        ...activeSensations(snapshot).slice(0, 3),
        `${t('decisions')}: ${records?.decisions.length ?? 0}`,
        `${t('behaviour')}: ${records?.behaviour.length ?? 0}`,
      ].join('\n') });
      labJournal.setProperties({ text: [
        `${t('journal')}:`,
        ...(records ? journalLines(records.events, 5) : []),
        '',
        t('labDisclaimer'),
      ].join('\n') });
    }
  }
  const unsubscribe = bridge.subscribe(update);
  update(snapshot);
  return {
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe();
      for (const cleanup of cleanups) cleanup();
      park(safety, false);
      park(lab, false);
    },
  };
}
