// Build first. Measure worker scheduling separately from provider latency.
import assert from 'node:assert/strict';
import { createSubtitleWorker } from '../dist/wuf/index.js';

const sentences = Array.from({ length: 10000 }, (_, i) => ({
  id: String(i), text: 'Line ' + i, sourceSegs: [], startMs: i * 2000, endMs: i * 2000 + 1800,
}));
const samples = [];
for (let run = 0; run < 5; run++) {
  let nowMs = 0;
  const dispatched = [];
  const worker = createSubtitleWorker({
    getPlayback: () => ({ nowMs, playbackRate: 1 }), now: () => 1,
    capacity: () => 3, setTimer: () => assert.fail('unexpected retry'), clearTimer() {},
    translate: async s => { dispatched.push(s.id); return { ok: true, translation: '譯' }; },
    onResult() {}, onDiagnostic() {}, onError() {},
  });
  const start = performance.now();
  worker.replaceSession({ generation: 1, engine: 'google-translate', sentences });
  for (let i = 0; i < 1000; i++) {
    nowMs = i * 200;
    worker.wake();
    await Promise.resolve();
  }
  samples.push(performance.now() - start);
  assert.deepEqual(dispatched, sentences.slice(0, 115).map(s => s.id));
  worker.dispose();
}
console.log('1000 wakeups including setup, median ms', samples.sort((a,b) => a-b)[2]);
