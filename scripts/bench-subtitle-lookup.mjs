// Run npm run build first. Times exclude setup; report it separately.
import assert from 'node:assert/strict';
import { createActiveSentenceLookup } from '../dist/wuf/index.js';

const sentences = Array.from({ length: 10000 }, (_, i) => ({ startMs: i * 500, endMs: i * 500 + 450 }));
function scan(now) {
  let best;
  for (const s of sentences) {
    if (s.startMs <= now && now < s.endMs && (!best || s.startMs > best.startMs)) best = s;
  }
  return best;
}

const start = performance.now();
const lookup = createActiveSentenceLookup(sentences);
console.log('Lookup setup (ms)', performance.now() - start);
for (const [name, times] of [
  ['playback', Array.from({ length: 20000 }, (_, i) => i * 100)],
  ['seeks', Array.from({ length: 20000 }, (_, i) => ((i * 8191) % sentences.length) * 500 + 17)],
]) {
  const medians = [];
  for (const fn of [scan, lookup]) {
    const samples = [];
    for (let run = 0; run < 7; run++) {
      const start = performance.now();
      const result = times.map(fn);
      samples.push(performance.now() - start);
      if (run === 0) assert.deepEqual(result, times.map(scan));
    }
    medians.push(samples.sort((a, b) => a - b)[3]);
  }
  console.log(name, { scanMs: medians[0], lookupMs: medians[1], speedup: medians[0] / medians[1] });
}
