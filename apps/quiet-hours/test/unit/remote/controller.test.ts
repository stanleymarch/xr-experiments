import { afterEach, expect, test, vi } from 'vitest';
import type { RemoteKeyView, RemoteView } from '../../../src/runtime/contracts.js';
import type { RemoteIntel } from '../../../src/runtime/intelligence.js';
import { AppController } from '../../../src/runtime/app-controller.js';

const view = (key: RemoteKeyView): RemoteView => ({ key, catalog: [], attemptsCap: 30 });

/** A controller with nothing behind it: only the remote port answers, and only from `key`. */
function controllerWith(getKey: () => RemoteKeyView): AppController {
  const remote: RemoteIntel = {
    view: () => view(getKey()),
    refreshCatalog: async () => undefined,
    connect: async () => undefined,
    restore: async () => false,
    disconnect: () => undefined,
    setCap: () => undefined,
    createProvider: () => null,
    subscribe: () => () => undefined,
  };
  return new AppController({
    scene: { enterXr: () => undefined, exitXr: async () => undefined, isXrActive: () => false, setViewpoint: () => undefined, enterUpperBerth: () => undefined, returnToFloor: () => undefined },
    store: { open: async () => { throw new Error('no store'); }, importText: async () => ({ ok: false, failure: 'invalid' }), loadUiPreferences: async () => null, saveUiPreferences: async () => undefined },
    recordings: { loadBundled: async () => { throw new Error('no recordings'); }, list: async () => [], createReplayProvider: () => { throw new Error('no recordings'); } },
    createAgentRuntime: () => { throw new Error('no agents'); },
    local: { provider: () => null, view: () => null, checkCache: async () => undefined, download: async () => undefined, cancel: async () => undefined, clearCache: async () => undefined, reinitialize: async () => undefined, subscribe: () => () => undefined },
    remote,
    sensors: { setConsent: () => undefined, startMicrophone: async () => 'denied', stopMicrophone: () => undefined, startSyntheticMicrophone: () => undefined, getFeatures: () => ({ status: 'disabled', reason: 'test' }), summary: () => null, stopAll: () => undefined },
    audio: { start: async () => undefined, setMuted: () => undefined, pause: () => undefined, resume: () => undefined, setVolume: () => undefined, stopAll: () => undefined },
    layoutVersion: 1,
    baseUrl: '/',
    now: () => 0,
  });
}

const noticesOf = (controller: AppController): string[] => controller.getSnapshot().notices.map((notice) => notice.code);

afterEach(() => vi.useRealTimers());

test('one toast carries the latest verdict about the key: a new one replaces the old instead of stacking over the start screen', async () => {
  vi.useFakeTimers();
  let key: RemoteKeyView = { state: 'connected', saved: true };
  const controller = controllerWith(() => key);
  expect(await controller.connectRemote('a-key'), 'a connected key is in use').toBe(true);
  expect(noticesOf(controller)).toEqual(['notice.remoteConnected']);

  key = { state: 'refused', reason: 'invalid-key', saved: false };
  expect(await controller.connectRemote('a-key'), 'a refused key is not').toBe(false);
  expect(noticesOf(controller), 'the refusal replaces the connection it supersedes').toEqual(['notice.remoteKeyRefused']);

  controller.disconnectRemote();
  expect(noticesOf(controller)).toEqual(['notice.remoteDisconnected']);
  controller.onInteractionNotice('reach.rejected');
  expect(noticesOf(controller)).toEqual(['notice.remoteDisconnected', 'notice.reach.rejected']);

  key = { state: 'unverified', reason: 'no-network', saved: false };
  expect(await controller.connectRemote('a-key'), 'an unchecked key stays in use for this page').toBe(true);
  expect(noticesOf(controller), 'a notice about something else is left where it is').toEqual(['notice.reach.rejected', 'notice.remoteKeyUnchecked']);
});
