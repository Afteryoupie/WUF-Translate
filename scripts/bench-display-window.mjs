// Compare complete prepaint, selection and boundary decisions with a full scan.
import assert from 'node:assert/strict';
import { displayCueWindow, findPrepaintSnapMs } from '../dist/wuf/index.js';
const cues = Array.from({ length: 10000 }, (_, i) => ({
  startMs: i * 500, endMs: i * 500 + 400, text: String(i),
}));
const times = Array.from({ length: 2000 }, (_, i) => i * 2479);
function select(rows, now) {
  return rows.reduce((best, c) => c.startMs <= now && now < c.endMs && c.text.trim() &&
    (!best || c.startMs > best.startMs) ? c : best, undefined);
}
function scan(t) {
  const now = findPrepaintSnapMs(cues, t, 150) ?? t;
  let boundary = Infinity;
  for (const c of cues) {
    if (c.startMs > now) boundary = Math.min(boundary, c.startMs);
    else if (c.endMs > now) boundary = Math.min(boundary, c.endMs);
  }
  return [select(cues, now), boundary];
}
function indexed(t) {
  const { cues: rows, nowMs, nextBoundaryMs } = displayCueWindow(cues, t, 150);
  return [select(rows, nowMs), nextBoundaryMs];
}
const start = performance.now();
indexed(0);
const setupMs = performance.now() - start;
assert.deepEqual(times.map(indexed), times.map(scan));
function median(fn) {
  return Array.from({ length: 7 }, () => {
    const start = performance.now();
    times.map(fn);
    return performance.now() - start;
  }).sort((a,b) => a-b)[3];
}
const scanMs = median(scan), indexedMs = median(indexed);
console.log({ setupMs, scanMs, indexedMs, speedup: scanMs / indexedMs });
