// diag-threshold.mjs — калибровка порога «нового» для MASS: какая доля построек и проходов PATH
// получает ответ MASS при разных thetaNew (заметить = применённое высказывание MASS ссылается на событие).
// node apps/world-without-us/test/diag-threshold.mjs [циклов=300] [seeds=1,2,3]
import { createSim } from '../src/core/sim.js';
const cycles = +(process.argv[2] || 300);
for (const theta of [0.015, 0.035, 0.3]) {
  let builds = 0, buildsSeen = 0, carves = 0, carvesSeen = 0, applied = 0, cross = 0;
  for (const seed of (process.argv[3] || '1,2,3').split(',').map(Number)) {
    const sim = createSim({ seed, cfg: { mass: { thetaNew: theta } } });
    for (let i = 0; i < cycles; i++) sim.step();
    const cited = new Set();
    for (const e of sim.events) {
      if (e.kind !== 'say' || e.system !== 'MASS') continue;
      if (e.status !== 'applied') continue;
      applied++;
      if ((e.observed || []).some((id) => sim.events[id - 1].system === 'PATH')) cross++;
      for (const id of e.observed || []) cited.add(id);
    }
    for (const e of sim.events) {
      if (e.kind !== 'say' || e.system !== 'PATH' || e.status !== 'applied' || !e.target || e.target.kind !== 'route') continue;
      if (e.target.form === 'carve') { carves++; if (cited.has(e.id)) carvesSeen++; }
      else if (e.target.insteadOf === undefined) { builds++; if (cited.has(e.id)) buildsSeen++; }
    }
  }
  const pct = (a, b) => (100 * a / Math.max(1, b)).toFixed(0);
  console.log(`thetaNew ${theta}: построек PATH замечено ${pct(buildsSeen, builds)}% (${buildsSeen}/${builds}), проходов ${pct(carvesSeen, carves)}% (${carvesSeen}/${carves}); MASS применено ${applied}, из них вызвано PATH ${pct(cross, applied)}%`);
}
