// diag-detect.mjs — какие детекторы срабатывают на обычном мире и на каких действиях.
import { createSim, detect } from '../src/core/sim.js';
const cycles = +(process.argv[2] || 300);
for (const seed of [1, 2, 3]) {
  const sim = createSim({ seed });
  for (let i = 0; i < cycles; i++) sim.step();
  const fired = detect(sim).filter((d) => d.fired);
  console.log(`seed ${seed}: ${fired.length ? fired.map((d) => `${d.name}=${JSON.stringify(d.value)} ${d.detail || ''}`).join(' | ') : 'quiet'}`);
  for (const d of fired.filter((x) => x.name.startsWith('repeat'))) {
    const sys = d.name.split(':')[1];
    const mine = sim.events.filter((e) => e.kind === 'say' && e.system === sys);
    const key = d.detail;
    const hit = mine.filter((e) => e.utterance.split(':').slice(0, 2).join(':') + ' @' + JSON.stringify(e.site) === key);
    console.log(`   ${hit.length} раз: ${key}; статусы: ${[...new Set(hit.map((e) => e.status + (e.reason ? '(' + e.reason + ')' : '')))].join(', ')}; циклы ${hit.slice(0, 12).map((e) => e.cycle).join(',')}`);
  }
}
