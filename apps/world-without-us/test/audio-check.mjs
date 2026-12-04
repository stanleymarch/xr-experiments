// audio-check.mjs — звук, проверенный измерением, а не на слух. Все семейства рендерятся
// через OfflineAudioContext: уровень, пик, спектральный центроид. Затем живые голоса:
// событие слышно вблизи и не слышно вдали, россыпь слоёв ограничена по частоте, голоса освобождаются.
// Запуск из корня репозитория:  node apps/world-without-us/test/audio-check.mjs
import { startServer, loadPlaywright, openPage, sleep, makeChecker } from './harness.mjs';

const { check, done } = makeChecker('звук');
const server = await startServer(8162);
const browser = await loadPlaywright().chromium.launch();
const { page, errors } = await openPage(browser, server.base);
await page.waitForFunction(() => !!window.wsApp, null, { timeout: 90000, polling: 500 });
await page.click('#start-button');
await page.waitForFunction(() => window.wsApp.audio.diagnostics().state === 'running', null, { timeout: 20000 }).catch(() => {});

console.log('1. офлайн-рендер семейств (слушатель в нуле, источник в 8 м впереди)');
const table = await page.evaluate(() => window.wsApp.audio.renderSelfTest());
const family = { 'mass-grow': 'формирование материи', 'mass-compact': 'изменение плотности', 'mass-fragment': 'фрагментация', 'mass-dissolve': 'растворение', 'mass-erode': 'эрозия', 'path-trace': 'соединение', 'path-connect': 'соединение (мост)', 'path-branch': 'ветвление', 'path-carve': 'нарушение связности', 'path-obstruction': 'обход', 'path-erase': 'стирание', 'path-fade': 'гашение', 'human-place': 'человек', rejected: 'отклонённое', bed: 'фон' };
console.log('   ключ                rms     пик     с     центроид Гц   семейство');
for (const [k, v] of Object.entries(table)) console.log(`   ${k.padEnd(18)} ${String(v.rms).padEnd(7)} ${String(v.peak).padEnd(7)} ${v.seconds.toFixed(1)}   ${String(v.centroid).padStart(6)}       ${family[k] || ''}`);
const keys = Object.keys(table).filter((k) => k !== 'bed');
const QUIET_KEYS = ['mass-erode', 'path-fade'];   // самые тихие семейства по постановке — слышимы, но не навязчивы
check('каждое семейство слышимо: rms ≥ 0.0015, а обычные события ≥ 0.006', keys.every((k) => table[k].rms >= (QUIET_KEYS.includes(k) ? 0.0015 : 0.006)), keys.filter((k) => table[k].rms < (QUIET_KEYS.includes(k) ? 0.0015 : 0.006)).join(', ') || 'все в пределе');
check('ни одно событие не громче 0.25 rms', keys.every((k) => table[k].rms <= 0.25));
check('нигде нет клиппинга: пик < 0.95', Object.values(table).every((v) => v.peak < 0.95), `максимум ${Math.max(...Object.values(table).map((v) => v.peak))}`);
check('фон тихий: rms < 0.03 и не silence', table.bed.rms < 0.03 && table.bed.rms > 0.001, `rms ${table.bed.rms}`);
check('отклонённое высказывание тише принятого', table.rejected.rms < table['mass-grow'].rms, `${table.rejected.rms} < ${table['mass-grow'].rms}`);
check('MASS и PATH различимы слепо: центроиды отличаются минимум в 2 раза', table['path-connect'].centroid > 2 * table['mass-grow'].centroid, `${table['mass-grow'].centroid} Гц против ${table['path-connect'].centroid} Гц`);
check('тупик PATH — импульсы, короче соединения', table['path-branch'].seconds <= table['path-connect'].seconds);
check('эрозия и гашение — самые тихие события', table['mass-erode'].rms < table['mass-grow'].rms && table['path-fade'].rms < table['path-connect'].rms);

console.log('2. живые голоса (сравнение с показаниями до каждого шага)');
const live = await page.evaluate(async () => {
  const a = window.wsApp.audio, out = {};
  const snap = () => { const d = a.diagnostics(); return { voices: d.voices, played: { ...d.played }, skipped: { ...d.skipped }, bed: d.bed }; };
  const ev = (system, utterance, kind = 'say') => ({ id: 1, system, kind, utterance, cls: null, status: 'applied', effect: { added: 60, removed: 0 } });
  a.setListener({ position: [0, 1.7, 0], forward: [0, 0, -1], up: [0, 1, 0] });
  out.b0 = snap();
  a.onEvent(ev('MASS', 'grow:column:3'), [0, 6, -20]);
  out.near = snap();
  a.onEvent(ev('PATH', 'trace:network:2'), [0, 6, -200]);
  out.far = snap();
  a.onEvent(ev('PATH', 'trace:network:2'), null);
  out.noPos = snap();
  a.setMuted(true);
  a.onEvent(ev('MASS', 'grow:column:3'), [0, 6, -20]);
  out.muted = snap();
  a.setMuted(false);
  out.b1 = snap();
  // 40 слоёв эрозии за секунду: прозвучат не больше четырёх
  for (let i = 0; i < 40; i++) a.onEvent(ev('MASS', 'erode:wall', 'erode'), [4, 6, -12]);
  out.burst = snap();
  a.setSpeed(16);
  a.onEvent(ev('MASS', 'erode:wall', 'erode'), [4, 6, -12]);
  out.fast = snap();
  a.setSpeed(1);
  await new Promise((r) => setTimeout(r, 4500));
  out.settled = snap();
  return out;
});
const dlt = (a, b, k) => (b[k] || 0) - (a[k] || 0);
check('событие в 20 м получает голос', dlt(live.b0.played, live.near.played, 'MASS') === 1 && live.near.voices - live.b0.voices === 1, JSON.stringify(live.near.played));
check('контроль: событие в 200 м не звучит и не засчитывается', dlt(live.near.played, live.far.played, 'PATH') === 0 && dlt(live.near.skipped, live.far.skipped, 'far') === 1 && live.far.voices === live.near.voices);
check('контроль: событие без позиции не звучит', dlt(live.far.skipped, live.noPos.skipped, 'off') === 1 && live.noPos.voices === live.far.voices);
check('контроль: при выключенном звуке голос не создаётся', dlt(live.noPos.played, live.muted.played, 'MASS') === 0 && dlt(live.noPos.skipped, live.muted.skipped, 'muted') === 1 && live.muted.voices === live.noPos.voices);
const sounded = dlt(live.muted.played, live.burst.played, 'erode');
check('40 слоёв эрозии за секунду: прозвучали не больше четырёх', sounded >= 1 && sounded <= 4 && dlt(live.muted.skipped, live.burst.skipped, 'rate') === 40 - sounded, `прозвучало ${sounded}, пропущено по лимиту ${dlt(live.muted.skipped, live.burst.skipped, 'rate')}`);
check('при ×16 эрозия не звучит вовсе', dlt(live.burst.played, live.fast.played, 'erode') === 0 && dlt(live.burst.skipped, live.fast.skipped, 'rate') === 1);
check('через несколько секунд все голоса освобождены (утечки узлов нет)', live.settled.voices === 0, `голосов ${live.settled.voices}`);
check('фон получил состояние мира', typeof live.settled.bed === 'number' && live.settled.bed > 0, `плотность ${live.settled.bed}`);
check('ошибок страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));

await browser.close();
await server.close();
done();
