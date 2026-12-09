import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Run by the integration owner through IWSDK browser run, never at import.
// This only drives an existing preview hook; it never inserts a substitute scene.
export default async function run({ page, frame, workspaceRoot }) {
  const directory = path.join(workspaceRoot, 'artifacts');
  await mkdir(directory, { recursive: true });
  await page.setViewportSize({ width: 900, height: 640 });
  const preview = await frame.evaluate(() => Boolean(window.__qhPreview));
  const summary = { preview, captures: [], missingHook: preview ? null : 'Existing page captured; no body/form assertions possible without __qhPreview.' };
  const scenarios = preview ? [
    { name: 'entrance-compact', view: 'entrance', form: 'compact', emitter: 0 },
    { name: 'window-extended', view: 'window', form: 'extended', emitter: 0.3 },
    { name: 'upper-porous', view: 'upper_bed', form: 'porous', emitter: 0.7 },
    { name: 'lower-emitter-off', view: 'lower_bed', form: 'compact', emitter: 0 },
  ] : [{ name: 'existing-page' }];
  try {
    for (const scenario of scenarios) {
      const result = await frame.evaluate(async scenario => {
        const api = window.__qhPreview;
        if (api) {
          await api.spawnBodies(true);
          await api.setView(scenario.view);
          for (const kind of ['RESIDENT//01', 'RESIDENT//02']) {
            await api.setForm(kind, scenario.form);
            await api.setEmitter(kind, scenario.emitter);
          }
        }
        const bridge = window.FRAMEWORK_MCP_RUNTIME;
        if (bridge?.requestRender) await bridge.requestRender(2);
        return { hookApplied: Boolean(api), render: bridge?.world?.renderer?.info?.render ? { ...bridge.world.renderer.info.render } : null };
      }, scenario);
      const filename = `inhabitants-${scenario.name}.png`;
      await frame.locator('canvas').first().screenshot({ path: path.join(directory, filename) });
      summary.captures.push({ ...scenario, ...result, filename });
    }
  } finally {
    if (preview) await frame.evaluate(async () => {
      const api = window.__qhPreview;
      if (!api) return;
      for (const kind of ['RESIDENT//01', 'RESIDENT//02']) { await api.setForm(kind, 'compact'); await api.setEmitter(kind, 0); }
      await api.setView('entrance');
    });
  }
  await writeFile(path.join(directory, 'inhabitants-capture.json'), JSON.stringify(summary, null, 2));
  return summary;
}
