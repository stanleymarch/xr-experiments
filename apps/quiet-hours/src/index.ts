import { AssetManager, World } from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { ROOM_ASSET_IDS } from './assets.js';
import { createAgentRuntime } from './agents/index.js';
import { createAudioEngine } from './audio/audio-engine.js';
import { LAYOUT_VERSION } from './environment/room-layout.js';
import { AppController } from './runtime/app-controller.js';
import type { Language } from './runtime/contracts.js';
import { createDomUi, installXrFontCharset } from './ui/index.js';
import { translate } from './ui/i18n/index.js';
import { LocalIntelAdapter, RecordingAdapter, RemoteIntelAdapter, SensorAdapter, SessionStoreAdapter } from './app/adapters.js';
import { QuietHoursState } from './app/components.js';
import { createStage } from './app/stage.js';
import { createLiveFrame, registerAppSystems } from './app/systems.js';
import { createSceneGateway, installXrLifecycle } from './app/xr-lifecycle.js';
import type { XrLifecycle } from './app/xr-lifecycle.js';

/**
 * A slow link must not end the visit. The SDK default of 30 seconds per file was sized for a fast
 * one: on a 1.5 Mbit/s line the room's largest textures were still arriving when it ran out.
 */
const ROOM_ASSET_TIMEOUT_MS = 90_000;
const ROOM_ASSET_ATTEMPTS = 3;

function bootLanguage(): Language {
  return /^ru\b/iu.test(navigator.language) ? 'ru' : 'en';
}

/** The cover from index.html: the title alone, or a retry instead of a crash when the room cannot load. */
function bootCover(root: HTMLElement): { fail: (language: Language) => void } {
  const status = root.querySelector<HTMLElement>('#qh-boot-status');
  const retry = root.querySelector<HTMLButtonElement>('#qh-boot-retry');
  return {
    fail: (language) => {
      if (!status || !retry) return;
      status.setAttribute('role', 'alert');
      status.textContent = translate(language, 'bootFailed');
      retry.textContent = translate(language, 'bootRetry');
      retry.hidden = false;
      retry.addEventListener('click', () => location.reload());
    },
  };
}

async function loadRoom(onDone: (done: number) => void): Promise<void> {
  AssetManager.setLoadTimeout(ROOM_ASSET_TIMEOUT_MS);
  let done = 0;
  await Promise.all(ROOM_ASSET_IDS.map(async (id) => {
    for (let attempt = 1; ; attempt++) {
      try {
        await AssetManager.loadAsset(id);
        onDone(++done);
        return;
      } catch (error) {
        if (attempt >= ROOM_ASSET_ATTEMPTS) throw error;
        console.warn(`[QUIET//HOURS] Room asset "${id}" failed, attempt ${attempt} of ${ROOM_ASSET_ATTEMPTS}; retrying.`, error);
      }
    }
  }));
}

async function boot(): Promise<void> {
  const container = document.getElementById('scene-container');
  const uiRoot = document.getElementById('ui-root');
  if (!(container instanceof HTMLDivElement) || !uiRoot) throw new Error('QUIET//HOURS containers are missing.');
  const restoreFonts = installXrFontCharset();
  const world = await World.create(container, projectOptions);
  const sensors = new SensorAdapter();
  const audio = createAudioEngine();
  const local = new LocalIntelAdapter();
  const remote = new RemoteIntelAdapter();
  const store = new SessionStoreAdapter();
  const frame = createLiveFrame();
  let lifecycle: XrLifecycle;
  const scene = createSceneGateway(world, () => lifecycle.interaction);
  const controller = new AppController({
    scene, sensors, audio, local, remote, store,
    recordings: new RecordingAdapter(import.meta.env.BASE_URL),
    createAgentRuntime,
    layoutVersion: LAYOUT_VERSION,
    baseUrl: import.meta.env.BASE_URL,
  });
  // The start screen is text: it does not wait for the room. Start stays disabled until the room is in.
  controller.setRoomLoading({ done: 0, total: ROOM_ASSET_IDS.length });
  const ui = createDomUi(uiRoot, controller, import.meta.env.BASE_URL);
  void controller.detectDevice();
  void controller.listSessions();
  try {
    await loadRoom((done) => controller.setRoomLoading({ done, total: ROOM_ASSET_IDS.length }));
  } catch (error) {
    // Handled: the visitor gets a sentence and a retry, so this is a diagnosis, not a crash.
    console.warn('[QUIET//HOURS] The room could not be loaded:', error);
    ui.destroy();
    bootCover(uiRoot).fail(bootLanguage());
    return;
  }
  const stage = createStage(world);
  lifecycle = installXrLifecycle(world, controller, controller, sensors, stage, frame);
  const stateEntity = world.createTransformEntity();
  stateEntity.object3D!.name = 'quiet-hours-state';
  stateEntity.addComponent(QuietHoursState);
  const systems = registerAppSystems({ world, controller, stage, sensors, audio, frame, stateEntity, interaction: lifecycle.interaction });
  // Releases Start; a Start pressed meanwhile runs now that the room can take a session.
  controller.setRoomLoading(null);
  world.addCleanup(() => {
    controller.pause();
    systems.dispose();
    lifecycle.dispose();
    ui.destroy();
    sensors.dispose();
    void audio.dispose();
    void local.dispose();
    void remote.dispose();
    stage.dispose();
    stateEntity.destroy();
    restoreFonts();
  });
}

void boot().catch((error: unknown) => {
  console.error('[QUIET//HOURS] Startup failed:', error);
  const root = document.getElementById('ui-root');
  if (root) bootCover(root).fail(bootLanguage());
});
