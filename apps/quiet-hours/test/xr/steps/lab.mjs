/**
 * Reads the LAB through its real control. In XR the headset shows the world
 * panel, while the DOM LAB keeps rendering the same records; opening it with
 * the HUD button is the user's own action. JSON records come back parsed; the
 * formatted "Cognitive revisions" record comes back as its decisions.
 */
import { parseDecisions } from '../../e2e/lab-text.mjs';

const TITLES = {
  state: /State and shared|Состояние и общие/iu,
  provider: /Provider \/|Провайдер \//iu,
  scheduler: /Cognitive scheduler|планировщик/iu,
  behaviour: /Behaviour actions|Телесные действия/iu,
  history: /composition history|История предпочтностей/iu,
  metrics: /Event-derived metrics|Метрики по событиям/iu,
  decisions: /Cognitive revisions|Когнитивные ревизии/iu,
};

export default async function run({ frame }) {
  await frame.evaluate(() => {
    [...document.querySelectorAll('button')].find((button) => /^(LAB|Лаборатория)$/u.test(button.textContent.trim()))?.click();
  });
  await frame.waitForFunction(() => document.querySelector('#ui-root aside.qh-lab') !== null, { timeout: 10000 });
  await frame.waitForTimeout(400);
  const texts = await frame.evaluate((titles) => {
    const record = {};
    for (const [name, pattern] of Object.entries(titles)) {
      record[name] = null;
      for (const details of document.querySelectorAll('#ui-root aside.qh-lab details')) {
        const title = details.querySelector(':scope > summary')?.textContent ?? '';
        if (!new RegExp(pattern.source, pattern.flags).test(title)) continue;
        const pre = details.querySelector('pre');
        if (pre !== null) record[name] = pre.textContent ?? '';
        break;
      }
    }
    record.status = document.querySelector('#ui-root .qh-status')?.textContent.trim() ?? null;
    return record;
  }, Object.fromEntries(Object.entries(TITLES).map(([name, pattern]) => [name, { source: pattern.source, flags: pattern.flags }])));
  const json = (text) => {
    if (text === null) return null;
    try { return JSON.parse(text); } catch { return { unparsable: text.slice(0, 200) }; }
  };
  return {
    state: json(texts.state),
    provider: json(texts.provider),
    scheduler: json(texts.scheduler),
    behaviour: json(texts.behaviour),
    history: json(texts.history),
    metrics: json((texts.metrics ?? '').split('\n\n')[0]),
    decisions: parseDecisions(texts.decisions),
    status: texts.status,
  };
}
