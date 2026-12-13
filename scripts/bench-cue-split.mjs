import assert from 'node:assert/strict';
import { splitLongSubtitleCue } from '../dist/wuf/index.js';
const text = '字幕'.repeat(4000);
const onsets = Array.from({length: 4000}, (_, i) => i * 100);
const samples = [];
for (let run = 0; run < 7; run++) {
  const start = performance.now();
  const pieces = splitLongSubtitleCue(0, 360000, text, onsets, 24, 1200);
  samples.push(performance.now() - start);
  assert.equal(pieces.map(c => c.text).join(''), text);
  assert.equal(pieces.length, 300);
}
console.log('8000 characters, 4000 onsets, median ms', samples.sort((a,b) => a-b)[3]);
