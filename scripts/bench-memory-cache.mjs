import assert from 'node:assert/strict';
import { CacheManager } from '../dist/wuf/index.js';

const cache = new CacheManager();
const items = Array.from({length: 100}, (_, i) => ({
  text: 'Sentence ' + i, translatedText: '訳' + i, engine: 'local', targetLang: 'ja',
}));
await cache.setBatch(items);
const times = [];
for (let run = 0; run < 5; run++) {
  const start = performance.now();
  for (let i = 0; i < 5000; i++) {
    const entry = items[i % items.length];
    assert.equal(await cache.get(entry), entry.translatedText);
  }
  times.push(performance.now() - start);
}
console.log('5000 sequential memory hits, median ms', times.sort((a,b) => a-b)[2]);
