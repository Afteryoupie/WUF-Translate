import assert from 'node:assert/strict';
import { hasDisplayCue } from '../dist/wuf/index.js';

const scan = (rows, start, text, id) => rows.some(row =>
  id !== undefined && row.sentenceId !== undefined ? row.sentenceId === id
    : row.startMs === start && row.sourceText === text);
const rows = Array.from({length: 20000}, (_, i) => ({
  startMs: i * 1000, sourceText: 'line ' + i % 100, sentenceId: i % 2 ? String(i) : undefined,
}));
function measure(query, n) {
  const cues = [];
  const start = performance.now();
  for (let i = 0; i < n; i++) {
    const row = rows[i];
    if (!query(cues, row.startMs, row.sourceText, row.sentenceId)) cues.push(row);
  }
  const elapsed = performance.now() - start;
  assert.equal(cues.length, n);
  return elapsed;
}
for (const query of [scan, hasDisplayCue]) measure(query, 2000);
for (const n of [1000, rows.length]) {
  const median = query => Array.from({length: 5}, () => measure(query, n)).sort((a,b) => a-b)[2];
  const before = median(scan), after = median(hasDisplayCue);
  console.log(n, 'cues', before.toFixed(2), 'ms ->', after.toFixed(2), 'ms', (before / after).toFixed(1) + 'x');
}
