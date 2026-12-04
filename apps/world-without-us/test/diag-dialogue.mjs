// diag-dialogue.mjs — жив ли диалог после успокоения и насколько устойчивы дорожки:
// доли ответов друг другу, глубина цепочек, перестройки маршрутов и срок жизни маршрута.
import { createSim, summarize, detect } from '../src/core/sim.js';
const cycles = +(process.argv[2] || 300);
const pct = (a, b) => (100 * a / Math.max(1, b)).toFixed(0);
for (const seed of [1, 2, 3, 4, 5]) {
  const sim = createSim({ seed });
  for (let i = 0; i < cycles; i++) sim.step();
  const s = summarize(sim);
  const d = Object.fromEntries(detect(sim).map((x) => [x.name, x.value]));
  const born = new Map(), gone = [];
  let rebuilds = 0;
  for (const e of sim.events) {
    const t = e.target;
    if (e.kind !== 'say' || e.status !== 'applied' || !t || t.kind !== 'route' || t.id == null) continue;
    if (t.insteadOf !== undefined) { rebuilds++; gone.push([t.insteadOf, e.cycle]); gone.push([t.id, e.cycle]); born.set(t.id, e.cycle); }
    else if (t.form === 'erase') { rebuilds++; gone.push([t.id, e.cycle]); }
    else born.set(t.id, e.cycle);
  }
  const ages = gone.filter(([id]) => born.has(id)).map(([id, c]) => c - born.get(id)).sort((a, b) => a - b);
  const med = ages.length ? ages[Math.floor(ages.length / 2)] : '-';
  const short = ages.filter((a) => a < 15).length;
  console.log(`seed ${seed}: MASS применено ${s.MASS.applied}, вызвано PATH ${pct(s.MASS.crossCausedApplied, s.MASS.applied)}% | PATH применено ${s.PATH.applied}, вызвано MASS ${pct(s.PATH.crossCausedApplied, s.PATH.applied)}% | цепочка ${s.chainDepthCross} | свободно решётки ${pct(s.freeLattice, 1)}%`);
  console.log(`   маршрутов создано ${born.size}, перестроено/стёрто ${rebuilds} (${(100 * rebuilds / cycles).toFixed(1)} на 100 циклов); срок жизни: медиана ${med} циклов, младше 15 циклов ${short}; churn=${d.churn}`);
}
