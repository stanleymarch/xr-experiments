import { World } from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { createAgentRuntime } from './agents/index.js';
import { createAudioEngine } from './audio/audio-engine.js';
import { LAYOUT_VERSION } from './environment/room-layout.js';
import { AppController } from './runtime/app-controller.js';
import { createDomUi, installXrFontCharset } from './ui/index.js';
import { LocalIntelAdapter, RecordingAdapter, RemoteIntelAdapter, SensorAdapter, SessionStoreAdapter } from './app/adapters.js';
import { QuietHoursState } from './app/components.js';
import { createStage } from './app/stage.js';
import { createLiveFrame, registerAppSystems } from './app/systems.js';
import { createSceneGateway, installXrLifecycle } from './app/xr-lifecycle.js';
import type { XrLifecycle } from './app/xr-lifecycle.js';

async function boot(): Promise<void> {
  const container = document.getElementById('scene-container');
  const uiRoot = document.getElementById('ui-root');
  if (!(container instanceof HTMLDivElement) || !uiRoot) throw new Error('QUIET//HOURS containers are missing.');
  const restoreFonts = installXrFontCharset();
  const world = await World.create(container, projectOptions);
  const stage = createStage(world);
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
  lifecycle = installXrLifecycle(world, controller, controller, sensors, stage, frame);
  const stateEntity = world.createTransformEntity();
  stateEntity.object3D!.name = 'quiet-hours-state';
  stateEntity.addComponent(QuietHoursState);
  const systems = registerAppSystems({ world, controller, stage, sensors, audio, frame, stateEntity, interaction: lifecycle.interaction });
  const ui = createDomUi(uiRoot, controller, import.meta.env.BASE_URL);
  void controller.detectDevice();
  void controller.listSessions();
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
  if (!root) return;
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.style.cssText = 'background:#171b1e;color:#f0eee6;padding:24px;pointer-events:auto';
  message.textContent = `QUIET//HOURS could not start: ${error instanceof Error ? error.message : String(error)}`;
  root.replaceChildren(message);
});
