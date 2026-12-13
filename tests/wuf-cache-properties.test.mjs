import test from 'node:test';
import assert from 'node:assert/strict';
import { CacheManager } from '../dist/wuf/index.js';

const item = text => ({ engine: 'local', targetLang: 'ja', text, translatedText: '訳' + text });

test('clearing invalidates earlier pending writes and reads without contaminating reset statistics', async () => {
  for (const count of [1, 4, 16]) {
    const cache = new CacheManager();
    const items = Array.from({ length: count }, (_, i) => item(String(i)));
    const pending = [cache.setBatch(items), cache.getBatch(items)];
    await cache.clear();
    await Promise.all(pending);
    assert.deepEqual(cache.getStats(), { hits: 0, misses: 0, memorySize: 0 });
    assert.deepEqual(await cache.getBatch(items), items.map(() => null));
  }
});

test('memory hits require no additional Web Crypto digest', async t => {
  const cache = new CacheManager();
  const digest = t.mock.method(crypto.subtle, 'digest');
  await cache.set(item('Hello'));
  const before = digest.mock.callCount();
  for (let i = 0; i < 12; i++) assert.equal(await cache.get(item('Hello')), '訳Hello');
  assert.equal(digest.mock.callCount(), before);
});

test('cache agrees with a recency list across capacity, hits, overwrites and clears', async () => {
  for (const capacity of [0, 1, 2, 5]) {
    const cache = new CacheManager(capacity);
    let expected = [];
    for (let step = 0; step < 180; step++) {
      const key = String((step * 7 + Math.floor(step / 4)) % 6);
      const hit = expected.find(entry => entry.text === key);
      if (step % 37 === 0) {
        await cache.clear();
        expected = [];
      } else if (step % 3 === 0) {
        assert.equal(await cache.get(item(key)), hit?.translatedText ?? null);
        if (hit) expected = [hit, ...expected.filter(e => e !== hit)];
      } else {
        const next = { ...item(key), translatedText: '訳' + step };
        await cache.set(next);
        expected = [next, ...expected.filter(e => e !== hit)].slice(0, capacity);
      }
      assert.equal(cache.getStats().memorySize, expected.length);
    }
  }
});
