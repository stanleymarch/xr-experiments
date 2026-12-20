import { describe, expect, it } from 'vitest';
import type { RemoteKeyState, RemoteKeyView } from '../../../src/runtime/contracts.js';
import { keyBadge } from '../../../src/ui/dom.js';

const view = (state: RemoteKeyView['state'], extra: Partial<RemoteKeyView> = {}): RemoteKeyView => ({ state, saved: false, ...extra });

describe('the badge under the key field', () => {
  it('says there is no key before one is given', () => {
    expect(keyBadge(undefined, 'ru')).toEqual({ state: 'none', icon: 'keyNone', text: 'Ключа нет' });
    expect(keyBadge(view('none'), 'en').text).toBe('No key');
  });

  it('says the key is being checked while OpenRouter answers', () => {
    expect(keyBadge(view('checking'), 'ru')).toEqual({ state: 'checking', icon: 'keyCheck', text: 'Проверяем ключ…' });
    expect(keyBadge(view('checking'), 'en').text).toBe('Checking the key…');
  });

  it('says a connected key is saved in this browser, and adds the free quota OpenRouter reports', () => {
    expect(keyBadge(view('connected', { saved: true }), 'ru')).toEqual({ state: 'connected', icon: 'shield', text: 'Ключ подключён · сохранён в этом браузере' });
    expect(keyBadge(view('connected', { saved: true, freeRemaining: 50 }), 'ru').text).toBe('Ключ подключён · сохранён в этом браузере · бесплатных запросов сегодня: 50');
    expect(keyBadge(view('connected', { saved: true, freeRemaining: 0 }), 'en').text).toBe('Key connected · saved in this browser · free requests today: 0');
  });

  it('says a connected key is this page’s alone when the browser could not save it', () => {
    expect(keyBadge(view('connected', { saved: false }), 'ru').text).toBe('Ключ подключён · только для этой страницы: браузер не даёт сохранить');
    expect(keyBadge(view('connected', { saved: false }), 'en').text).toBe('Key connected · this page only: the browser does not let it be saved');
  });

  it('names why a key was refused, in the language of the interface', () => {
    expect(keyBadge(view('refused', { reason: 'invalid-key' }), 'ru').text).toBe('Ключ не принят: неверный ключ');
    expect(keyBadge(view('refused', { reason: 'invalid-key' }), 'en').text).toBe('Key refused: wrong key');
    expect(keyBadge(view('refused', { reason: 'rate-limit' }), 'ru').text).toBe('Ключ не принят: слишком много запросов, подождите минуту');
    expect(keyBadge(view('refused', { reason: 'declined' }), 'en').text).toBe('Key refused: OpenRouter declined it');
  });

  it('says a key that could not be checked for want of a network stays in this tab and is not saved', () => {
    expect(keyBadge(view('unverified', { reason: 'no-network' }), 'ru').text).toBe('Ключ не проверен: нет связи с OpenRouter · только в этой вкладке, не сохранён');
    expect(keyBadge(view('unverified', { reason: 'no-network', saved: true }), 'ru').text).toBe('Ключ не проверен: нет связи с OpenRouter · сохранён в этом браузере');
    expect(keyBadge(view('unverified', { reason: 'no-network' }), 'en').text).toBe('Key unchecked: no connection to OpenRouter · this tab only, not saved');
  });

  it('says a check that failed established nothing about the key', () => {
    expect(keyBadge(view('error'), 'ru')).toEqual({ state: 'error', icon: 'keyError', text: 'Ключ не проверен: проверка не удалась, попробуйте ещё раз' });
    expect(keyBadge(view('error'), 'en').text).toBe('Key unchecked: the check failed, try again');
  });

  it('gives each standing of the key an icon and a state of its own', () => {
    const icons = new Set<string>();
    const states = new Set<RemoteKeyState>();
    for (const state of ['none', 'checking', 'connected', 'unverified', 'refused', 'error'] as const) {
      const badge = keyBadge(view(state, { reason: state === 'refused' ? 'invalid-key' : 'no-network', freeRemaining: 1 }), 'ru');
      expect(badge.state).toBe(state);
      expect(icons.has(badge.icon), `${state} repeats the icon of another state`).toBe(false);
      icons.add(badge.icon);
      states.add(badge.state);
    }
    expect(states.size).toBe(6);
  });
});
