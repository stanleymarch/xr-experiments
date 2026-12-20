import { lampOn } from '../environment/room/lighting.js';
import type { ActionCommand, SharedControls } from '../simulation/types.js';

export const ANCHOR_COMMANDS = {
  light_switch: 'SET_LIGHT', door_handle: 'SET_DOOR', window_latch: 'SET_WINDOW',
  curtain_pull: 'SET_CURTAIN', laptop: 'SET_LAPTOP', laptop_screen: 'SET_LOCAL_LIGHT',
  wardrobe_handle: 'SET_STORAGE', drawer_a_handle: 'SET_STORAGE', drawer_b_handle: 'SET_STORAGE',
} as const;
/**
 * Apertures toggle; the light switch is a rocker, so a press swaps the lamp between off and on
 * for whoever presses it, whatever level a composition left it at; the laptop screen advances by
 * a quarter and wraps to zero.
 */
export function commandForAnchor(anchorId: string, controls: SharedControls): ActionCommand | null {
  switch (anchorId) {
    case 'light_switch': return { action: 'SET_LIGHT', target: 'ceiling_light', value: lampOn(controls.ceiling_light) ? 0 : 1 };
    case 'door_handle': return { action: 'SET_DOOR', target: 'door', value: controls.door >= 0.5 ? 0 : 1 };
    case 'window_latch': return { action: 'SET_WINDOW', target: 'window', value: controls.window >= 0.5 ? 0 : 1 };
    case 'curtain_pull': return { action: 'SET_CURTAIN', target: 'curtain', value: controls.curtain >= 0.5 ? 0 : 1 };
    case 'laptop': return { action: 'SET_LAPTOP', target: 'laptop', value: controls.laptop_lid >= 0.5 ? 0 : 1 };
    case 'laptop_screen': return { action: 'SET_LOCAL_LIGHT', target: 'laptop_screen', value: controls.laptop_screen >= 1 ? 0 : Math.min(1, controls.laptop_screen + 0.25) };
    case 'wardrobe_handle': return { action: 'SET_STORAGE', target: 'wardrobe', value: controls.wardrobe >= 0.5 ? 0 : 1 };
    case 'drawer_a_handle': return { action: 'SET_STORAGE', target: 'drawer_a', value: controls.drawer_a >= 0.5 ? 0 : 1 };
    case 'drawer_b_handle': return { action: 'SET_STORAGE', target: 'drawer_b', value: controls.drawer_b >= 0.5 ? 0 : 1 };
    default: return null;
  }
}
