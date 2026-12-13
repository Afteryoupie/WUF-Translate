// Controlled transport to isolate the effect of repeated prose within a batch.
import assert from 'node:assert/strict';
import { translateWithGoogle } from '../dist/wuf/index.js';
import { setTimeout as delay } from 'node:timers/promises';

let requests = 0;
globalThis.fetch = async url => {
  requests++;
  const q = new URL(url).searchParams.get('q');
  await delay(5);
  return Response.json([[['訳' + q, q]]]);
};
for (const distinct of [600, 60, 3]) {
  const texts = Array.from({ length: 600 }, (_, i) => 'Item ' + i % distinct);
  requests = 0;
  const start = performance.now();
  const results = await translateWithGoogle({ texts, targetLanguage: 'ja' });
  const ms = performance.now() - start;
  assert.deepEqual(results, texts.map(q => '訳' + q));
  console.log({ distinct, requests, ms });
}
