// diag-detectors.mjs — сырые значения детекторов на обычных мирах (много seed) и на вырожденных
// из само-проверки: порог выбирается по измеренному запасу, а не по желанию.
// node apps/world-without-us/test/diag-detectors.mjs [циклов=300] [seeds=1,2,...]
import { createSim, detect } from '../src/core/sim.js';
import massGrammar from '../src/core/grammars/mass.js';
import pathGrammar from '../src/core/grammars/path.js';
const grammars = { mass: massGrammar, path: pathGrammar };
const cycles = +(process.argv[2] || 300);
const row = (name, sim) => {
  const d = Object.fromEntries(detect(sim).map((x) => [x.name, x]));
  const mass = d.churn.detail.match(/MASS (\d+)/)[1], path = d.churn.detail.match(/PATH (\d+)/)[1];
  const win = d.reroute.value, tun = d.reroute.detail.match(/recarved on one link per 60 cycles (\d+)/)[1];
  console.log(`${name.padEnd(14)}: churn=${String(d.churn.value).padStart(3)} (MASS ${mass}, PATH ${path}) | reroute/60=${win} | recarved/60=${tun} | repeat MASS ${d['repeat:MASS']?.value ?? '-'} PATH ${d['repeat:PATH']?.value ?? '-'}`);
};
for (const seed of (process.argv[3] || '1,2,3,4,5,6,7,8,9,10').split(',').map(Number)) {
  const sim = createSim({ seed, grammars });
  for (let i = 0; i < cycles; i++) sim.step();
  row('seed ' + seed, sim);
}
const noCarve = { ...grammars, path: { ...pathGrammar, obstruction: ['#erase#:#route#:#extent#'] } };
const degenerate = [
  ['бросает+гаснет', { cfg: { path: { life: [16, 8] } }, grammars: noCarve }],
  ['только бросает', { grammars: noCarve }],
  ['гаснет быстро', { cfg: { path: { life: [16, 8] } } }],
];
for (const [name, opts] of degenerate) {
  const sim = createSim({ seed: 1, ...opts });
  for (let i = 0; i < cycles; i++) sim.step();
  row(name, sim);
}
