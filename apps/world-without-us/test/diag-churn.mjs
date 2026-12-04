// diag-churn.mjs — история событий самой «спорной» ячейки: что именно ходит по кругу.
import { createSim } from '../src/core/sim.js';
const seed = +(process.argv[2] || 3), cycles = +(process.argv[3] || 300);
const sim = createSim({ seed });
const hist = new Map();
for (let i = 0; i < cycles; i++) {
  sim.step();
  for (const e of sim.events.slice(-12)) { if (e.cycle !== sim.cycle) continue; for (const c of e.changed) { if (!hist.has(c)) hist.set(c, []); hist.get(c).push(e.id); } }
}
let best = null;
for (const [cell, ids] of hist) {
  for (let k = 0; k + 5 < ids.length; k++) {
    const span = sim.events[ids[k + 5] - 1].cycle - sim.events[ids[k] - 1].cycle;
    if (!best || span < best.span) best = { cell, span, ids: ids.slice(k, k + 6) };
  }
}
console.log(`seed ${seed}: ячейка ${best.cell} (x=${best.cell % 48}, y=${Math.floor(best.cell / (48 * 48))}, z=${Math.floor(best.cell / 48) % 48}), 6 переключений за ${best.span} циклов`);
for (const id of best.ids) {
  const e = sim.events[id - 1];
  console.log(`  #${String(e.id).padStart(4)} c${String(e.cycle).padStart(3)} ${e.system.padEnd(4)} ${(e.cls || e.kind).padEnd(14)} ${e.utterance.padEnd(22)} ${e.status.padEnd(8)} +${e.effect.added}/-${e.effect.removed} ${e.note || e.reason || ''} <- ${(e.observed || []).join(',')}`);
}
const linkKey = sim.events[best.ids[0] - 1].site;
console.log('  место:', JSON.stringify(linkKey));
const near = sim.events.filter((e) => e.kind === 'say' && JSON.stringify(e.site) === JSON.stringify(linkKey));
const tally = {};
for (const e of near) { const k = e.cls + ' / ' + e.utterance + ' / ' + e.status; tally[k] = (tally[k] || 0) + 1; }
console.log('  все высказывания PATH на этом месте за прогон:', JSON.stringify(tally, null, 1));
