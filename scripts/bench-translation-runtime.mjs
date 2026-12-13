// Run after npm run build. No external requests or real user data.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_SETTINGS, globalCacheManager, handleRuntimeMessage } from '../dist/wuf/index.js';

const settings = { ...DEFAULT_SETTINGS, openccEnabled: false };
globalThis.chrome = { storage: {
  sync: { get: async () => ({ wufSettings: settings }) },
  local: { get: async () => ({}) },
} };
let calls = 0;
globalThis.fetch = async url => {
  calls++;
  await delay(20);
  return Response.json([[['你好世界。', new URL(url).searchParams.get('q')]]]);
};
const write = globalCacheManager.setBatch.bind(globalCacheManager);
let pending;
globalCacheManager.setBatch = items => pending = write(items);

for (const purpose of ['subtitle', 'webpage']) {
  const request = { purpose, engine: 'google-translate', sourceLanguage: 'en',
    targetLanguage: 'zh-TW', texts: ['Hello world.'] };
  const samples = { cold: [], warm: [] };
  for (let i = 0; i < 11; i++) {
    await globalCacheManager.clear();
    for (const kind of ['cold', 'warm']) {
      const before = calls;
      const start = performance.now();
      const result = await handleRuntimeMessage({ type: 'wuf:translate-text', request });
      samples[kind].push(performance.now() - start);
      assert.deepEqual(result.data?.translations, ['你好世界。'], JSON.stringify(result));
      assert.equal(calls - before, kind === 'cold' ? 1 : 0);
      await pending;
    }
  }
  const median = values => values.sort((a, b) => a - b)[5];
  console.log(purpose, { coldMs: median(samples.cold), warmMs: median(samples.warm) });
}
